import {
  type AccountResponse,
  accountCredentialsResponse,
  accountListResponse,
  accountResponse,
  createAccountRequest,
  updateAccountRequest,
} from '@rxf/contracts';
import { and, eq, isNotNull, ne, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import * as z from 'zod/mini';
import type { recordAudit } from '../audit.ts';
import type { Db } from '../db/database.ts';
import { userPasswords, users, userTotp, userWebauthnCredentials } from '../db/schema.ts';
import { AppError } from '../http/errors.ts';
import { hashPassword } from './passwords.ts';
import { resetSecondFactor } from './second-factor.ts';
import { assertSessionLive, type Role, revokeUserSessions, type Session } from './sessions.ts';
import { accountKey, secondFactorKey, type Throttle } from './throttle.ts';
import { groupCode, randomBase32 } from './tokens.ts';

const INITIAL_PASSWORD_LENGTH = 20; // 100 bits

type UserRow = typeof users.$inferSelect;
type AccountChange = { role?: Role | undefined; status?: UserRow['status'] | undefined };

function listAccounts(db: Db, id?: number): AccountResponse[] {
  return db
    .select({
      id: users.id,
      username: users.username,
      role: users.role,
      status: users.status,
      createdAt: users.createdAt,
      mfa: sql<number>`(
        exists (select 1 from ${userTotp} where ${userTotp.userId} = ${users.id} and ${isNotNull(userTotp.confirmedAt)})
        or exists (select 1 from ${userWebauthnCredentials} where ${userWebauthnCredentials.userId} = ${users.id})
      )`,
    })
    .from(users)
    .where(id === undefined ? undefined : eq(users.id, id))
    .orderBy(users.id)
    .all()
    .map((row) => ({ ...row, mfa: row.mfa === 1 }));
}

function getAccount(db: Db, id: number): AccountResponse {
  const [account] = listAccounts(db, id);
  if (!account) throw new AppError(404, 'USER_NOT_FOUND', 'There is no such account');
  return account;
}

/**
 * Changes role or status and ends the account's sessions when something really changed (ADR 0005). The check
 * for the last admin runs in the same transaction, so two admins cannot demote each other at once.
 */
export function updateAccount(db: Db, id: number, change: AccountChange) {
  return db.transaction((tx) => {
    const before = tx.select().from(users).where(eq(users.id, id)).get();
    if (!before) throw new AppError(404, 'USER_NOT_FOUND', 'There is no such account');
    const after = { role: change.role ?? before.role, status: change.status ?? before.status };
    const isActiveAdmin = (u: { role: string; status: string }) => u.role === 'admin' && u.status === 'active';
    if (isActiveAdmin(before) && !isActiveAdmin(after)) {
      const other = tx
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.role, 'admin'), eq(users.status, 'active'), ne(users.id, id)))
        .get();
      if (!other) throw new AppError(409, 'LAST_ADMIN', 'This is the last active admin');
    }
    const details = {
      ...(after.role !== before.role ? { role: { from: before.role, to: after.role } } : {}),
      ...(after.status !== before.status ? { status: { from: before.status, to: after.status } } : {}),
    };
    const changed = Object.keys(details).length > 0;
    if (changed) {
      tx.update(users).set(after).where(eq(users.id, id)).run();
      // Same connection, so this is part of the transaction.
      revokeUserSessions(db, id);
    }
    return { changed, details };
  });
}

interface AccountDeps {
  db: Db;
  now: () => number;
  throttle: Throttle;
  requireSession(request: FastifyRequest): Session;
  audit(request: FastifyRequest, entry: Parameters<typeof recordAudit>[1]): void;
}

/**
 * Account management (ADR 0005): admins only, every change behind a re-authentication. Accounts are disabled,
 * not deleted, so the audit log keeps its actors.
 */
