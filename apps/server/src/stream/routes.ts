import { randomBytes } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import { STREAM_HEARTBEAT_MS, watchRequest } from '@rxf/contracts';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import * as z from 'zod/mini';
import { readSessionToken, resolveSession } from '../auth/sessions.ts';
import type { Scheduler } from '../collect/scheduler.ts';
import type { Db } from '../db/database.ts';
import { AppError } from '../http/errors.ts';
import type { BusEvent, EventBus } from './bus.ts';

export interface StreamRouteDeps {
  db: Db;
  bus: EventBus;
  scheduler: Scheduler;
  now: () => number;
  /** Shorter in tests. */
  heartbeatMs?: number;
}

/** Bytes a slow client may fall behind before the server drops it; it then reconnects and loads afresh. */
const MAX_PENDING_BYTES = 256 * 1024;
const MAX_CONNECTIONS_PER_SESSION = 10;
/** An account may have any number of sessions; without this limit it could take every connection. */
const MAX_CONNECTIONS_PER_ACCOUNT = 40;
const MAX_CONNECTIONS = 200;

interface Connection {
  sessionHash: string;
  userId: number;
  res: ServerResponse;
  /** Stops the heartbeat and unsubscribes; safe to call more than once. */
  stop: () => void;
}

function frame(event: BusEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event.data)}\n\n`;
}

export function registerStreamRoutes(app: FastifyInstance, deps: StreamRouteDeps): void {
  const { db, bus, scheduler, now } = deps;
  const connections = new Map<string, Connection>();
  const api = app.withTypeProvider<ZodTypeProvider>();

  // Before the server stops accepting: open streams would otherwise keep close() waiting forever.
  app.addHook('preClose', async () => {
    // Stop timers synchronously: the socket's 'close' event may come after the database is closed.
    for (const connection of connections.values()) {
      connection.stop();
      connection.res.destroy();
    }
  });

  api.get('/api/stream', { config: { auth: { role: 'viewer' } } }, async (request, reply) => {
    const session = request.session;
    const token = readSessionToken(request.headers.cookie);
    if (!session || !token) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in to continue');
    const ofAccount = [...connections.values()].filter((c) => c.userId === session.userId);
    const ofSession = ofAccount.filter((c) => c.sessionHash === session.tokenHash);
    if (
      ofSession.length >= MAX_CONNECTIONS_PER_SESSION ||
      ofAccount.length >= MAX_CONNECTIONS_PER_ACCOUNT ||
      connections.size >= MAX_CONNECTIONS
    ) {
      throw new AppError(429, 'TOO_MANY_STREAMS', 'Too many open live connections');
    }

    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      // Keeps any buffering proxy from holding events back; Caddy also sets flush_interval -1.
      'x-accel-buffering': 'no',
      connection: 'keep-alive',
    });
    const connectionId = randomBytes(16).toString('base64url');

    const send = (chunk: string) => {
      // After its end the response stays open until the client has taken everything, and a write would throw.
      if (res.destroyed || res.writableEnded) return;
      if (res.writableLength > MAX_PENDING_BYTES) {
        res.destroy();
        return;
      }
      res.write(chunk);
    };
    send(frame({ type: 'hello', data: { connectionId, now: now() } }));
    const unsubscribe = bus.subscribe((event) => send(frame(event)));

    // The heartbeat keeps proxies from closing an idle connection (Cloudflare: after about 100 s) and lets the
    // tab notice a dead one, so it is an event: a page never sees comments. It also re-checks the session
    // without extending it, so logout, revocation and timeouts end the stream within one beat (ADR 0005, 0007).
    const beat = () => {
      // Ended a beat ago, and the client has not even taken that.
      if (res.writableEnded) {
        res.destroy();
        return;
      }
      if (!resolveSession(db, token, now(), { touch: false })) {
        send(frame({ type: 'session', data: { revoked: true } }));
        res.end();
        return;
      }
      send(frame({ type: 'ping', data: {} }));
    };
    const heartbeat = setInterval(() => {
      try {
        beat();
      } catch (error) {
        // Nothing else catches it here, so a full disk, for one, would end the whole server. The tab reconnects.
        request.log.error({ err: error }, 'live connection dropped: its session could not be checked');
        res.destroy();
      }
    }, deps.heartbeatMs ?? STREAM_HEARTBEAT_MS);
    heartbeat.unref();

    const stop = () => {
      clearInterval(heartbeat);
      unsubscribe();
      connections.delete(connectionId);
      scheduler.unwatch(connectionId);
    };
    connections.set(connectionId, { sessionHash: session.tokenHash, userId: session.userId, res, stop });
    res.on('close', stop);
  });

  api.post(
    '/api/stream/watch',
    {
      config: { auth: { role: 'viewer' } },
      schema: { body: watchRequest, response: { 200: z.object({ ok: z.literal(true) }) } },
    },
    async (request) => {
      const connection = connections.get(request.body.connectionId);
      // Only the session that opened a stream may steer it.
      if (!connection || connection.sessionHash !== request.session?.tokenHash) {
        throw new AppError(404, 'STREAM_NOT_FOUND', 'There is no such live connection');
      }
      scheduler.watch(request.body.connectionId, [...new Set(request.body.instanceIds)]);
      return { ok: true as const };
    },
  );
}
