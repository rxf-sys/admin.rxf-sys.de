import { type AddressInfo, connect } from 'node:net';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { auditEvents, sessions, userPasswords, users, userTotp } from '../db/schema.ts';
import {
  elevate,
  type SignedInClient,
  sessionTokenFrom,
  signedInAdmin,
  type TestApp,
  testApp,
} from '../test-support.ts';
import { updateAccount } from './accounts.ts';
import { hashPassword, verifyPassword } from './passwords.ts';
import { createSession } from './sessions.ts';
import { secondFactorKey, Throttle } from './throttle.ts';

vi.mock('./passwords.ts', async (original) => {
  const actual = await original<typeof import('./passwords.ts')>();
  return { ...actual, verifyPassword: vi.fn(actual.verifyPassword), hashPassword: vi.fn(actual.hashPassword) };
});

describe('account management', () => {
  let t: TestApp;
  let app: FastifyInstance;
  let admin: SignedInClient;

  beforeEach(async () => {
    t = testApp();
    app = t.app;
    admin = await signedInAdmin(t);
  });

  afterEach(async () => {
    await app.close();
  });

  type Client = Pick<SignedInClient, 'token' | 'csrf'>;
  const call = (method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, payload?: object, client: Client = admin) =>
    app.inject({
      method,
      url,
      headers: { cookie: `__Host-rxf_session=${client.token}`, 'x-csrf-token': client.csrf },
      ...(payload ? { payload } : {}),
    });
  const login = (username: string, password: string) =>
    app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password } });

  async function create(username = 'mara', role = 'operator') {
    await elevate(t, admin);
    const res = await call('POST', '/api/users', { username, role });
    expect(res.statusCode).toBe(201);
    return res.json() as { user: { id: number }; password: string };
  }

  /** A fully signed-in session for an account, without going through its enrolment. */
  function sessionFor(userId: number): Client {
    const { token, csrfToken } = createSession(
      t.database.db,
      { userId, mfaDone: true, ip: null, userAgent: null },
      t.clock.now,
    );
    return { token, csrf: csrfToken };
  }
  const sessionCount = (userId: number) =>
    t.database.db.select().from(sessions).where(eq(sessions.userId, userId)).all().length;
  const audits = () =>
    t.database.db
      .select()
      .from(auditEvents)
      .all()
      .map((e) => ({ event: e.event, targetId: e.targetId, details: JSON.parse(e.detailsJson) }));

  it('creates an account with a one-time password that leads to the enrolment of a second factor', async () => {
    const { user, password } = await create();
    expect(user).toMatchObject({ username: 'mara', role: 'operator', status: 'active', mfa: false });
    expect(password).toMatch(/^([A-Z2-7]{5}-){3}[A-Z2-7]{5}$/);
    expect((await login('mara', password)).json()).toEqual({ mfa: 'setup_required' });

    const list = await call('GET', '/api/users');
    expect(list.json().users).toEqual([
      expect.objectContaining({ username: 'robin', role: 'admin', mfa: true }),
      expect.objectContaining({ username: 'mara', role: 'operator', mfa: false }),
    ]);
    expect(list.body).not.toContain(password);
    expect(list.body).not.toContain('argon2');
    expect(audits()).toContainEqual({
      event: 'user.created',
      targetId: String(user.id),
      details: { username: 'mara', role: 'operator' },
    });
    expect(JSON.stringify(t.database.db.select().from(auditEvents).all())).not.toContain(password);
  });

  it('refuses names that differ only in case', async () => {
    await create();
    const taken = await call('POST', '/api/users', { username: 'MARA', role: 'viewer' });
    expect(taken.statusCode).toBe(409);
    expect(taken.json().error.code).toBe('USERNAME_TAKEN');
  });

  it('is for admins only, and every change needs a fresh re-authentication', async () => {
    const { user } = await create();
    const operator = sessionFor(user.id);
    expect((await call('GET', '/api/users', undefined, operator)).statusCode).toBe(403);
    t.clock.now += 11 * 60_000;
    const attempts: ['POST' | 'PATCH', string, object?][] = [
      ['POST', '/api/users', { username: 'other', role: 'viewer' }],
      ['PATCH', `/api/users/${user.id}`, { role: 'admin' }],
      ['POST', `/api/users/${user.id}/reset-password`],
      ['POST', `/api/users/${user.id}/reset-2fa`],
    ];
    for (const [method, url, body] of attempts) {
      expect((await call(method, url, body, operator)).json().error.code).toBe('FORBIDDEN');
      expect((await call(method, url, body)).json().error.code).toBe('REAUTH_REQUIRED');
    }
  });

  it('ends the sessions of an account whose role changes, and leaves them alone when nothing changes', async () => {
    const { user } = await create();
    sessionFor(user.id);
    expect((await call('PATCH', `/api/users/${user.id}`, { role: 'operator' })).statusCode).toBe(200);
    expect(sessionCount(user.id)).toBe(1);
    const changed = await call('PATCH', `/api/users/${user.id}`, { role: 'viewer' });
    expect(changed.json()).toMatchObject({ id: user.id, role: 'viewer' });
    expect(sessionCount(user.id)).toBe(0);
    expect(audits().filter((e) => e.event === 'user.updated')).toEqual([
      { event: 'user.updated', targetId: String(user.id), details: { role: { from: 'operator', to: 'viewer' } } },
    ]);
  });

  it('disables and re-enables an account', async () => {
    const { user, password } = await create();
    const client = sessionFor(user.id);
    await call('PATCH', `/api/users/${user.id}`, { status: 'disabled' });
    expect((await call('GET', '/api/instances', undefined, client)).statusCode).toBe(401);
    expect((await login('mara', password)).statusCode).toBe(401);
    await call('PATCH', `/api/users/${user.id}`, { status: 'active' });
    expect((await login('mara', password)).statusCode).toBe(200);
  });

  it('never touches the own account, and always keeps one active admin', async () => {
    await elevate(t, admin);
    const own = t.database.db.select().from(users).where(eq(users.username, 'robin')).get() as { id: number };
    const attempts: ['POST' | 'PATCH', string, object?][] = [
      ['PATCH', `/api/users/${own.id}`, { role: 'viewer' }],
      ['PATCH', `/api/users/${own.id}`, { status: 'disabled' }],
      ['POST', `/api/users/${own.id}/reset-password`],
      ['POST', `/api/users/${own.id}/reset-2fa`],
    ];
    for (const [method, url, body] of attempts) {
      expect((await call(method, url, body)).json().error.code).toBe('OWN_ACCOUNT');
    }
    expect(audits().filter((e) => e.event === 'user.change_denied')).toHaveLength(4);
    // Two admins demoting each other at the same moment both pass the check above.
    const { user } = await create('second', 'admin');
    updateAccount(t.database.db, own.id, { role: 'viewer' });
    expect(() => updateAccount(t.database.db, user.id, { role: 'viewer' })).toThrow(/last active admin/);
    expect(() => updateAccount(t.database.db, user.id, { status: 'disabled' })).toThrow(/last active admin/);
  });

  it('resets a password: the old one stops working, sessions end and a lockout is lifted', async () => {
    const { user, password } = await create();
    sessionFor(user.id);
    for (let i = 0; i < 5; i++) await login('mara', 'definitely wrong');
    expect((await login('mara', password)).statusCode).toBe(429);
    const throttle = new Throttle(t.database.db, () => t.clock.now);
    for (let i = 0; i < 5; i++) throttle.recordAccountFailure(secondFactorKey('mara'));
    const reset = await call('POST', `/api/users/${user.id}/reset-password`);
    expect(reset.statusCode).toBe(200);
    expect(sessionCount(user.id)).toBe(0);
    expect(throttle.accountWait(secondFactorKey('mara'))).toBe(0);
    expect((await login('mara', reset.json().password)).statusCode).toBe(200);
    expect((await login('mara', password)).statusCode).toBe(401);
    expect(audits().map((e) => e.event)).toContain('user.password_reset');
  });

  it('does not open a session for a password that was reset while it was being checked', async () => {
    const { user, password } = await create();
    const hash = await hashPassword('a completely new password');
    // The reset lands exactly between the password check and the new session.
    vi.mocked(verifyPassword).mockImplementationOnce(async () => {
      t.database.db.update(userPasswords).set({ hash }).where(eq(userPasswords.userId, user.id)).run();
      return true;
    });
    expect((await login('mara', password)).statusCode).toBe(401);
    expect(sessionCount(user.id)).toBe(0);
  });

  it('drops a change whose session was revoked while the new password was being hashed', async () => {
    const { user, password } = await create();
    const client = sessionFor(user.id);
    t.database.db
      .update(sessions)
      .set({ elevatedUntil: t.clock.now + 60_000 })
      .where(eq(sessions.userId, user.id))
      .run();
    const revoke = (id: number) => async () => {
      t.database.db.delete(sessions).where(eq(sessions.userId, id)).run();
      return 'hash that must not be stored';
    };
    vi.mocked(hashPassword).mockImplementationOnce(revoke(user.id));
    const own = await call('POST', '/api/auth/password', { password: 'a much better password' }, client);
    expect(own.statusCode).toBe(401);
    expect((await login('mara', password)).statusCode).toBe(200);

    const adminId = t.database.db.select().from(users).where(eq(users.username, 'robin')).get()?.id as number;
    vi.mocked(hashPassword).mockImplementationOnce(revoke(adminId));
    expect((await call('POST', '/api/users', { username: 'late', role: 'admin' })).statusCode).toBe(401);
    expect(t.database.db.select().from(users).where(eq(users.username, 'late')).get()).toBeUndefined();
  });

  it('keeps a language per account, open until chosen and only for a completed sign-in', async () => {
    const { user, password } = await create('viewer', 'viewer');
    const client = sessionFor(user.id);
    const localeOf = async (c?: Client) => (await call('GET', '/api/auth/session', undefined, c)).json().user.locale;
    expect(await localeOf(client)).toBeNull();
    expect((await call('PUT', '/api/auth/locale', { locale: 'en' }, client)).statusCode).toBe(200);
    expect([await localeOf(client), await localeOf(sessionFor(user.id)), await localeOf()]).toEqual(['en', 'en', null]);
    expect((await call('PUT', '/api/auth/locale', { locale: 'fr' }, client)).statusCode).toBe(400);

    const halfway = sessionTokenFrom(await login('viewer', password)) as string;
    const { csrfToken } = (await call('GET', '/api/auth/session', undefined, { token: halfway, csrf: '' })).json();
    const early = await call('PUT', '/api/auth/locale', { locale: 'de' }, { token: halfway, csrf: csrfToken });
    expect(early.statusCode).toBe(403);
    const forged = await call('PUT', '/api/auth/locale', { locale: 'de' }, { ...client, csrf: 'wrong' });
    expect(forged.statusCode).toBe(403);
    expect(await localeOf(client)).toBe('en');
  });

  it('resets the second factor and signs the account out', async () => {
    const { user } = await create();
    sessionFor(user.id);
    t.database.db.insert(userTotp).values({ userId: user.id, confirmedAt: t.clock.now }).run();
    const throttle = new Throttle(t.database.db, () => t.clock.now);
    for (let i = 0; i < 5; i++) throttle.recordAccountFailure(secondFactorKey('mara'));
    const reset = await call('POST', `/api/users/${user.id}/reset-2fa`);
    expect(reset.json()).toMatchObject({ id: user.id, mfa: false });
    expect(throttle.accountWait(secondFactorKey('mara'))).toBe(0);
    expect(sessionCount(user.id)).toBe(0);
    expect(audits()).toContainEqual({
      event: 'auth.mfa_reset',
      targetId: String(user.id),
      details: { via: 'admin', sessionsRevoked: 1 },
    });
  });

  it('checks the session again when the body arrives, so a held-back request does not outlive a revocation', async () => {
    const { user } = await create('mallory', 'admin');
    const accomplice = await create('accomplice', 'viewer');
    const { token, csrf } = sessionFor(user.id);
    t.database.db
      .update(sessions)
      .set({ elevatedUntil: t.clock.now + 60_000 })
      .where(eq(sessions.csrfToken, csrf))
      .run();
    // `inject` delivers the body at once; only a real socket can send the headers and wait.
    await app.listen({ port: 0, host: '127.0.0.1' });
    const body = JSON.stringify({ role: 'admin' });
    const socket = connect((app.server.address() as AddressInfo).port, '127.0.0.1');
    let answer = '';
    socket.on('data', (chunk) => {
      answer += chunk;
    });
    const closed = new Promise((resolve) => socket.on('close', resolve));
    const passedGuard = new Promise((resolve) => app.server.once('request', resolve));
    socket.write(
      [
        `PATCH /api/users/${accomplice.user.id} HTTP/1.1`,
        'Host: x',
        'Connection: close',
        `Cookie: __Host-rxf_session=${token}`,
        `X-CSRF-Token: ${csrf}`,
        'Content-Type: application/json',
        `Content-Length: ${body.length}`,
        '\r\n',
      ].join('\r\n'),
    );
    await passedGuard;
    await new Promise((resolve) => setImmediate(resolve));
    expect((await call('PATCH', `/api/users/${user.id}`, { status: 'disabled' })).statusCode).toBe(200);
    socket.write(body);
    await closed;
    expect(answer).toMatch(/^HTTP\/1\.1 401 /);
    expect(t.database.db.select().from(users).where(eq(users.id, accomplice.user.id)).get()?.role).toBe('viewer');
  });

  it('counts failures of logins that were sent in parallel', async () => {
    const { password } = await create();
    const guesses = [...Array.from({ length: 11 }, (_, i) => `wrong guess ${i}`), password];
    const answers = await Promise.all(guesses.map((guess) => login('mara', guess)));
    // Two checks run at once and may finish in either order, so only the numbers are fixed.
    const codes = answers.map((res) => res.statusCode);
    expect(codes.toSorted()).toEqual([...Array(5).fill(401), ...Array(7).fill(429)]);
    expect(codes.at(-1)).toBe(429);
  });

  it('answers 404 for accounts that do not exist', async () => {
    await elevate(t, admin);
    expect((await call('PATCH', '/api/users/999', { role: 'viewer' })).json().error.code).toBe('USER_NOT_FOUND');
    expect((await call('POST', '/api/users/999/reset-2fa')).json().error.code).toBe('USER_NOT_FOUND');
    expect((await call('POST', '/api/users/999/reset-password')).json().error.code).toBe('USER_NOT_FOUND');
  });

  it('lets everyone change their own password after a re-authentication', async () => {
    const { user, password } = await create('viewer', 'viewer');
    const client = sessionFor(user.id);
    sessionFor(user.id);
    const change = (value: string) => call('POST', '/api/auth/password', { password: value }, client);
    expect((await change('a much better password')).json().error.code).toBe('REAUTH_REQUIRED');
    t.database.db
      .update(sessions)
      .set({ elevatedUntil: t.clock.now + 60_000 })
      .where(eq(sessions.csrfToken, client.csrf))
      .run();
    expect((await change('short')).json().error).toMatchObject({
      code: 'WEAK_PASSWORD',
      details: { problem: 'too_short' },
    });
    expect((await change('a much better password')).statusCode).toBe(200);
    // This device stays signed in, every other one does not.
    expect(sessionCount(user.id)).toBe(1);
    expect((await call('GET', '/api/instances', undefined, client)).statusCode).toBe(200);
    expect((await login('viewer', password)).statusCode).toBe(401);
    const fresh = await login('viewer', 'a much better password');
    expect(sessionTokenFrom(fresh)).not.toBeNull();
    expect(audits().map((e) => e.event)).toContain('auth.password_changed');
  });
});