export function registerAccountRoutes(app: FastifyInstance, deps: AccountDeps): void {
  const { db, now, throttle, requireSession, audit } = deps;
  const api = app.withTypeProvider<ZodTypeProvider>();
  const params = z.object({ id: z.coerce.number().check(z.int(), z.minimum(1)) });
  const changes = { config: { auth: { role: 'admin' as const, elevated: true } } };

  const onUser = (id: number) => ({ result: 'success' as const, targetType: 'user', targetId: String(id) });

  /** The own account is managed under "Security"; here a slip could lock the admin out. */
  function target(request: FastifyRequest, id: number): AccountResponse {
    if (requireSession(request).userId === id) {
      audit(request, {
        ...onUser(id),
        event: 'user.change_denied',
        result: 'denied',
        details: { code: 'OWN_ACCOUNT' },
      });
      throw new AppError(409, 'OWN_ACCOUNT', 'Your own account cannot be changed here');
    }
    return getAccount(db, id);
  }

  api.get(
    '/api/users',
    { config: { auth: { role: 'admin' } }, schema: { response: { 200: accountListResponse } } },
    async () => ({ users: listAccounts(db) }),
  );

  api.post(
    '/api/users',
    { ...changes, schema: { body: createAccountRequest, response: { 201: accountCredentialsResponse } } },
    async (request, reply) => {
      const { username, role } = request.body;
      const password = groupCode(randomBase32(INITIAL_PASSWORD_LENGTH));
      const hash = await hashPassword(password);
      assertSessionLive(db, requireSession(request));
      const t = now();
      const id = db.transaction((tx) => {
        // "Mara" next to "mara" would be a trap in the login and in the audit log.
        const taken = tx
          .select({ id: users.id })
          .from(users)
          .where(eq(sql`lower(${users.username})`, username.toLowerCase()))
          .get();
        if (taken) throw new AppError(409, 'USERNAME_TAKEN', 'This user name is already in use');
        const user = tx.insert(users).values({ username, role, createdAt: t }).returning({ id: users.id }).get();
        tx.insert(userPasswords).values({ userId: user.id, hash, updatedAt: t }).run();
        audit(request, { event: 'user.created', ...onUser(user.id), details: { username, role } });
        return user.id;
      });
      return reply.code(201).send({ user: getAccount(db, id), password });
    },
  );

  api.patch(
    '/api/users/:id',
    { ...changes, schema: { params, body: updateAccountRequest, response: { 200: accountResponse } } },
    async (request) => {
      const { id } = target(request, request.params.id);
      try {
        db.transaction(() => {
          const { changed, details } = updateAccount(db, id, request.body);
          if (changed) audit(request, { event: 'user.updated', ...onUser(id), details });
        });
      } catch (error) {
        // Outside the transaction, or the rollback would take the audit row with it.
        if (error instanceof AppError && error.code === 'LAST_ADMIN') {
          const details = { code: error.code };
          audit(request, { ...onUser(id), event: 'user.change_denied', result: 'denied', details });
        }
        throw error;
      }
      return getAccount(db, id);
    },
  );

  api.post(
    '/api/users/:id/reset-password',
    { ...changes, schema: { params, response: { 200: accountCredentialsResponse } } },
    async (request) => {
      const { id, username } = target(request, request.params.id);
      const password = groupCode(randomBase32(INITIAL_PASSWORD_LENGTH));
      const hash = await hashPassword(password);
      assertSessionLive(db, requireSession(request));
      const row = { hash, updatedAt: now() };
      db.transaction(() => {
        db.insert(userPasswords)
          .values({ userId: id, ...row })
          .onConflictDoUpdate({ target: userPasswords.userId, set: row })
          .run();
        const sessionsRevoked = revokeUserSessions(db, id);
        throttle.clear(accountKey(username));
        throttle.clear(secondFactorKey(username));
        audit(request, { event: 'user.password_reset', ...onUser(id), details: { sessionsRevoked } });
      });
      return { user: getAccount(db, id), password };
    },
  );

  api.post(
    '/api/users/:id/reset-2fa',
    { ...changes, schema: { params, response: { 200: accountResponse } } },
    async (request) => {
      const { id } = target(request, request.params.id);
      db.transaction(() => {
        resetSecondFactor(db, id);
        const sessionsRevoked = revokeUserSessions(db, id);
        audit(request, { event: 'auth.mfa_reset', ...onUser(id), details: { via: 'admin', sessionsRevoked } });
      });
      return getAccount(db, id);
    },
  );
}
