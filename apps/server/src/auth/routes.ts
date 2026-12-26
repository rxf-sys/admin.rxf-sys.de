import {
  backupCodesResponse,
  changePasswordRequest,
  codeRequest,
  localeRequest,
  loginRequest,
  loginResponse,
  reauthRequest,
  reauthResponse,
  sessionListResponse,
  sessionResponse,
  setupRequest,
  totpEnrolmentResponse,
} from '@rxf/contracts';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import * as z from 'zod/mini';
import { recordAudit } from '../audit.ts';
import type { MasterKey } from '../crypto/master-key.ts';
import type { Db } from '../db/database.ts';
import { userPasswords, users, userTotp, userWebauthnCredentials } from '../db/schema.ts';
import { AppError } from '../http/errors.ts';
import { readSettings } from '../settings.ts';
import { registerAccountRoutes } from './accounts.ts';
import { registerPasskeyRoutes } from './passkeys.ts';
import { checkPassword, hashPassword, verifyPassword } from './passwords.ts';
import {
  beginTotpEnrolment,
  confirmTotpEnrolment,
  consumeBackupCode,
  issueBackupCodes,
  verifyTotp,
} from './second-factor.ts';
import {
  assertSessionLive,
  clearedSessionCookie,
  createSession,
  elevateSession,
  listSessions,
  revokeSession,
  revokeSessionByPrefix,
  revokeUserSessions,
  type Session,
  sessionCookie,
} from './sessions.ts';
import { checkSetupCode, completeSetup, isSetupOpen } from './setup.ts';
import { accountKey, LOGIN_IP_RULE, SETUP_GLOBAL_RULE, SETUP_IP_RULE, secondFactorKey, Throttle } from './throttle.ts';

export interface AuthDeps {
  db: Db;
  masterKey: MasterKey;
  commonPasswords: ReadonlySet<string>;
  now: () => number;
  /** Origin the browser sees; passkeys are bound to its hostname. */
  publicOrigin: string;
}

const ok = z.object({ ok: z.literal(true) });

function tooManyAttempts(waitMs: number): AppError {
  const retryAfterSeconds = Math.ceil(waitMs / 1000);
  return new AppError(429, 'TOO_MANY_ATTEMPTS', 'Too many attempts, try again later', { retryAfterSeconds });
}

function requireSession(request: FastifyRequest): Session {
  // The route guard has already rejected requests without a session on these routes.
  if (!request.session) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in to continue');
  return request.session;
}

