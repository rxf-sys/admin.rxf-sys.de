import * as z from 'zod/mini';
import { entityKind } from './entities.ts';

/** Collector health of an instance, as shown next to its status (ADR 0003, 0007). */
/**
 * `certificate-changed`: a pinned certificate no longer matches; collectors stay stopped until re-trusted.
 * `credentials-rejected`: the device refused the sign-in; collectors stay stopped until the instance restarts.
 */
export const instanceHealth = z.enum([
  'idle',
  'ok',
  'failing',
  'breaker-open',
  'certificate-changed',
  'credentials-rejected',
]);
export type InstanceHealth = z.infer<typeof instanceHealth>;

/** The server sends a `ping` this often; a tab that hears nothing for longer takes the connection for dead. */
export const STREAM_HEARTBEAT_MS = 25_000;

/**
 * Events on `GET /api/stream` (ADR 0007). They only say what changed; the browser fetches data through the
 * normal API, so role checks live in one place.
 */
export const streamEventData = {
  /** Brings the time of the server, because the clock of a device can be off. */
  hello: z.object({ connectionId: z.string(), now: z.number() }),
  ping: z.object({}),
  entities: z.object({
    instanceId: z.string(),
    kinds: z.array(entityKind),
    version: z.number(),
    /** Whether the list of what needs attention may have changed: who is on it, or their names, states and reasons. */
    problems: z.boolean(),
  }),
  metrics: z.object({ instanceId: z.string() }),
  /** A query of the instance succeeded, with or without news. It brings the time, so nobody has to ask for it. */
  collected: z.object({ instanceId: z.string(), at: z.number() }),
  instance: z.object({
    instanceId: z.string(),
    status: z.enum(['draft', 'active', 'paused', 'deleted']),
    health: instanceHealth,
  }),
  /** Progress or outcome of an action run; the browser fetches the run for details. */
  action: z.object({
    runId: z.string(),
    instanceId: z.string(),
    status: z.enum(['running', 'succeeded', 'failed']),
    progress: z.number(),
  }),
  /** An alert fired, was acknowledged or resolved. */
  alerts: z.object({}),
  session: z.object({ revoked: z.literal(true) }),
};

export type StreamEventType = keyof typeof streamEventData;
export type StreamEventData<T extends StreamEventType> = z.infer<(typeof streamEventData)[T]>;

/** The instances whose widgets are visible in one tab; drives active vs. background polling. */
export const watchRequest = z.object({
  connectionId: z.string().check(z.regex(/^[A-Za-z0-9_-]{22}$/)),
  instanceIds: z.array(z.string().check(z.regex(/^[0-9a-f-]{36}$/))).check(z.maxLength(200)),
});
