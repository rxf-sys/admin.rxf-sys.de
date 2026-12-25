import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSession } from './auth/sessions.ts';
import { boards, users } from './db/schema.ts';
import { signedInAdmin, type TestApp, testApp } from './test-support.ts';

const card = (id: string, rest: object = {}) => ({ id, width: 'full', hidden: false, ...rest });

describe('boards', () => {
  let t: TestApp;
  let robin: { token: string; csrf: string };
  let mara: { token: string; csrf: string };
  let maraId: number;

  beforeEach(async () => {
    t = testApp();
    robin = await signedInAdmin(t);
    maraId = t.database.db
      .insert(users)
      .values({ username: 'mara', role: 'viewer', createdAt: 1 })
      .returning({ id: users.id })
      .get().id;
    const session = createSession(
      t.database.db,
      { userId: maraId, mfaDone: true, ip: null, userAgent: null },
      t.clock.now,
    );
    mara = { token: session.token, csrf: session.csrfToken };
  });

  afterEach(async () => {
    await t.app.close();
  });

  const call = (method: 'GET' | 'PUT' | 'DELETE', client: { token: string; csrf: string }, payload?: object) =>
    t.app.inject({
      method,
      url: '/api/board',
      headers: { cookie: `__Host-rxf_session=${client.token}`, 'x-csrf-token': client.csrf },
      ...(payload ? { payload } : {}),
    });

  it('keeps one board per account, for viewers too, and resets only the own one', async () => {
    expect((await call('GET', mara)).json()).toEqual({ layout: null });
    const hers = { cards: [card('i1', { width: 'half' }), card('alerts')] };
    const his = { cards: [card('alerts'), card('i1', { hidden: true })] };
    expect((await call('PUT', mara, { cards: [card('i1')] })).statusCode).toBe(200);
    expect((await call('PUT', mara, hers)).json()).toEqual({ layout: hers });
    expect((await call('PUT', robin, his)).statusCode).toBe(200);
    expect((await call('GET', mara)).json()).toEqual({ layout: hers });

    expect((await call('DELETE', robin)).json()).toEqual({ layout: null });
    expect((await call('GET', robin)).json()).toEqual({ layout: null });
    expect((await call('GET', mara)).json()).toEqual({ layout: hers });
  });

  it('goes with its account', async () => {
    await call('PUT', mara, { cards: [card('alerts')] });
    t.database.db.delete(users).run();
    expect(t.database.db.select().from(boards).all()).toEqual([]);
  });

  it.each([
    ['the same card twice', { cards: [card('a'), card('a')] }],
    ['an unknown width', { cards: [card('a', { width: 'huge' })] }],
    ['an id with other characters', { cards: [card('<script>')] }],
    ['too many cards', { cards: Array.from({ length: 201 }, (_, i) => card(`i${i}`)) }],
  ])('refuses %s', async (_, layout) => {
    expect((await call('PUT', mara, layout)).statusCode).toBe(400);
    expect(t.database.db.select().from(boards).all()).toEqual([]);
  });

  it('needs a session and the CSRF token', async () => {
    expect((await t.app.inject({ method: 'GET', url: '/api/board' })).statusCode).toBe(401);
    expect((await call('PUT', { ...mara, csrf: 'wrong' }, { cards: [] })).statusCode).toBe(403);
  });
});