export function registerAuthRoutes(app: FastifyInstance, deps: AuthDeps): void {
  const { db, masterKey, commonPasswords, now } = deps;
  const throttle = new Throttle(db, now);
  const keys = [masterKey];
  const api = app.withTypeProvider<ZodTypeProvider>();

  const audit = (request: FastifyRequest, entry: Parameters<typeof recordAudit>[1]) =>
    recordAudit(db, { actorIp: request.ip, actorUserId: request.session?.userId ?? null, ...entry }, now);

  /** New session cookie; the previous session of this browser, if any, is revoked (rotation, lesson #2). */
  function startSession(request: FastifyRequest, reply: FastifyReply, userId: number, mfaDone: boolean): void {
    if (request.session) revokeSession(db, request.session.tokenHash);
    const { token } = createSession(
      db,
      { userId, mfaDone, ip: request.ip, userAgent: request.headers['user-agent'] ?? null },
      now(),
    );
    void reply.header('set-cookie', sessionCookie(token));
  }

  /** Replacing an existing factor needs a fresh re-authentication (ADR 0005). */
  function assertMayChangeFactor(session: Session): void {
    if ((session.hasTotp || session.hasPasskey) && !(session.elevatedUntil !== null && session.elevatedUntil > now())) {
      throw new AppError(403, 'REAUTH_REQUIRED', 'Confirm your identity again to do this');
    }
  }

  function assertPasswordPolicy(password: string): void {
    const problem = checkPassword(password, commonPasswords);
    if (problem) throw new AppError(400, 'WEAK_PASSWORD', 'The password does not meet the policy', { problem });
  }

  /**
   * Second factor: an unused backup code or a TOTP code. Only a right one clears the backoff of the wrong ones. The
   * lock does not hold back a right backup code: those cannot be guessed, and otherwise anyone who knows the password
   * could keep the owner out.
   */
  function checkSecondFactor(session: Session, code: string): boolean {
    const key = secondFactorKey(session.username);
    const t = now();
    if (!consumeBackupCode(db, session.userId, code, t)) {
      const wait = throttle.accountWait(key);
      if (wait > 0) throw tooManyAttempts(wait);
      if (!verifyTotp({ db, keys, userId: session.userId, username: session.username, code, now: t })) {
        throttle.recordAccountFailure(key);
        return false;
      }
    }
    throttle.clear(key);
    return true;
  }

  api.get(
    '/api/auth/session',
    { config: { auth: { role: 'public' } }, schema: { response: { 200: sessionResponse } } },
    async (request) => {
      const session = request.session;
      if (!session) return { authenticated: false as const, setupOpen: isSetupOpen(db) };
      const { name, timeZone } = readSettings(db);
      return {
        authenticated: true as const,
        user: { id: session.userId, username: session.username, role: session.role, locale: session.locale },
        mfa: session.mfaDone
          ? ('done' as const)
          : session.hasTotp || session.hasPasskey
            ? ('pending' as const)
            : ('setup_required' as const),
        csrfToken: session.csrfToken,
        elevatedUntil: session.elevatedUntil,
        instance: { name, timeZone },
      };
    },
  );

  api.post(
    '/api/setup',
    { config: { auth: { role: 'public' } }, schema: { body: setupRequest, response: { 201: ok } } },
    async (request, reply) => {
      // Once the first admin exists the endpoint is gone for good (ADR 0005).
      if (!isSetupOpen(db)) throw new AppError(404, 'NOT_FOUND', 'POST /api/setup does not exist');
      const ipKey = `setup-ip:${request.ip}`;
      const wait = Math.max(
        throttle.windowWait(ipKey, SETUP_IP_RULE),
        throttle.windowWait('setup-global', SETUP_GLOBAL_RULE),
      );
      if (wait > 0) throw tooManyAttempts(wait);
      if (!checkSetupCode(db, request.body.code, now())) {
        throttle.recordWindowFailure(ipKey, SETUP_IP_RULE);
        throttle.recordWindowFailure('setup-global', SETUP_GLOBAL_RULE);
        audit(request, { event: 'setup.failed', result: 'failure' });
        throw new AppError(401, 'INVALID_SETUP_CODE', 'The setup code is wrong or has expired');
      }
      assertPasswordPolicy(request.body.password);
      const hash = await hashPassword(request.body.password);
      const t = now();
      const userId = db.transaction((tx) => {
        const user = tx
          .insert(users)
          .values({ username: request.body.username, role: 'admin', createdAt: t })
          .returning({ id: users.id })
          .get();
        tx.insert(userPasswords).values({ userId: user.id, hash, updatedAt: t }).run();
        return user.id;
      });
      completeSetup(db, t);
      throttle.clear(ipKey);
      audit(request, {
        event: 'setup.completed',
        result: 'success',
        actorUserId: userId,
        targetType: 'user',
        targetId: String(userId),
      });
      startSession(request, reply, userId, false);
      return reply.code(201).send({ ok: true as const });
    },
  );

  api.post(
    '/api/auth/login',
    { config: { auth: { role: 'public' } }, schema: { body: loginRequest, response: { 200: loginResponse } } },
    async (request, reply) => {
      const { username, password } = request.body;
      const ipKey = `ip:${request.ip}`;
      const ipWait = throttle.windowWait(ipKey, LOGIN_IP_RULE);
      if (ipWait > 0) throw tooManyAttempts(ipWait);
      // Keyed by the submitted name, existing or not, so the lock reveals nothing about which accounts exist.
      const key = accountKey(username);
      const accountWait = throttle.accountWait(key);
      if (accountWait > 0) throw tooManyAttempts(accountWait);

      const row = db
        .select({ user: users, hash: userPasswords.hash })
        .from(users)
        .leftJoin(userPasswords, eq(userPasswords.userId, users.id))
        .where(eq(users.username, username))
        .get();
      const active = row?.user.status === 'active' ? row : undefined;
      const valid = await verifyPassword(active?.hash ?? null, password);
      // Logins sent in parallel all pass the gate above, so the failures counted meanwhile have to count here.
      const lateWait = Math.max(throttle.windowWait(ipKey, LOGIN_IP_RULE), throttle.accountWait(key));
      if (lateWait > 0) throw tooManyAttempts(lateWait);
      // The check takes a while: a password reset, or an account disabled, meanwhile must not open a session.
      const current = db
        .select({ hash: userPasswords.hash })
        .from(userPasswords)
        .innerJoin(users, eq(users.id, userPasswords.userId))
        .where(and(eq(users.username, username), eq(users.status, 'active')))
        .get();
      if (!active || !valid || current?.hash !== active.hash) {
        throttle.recordAccountFailure(key);
        throttle.recordWindowFailure(ipKey, LOGIN_IP_RULE);
        // Only names that exist: people type their password into the wrong field, and admins read this log.
        const details = row ? { username } : { unknownUser: true };
        audit(request, { event: 'auth.login', result: 'failure', details });
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Username or password is wrong');
      }
      throttle.clear(key);
      startSession(request, reply, active.user.id, false);
      audit(request, { event: 'auth.login', result: 'success', actorUserId: active.user.id });
      return { mfa: hasSecondFactor(active.user.id) ? ('pending' as const) : ('setup_required' as const) };
    },
  );

  function hasSecondFactor(userId: number): boolean {
    const passkey = db
      .select({ id: userWebauthnCredentials.id })
      .from(userWebauthnCredentials)
      .where(eq(userWebauthnCredentials.userId, userId))
      .get();
    return passkey !== undefined || totpEnrolled(userId);
  }

  function totpEnrolled(userId: number): boolean {
    const row = db
      .select({ confirmedAt: userTotp.confirmedAt })
      .from(userTotp)
      .where(eq(userTotp.userId, userId))
      .get();
    return row?.confirmedAt != null;
  }

  api.post(
    '/api/auth/2fa',
    { config: { auth: { role: 'viewer', mfa: 'optional' } }, schema: { body: codeRequest, response: { 200: ok } } },
    async (request, reply) => {
      const session = requireSession(request);
      if (session.mfaDone) throw new AppError(409, 'MFA_ALREADY_DONE', 'The second factor is already done');
      if (!session.hasTotp && !session.hasPasskey) {
        throw new AppError(409, 'MFA_SETUP_REQUIRED', 'Enrol a second factor first');
      }
      if (!checkSecondFactor(session, request.body.code)) {
        audit(request, { event: 'auth.mfa', result: 'failure' });
        throw new AppError(401, 'INVALID_CODE', 'The code is wrong or was already used');
      }
      startSession(request, reply, session.userId, true);
      audit(request, { event: 'auth.mfa', result: 'success' });
      return { ok: true as const };
    },
  );

  api.post(
    '/api/auth/totp/enrol',
    {
      config: { auth: { role: 'viewer', mfa: 'optional' } },
      schema: { response: { 200: totpEnrolmentResponse } },
    },
    async (request) => {
      const session = requireSession(request);
      assertMayChangeFactor(session);
      return beginTotpEnrolment(db, masterKey, session.userId, session.username);
    },
  );

  api.post(
    '/api/auth/totp/confirm',
    {
      config: { auth: { role: 'viewer', mfa: 'optional' } },
      schema: { body: codeRequest, response: { 200: backupCodesResponse } },
    },
    async (request, reply) => {
      const session = requireSession(request);
      assertMayChangeFactor(session);
      const confirmed = confirmTotpEnrolment({
        db,
        keys,
        userId: session.userId,
        username: session.username,
        code: request.body.code,
        now: now(),
      });
      if (!confirmed) throw new AppError(401, 'INVALID_CODE', 'The code is wrong or has expired');
      const backupCodes = issueBackupCodes(db, session.userId);
      // A changed factor ends every other session of the account.
      revokeUserSessions(db, session.userId, session.tokenHash);
      startSession(request, reply, session.userId, true);
      audit(request, {
        event: 'auth.mfa_enrolled',
        result: 'success',
        targetType: 'user',
        targetId: String(session.userId),
      });
      return { backupCodes };
    },
  );

  api.post(
    '/api/auth/backup-codes',
    {
      config: { auth: { role: 'viewer', elevated: true } },
      schema: { response: { 200: backupCodesResponse } },
    },
    async (request) => {
      const session = requireSession(request);
      const backupCodes = issueBackupCodes(db, session.userId);
      audit(request, { event: 'auth.backup_codes_renewed', result: 'success' });
      return { backupCodes };
    },
  );

  api.post(
    '/api/auth/reauth',
    { config: { auth: { role: 'viewer' } }, schema: { body: reauthRequest, response: { 200: reauthResponse } } },
    async (request) => {
      const session = requireSession(request);
      const key = accountKey(session.username);
      const wait = throttle.accountWait(key);
      if (wait > 0) throw tooManyAttempts(wait);
      const stored = db.select().from(userPasswords).where(eq(userPasswords.userId, session.userId)).get();
      const passwordOk = await verifyPassword(stored?.hash ?? null, request.body.password);
      assertSessionLive(db, session);
      const lateWait = throttle.accountWait(key);
      if (lateWait > 0) throw tooManyAttempts(lateWait);
      // Counted before the answer is known, and whatever is wrong: a right password with a wrong code must not be
      // free of charge, or a stolen session could use it to try out passwords.
      throttle.recordAccountFailure(key);
      if (!passwordOk || !checkSecondFactor(session, request.body.code)) {
        audit(request, { event: 'auth.reauth', result: 'failure' });
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Password or code is wrong');
      }
      throttle.clear(key);
      const elevatedUntil = elevateSession(db, session.tokenHash, now());
      audit(request, { event: 'auth.reauth', result: 'success' });
      return { elevatedUntil };
    },
  );

  api.post(
    '/api/auth/password',
    {
      config: { auth: { role: 'viewer', elevated: true } },
      schema: { body: changePasswordRequest, response: { 200: ok } },
    },
    async (request) => {
      const session = requireSession(request);
      assertPasswordPolicy(request.body.password);
      const hash = await hashPassword(request.body.password);
      assertSessionLive(db, session);
      const row = { hash, updatedAt: now() };
      // Same connection inside and outside, so all three writes happen or none does.
      db.transaction(() => {
        db.update(userPasswords).set(row).where(eq(userPasswords.userId, session.userId)).run();
        const sessionsRevoked = revokeUserSessions(db, session.userId, session.tokenHash);
        audit(request, { event: 'auth.password_changed', result: 'success', details: { sessionsRevoked } });
      });
      return { ok: true as const };
    },
  );

  api.put(
    '/api/auth/locale',
    { config: { auth: { role: 'viewer' } }, schema: { body: localeRequest, response: { 200: ok } } },
    async (request) => {
      const session = requireSession(request);
      // Not audited: a preference of one's own that gives and takes no access.
      db.update(users).set({ locale: request.body.locale }).where(eq(users.id, session.userId)).run();
      return { ok: true as const };
    },
  );

  api.post(
    '/api/auth/logout',
    { config: { auth: { role: 'viewer', mfa: 'optional' } }, schema: { response: { 200: ok } } },
    async (request, reply) => {
      const session = requireSession(request);
      revokeSession(db, session.tokenHash);
      void reply.header('set-cookie', clearedSessionCookie());
      audit(request, { event: 'auth.logout', result: 'success' });
      return { ok: true as const };
    },
  );

  api.get(
    '/api/auth/sessions',
    { config: { auth: { role: 'viewer' } }, schema: { response: { 200: sessionListResponse } } },
    async (request) => {
      const session = requireSession(request);
      return {
        sessions: listSessions(db, session.userId).map((s) => ({
          id: s.prefix,
          createdAt: s.createdAt,
          lastSeenAt: s.lastSeenAt,
          ip: s.ip,
          userAgent: s.userAgent,
          current: s.tokenHash === session.tokenHash,
        })),
      };
    },
  );

  api.delete(
    '/api/auth/sessions/:id',
    {
      config: { auth: { role: 'viewer' } },
      schema: { params: z.object({ id: z.string().check(z.regex(/^[0-9a-f]{8}$/)) }), response: { 200: ok } },
    },
    async (request) => {
      const session = requireSession(request);
      if (!revokeSessionByPrefix(db, session.userId, request.params.id)) {
        throw new AppError(404, 'NOT_FOUND', 'No such session');
      }
      audit(request, {
        event: 'auth.session_revoked',
        result: 'success',
        targetType: 'session',
        targetId: request.params.id,
      });
      return { ok: true as const };
    },
  );

  api.post(
    '/api/auth/sessions/revoke-others',
    { config: { auth: { role: 'viewer' } }, schema: { response: { 200: z.object({ revoked: z.number() }) } } },
    async (request) => {
      const session = requireSession(request);
      const revoked = revokeUserSessions(db, session.userId, session.tokenHash);
      audit(request, { event: 'auth.sessions_revoked', result: 'success', details: { revoked } });
      return { revoked };
    },
  );

  registerAccountRoutes(app, { db, now, throttle, requireSession, audit });
  registerPasskeyRoutes(app, {
    db,
    now,
    publicOrigin: deps.publicOrigin,
    requireSession,
    startSession,
    assertMayChangeFactor,
    loginGate(request, failed = false) {
      const ipKey = `ip:${request.ip}`;
      if (failed) throttle.recordWindowFailure(ipKey, LOGIN_IP_RULE);
      const wait = throttle.windowWait(ipKey, LOGIN_IP_RULE);
      if (wait > 0 && !failed) throw tooManyAttempts(wait);
    },
    audit,
  });
}
