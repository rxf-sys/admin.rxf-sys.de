import { type BoardLayout, boardLayout, boardResponse } from '@rxf/contracts';
import { eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { Db } from './db/database.ts';
import { boards } from './db/schema.ts';
import { AppError } from './http/errors.ts';

function userIdOf(request: FastifyRequest): number {
  // The route guard has already rejected requests without a session on these routes.
  if (!request.session) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in to continue');
  return request.session.userId;
}

/**
 * The overview as each person arranged it (ADR 0004). Every route works on the board of the session's own
 * account; what a card shows is still decided by the routes behind it, so ids are not checked here.
 */
export function registerBoardRoutes(app: FastifyInstance, deps: { db: Db; now: () => number }): void {
  const { db, now } = deps;
  const api = app.withTypeProvider<ZodTypeProvider>();

  api.get(
    '/api/board',
    { config: { auth: { role: 'viewer' } }, schema: { response: { 200: boardResponse } } },
    async (request) => {
      const row = db
        .select()
        .from(boards)
        .where(eq(boards.userId, userIdOf(request)))
        .get();
      return { layout: row ? (JSON.parse(row.layoutJson) as BoardLayout) : null };
    },
  );

  api.put(
    '/api/board',
    { config: { auth: { role: 'viewer' } }, schema: { body: boardLayout, response: { 200: boardResponse } } },
    async (request) => {
      const saved = { layoutJson: JSON.stringify(request.body), updatedAt: now() };
      db.insert(boards)
        .values({ userId: userIdOf(request), ...saved })
        .onConflictDoUpdate({ target: boards.userId, set: saved })
        .run();
      return { layout: request.body };
    },
  );

  api.delete(
    '/api/board',
    { config: { auth: { role: 'viewer' } }, schema: { response: { 200: boardResponse } } },
    async (request) => {
      db.delete(boards)
        .where(eq(boards.userId, userIdOf(request)))
        .run();
      return { layout: null };
    },
  );
}
