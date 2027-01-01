import * as z from 'zod/mini';
import { instanceHealth } from './stream.ts';

const localized = z.object({ de: z.string(), en: z.string() });

export const pluginSummary = z.object({
  id: z.string(),
  name: localized,
  description: localized,
  category: z.string(),
  icon: z.string(),
  version: z.string(),
  multiInstance: z.boolean(),
});

export const catalogResponse = z.object({ plugins: z.array(pluginSummary) });

export const instanceStatus = z.enum(['draft', 'active', 'paused']);

/** Secret fields appear only as "set / last changed", never with their value (ADR 0006). */
export const instanceResponse = z.object({
  id: z.string(),
  pluginId: z.string(),
  /** From the manifest; `channel` instances deliver alerts and have no data of their own. */
  category: z.string(),
  /** From the manifest: the name of a drawing in `@rxf/ui`. */
  icon: z.string(),
  name: z.string(),
  status: instanceStatus,
  health: instanceHealth,
  /** When a query last succeeded, whatever became of the others. Null before the first one, and for channels. */
  collectedAt: z.nullable(z.number()),
  /** Collectors that have not delivered for long while others have, each with the time it last did. */
  overdue: z.array(z.object({ id: z.string(), collectedAt: z.nullable(z.number()) })),
  /** Empty, like `secrets`, for everyone but admins. */
  config: z.record(z.string(), z.unknown()),
  /** Whether an admin can record anonymized answers of the device (`POST /api/instances/:id/recording`). */
  recordable: z.boolean(),
  secrets: z.record(z.string(), z.object({ set: z.boolean(), updatedAt: z.nullable(z.number()) })),
  createdAt: z.number(),
  updatedAt: z.number(),
});

/** An admin confirms the certificate the connection test showed; the server compares it once more live. */
export const trustCertificateRequest = z.object({
  origin: z.string().check(z.maxLength(300)),
  leafSha256: z.string().check(z.regex(/^[0-9a-f]{64}$/)),
});

export const optionsResponse = z.object({
  options: z.array(z.object({ value: z.string(), label: z.string() })),
});

export const pluginQueryRequest = z.object({ entityId: z.number().check(z.int(), z.positive()) });

/** What the plugin's own schema let through; its web part knows the fields. */
export const pluginQueryResponse = z.object({ result: z.record(z.string(), z.unknown()) });

/** Answers of a device as test data: anonymized by the server, and neither host nor credentials in it. */
export const recordingResponse = z.object({
  format: z.literal(1),
  plugin: z.object({ id: z.string(), version: z.string() }),
  /** Unix ms; tests replay the answers at this time. */
  recordedAt: z.number(),
  collectors: z.array(z.object({ id: z.string(), ok: z.boolean(), code: z.optional(z.string()) })),
  exchanges: z.array(
    z.object({
      collector: z.string(),
      method: z.string(),
      path: z.string(),
      query: z.record(z.string(), z.string()),
      /** Either an answer or the stable code of the failure. */
      status: z.optional(z.number()),
      headers: z.optional(z.record(z.string(), z.string())),
      json: z.optional(z.unknown()),
      text: z.optional(z.string()),
      error: z.optional(z.string()),
    }),
  ),
});

export type RecordingResponse = z.infer<typeof recordingResponse>;

export const instanceListResponse = z.object({ instances: z.array(instanceResponse) });

const instanceName = z.string().check(z.minLength(1), z.maxLength(80));

export const createInstanceRequest = z.object({
  pluginId: z.string().check(z.regex(/^[a-z0-9-]{1,40}$/)),
  name: instanceName,
  config: z.record(z.string(), z.unknown()),
});

/**
 * A partial update: missing fields stay as they are, `null` removes an optional field. An empty, missing or
 * `null` secret field leaves the stored secret unchanged.
 */
export const updateInstanceRequest = z.object({
  name: z.optional(instanceName),
  config: z.optional(z.record(z.string(), z.unknown())),
});

export const testResultResponse = z.object({
  ok: z.boolean(),
  capabilities: z.array(
    z.object({ id: z.string(), status: z.string(), code: z.optional(z.string()), message: z.optional(z.string()) }),
  ),
  tls: z.optional(
    z.array(
      z.object({
        origin: z.string(),
        leafSha256: z.string(),
        spkiSha256: z.string(),
        subject: z.string(),
        issuer: z.string(),
        subjectAltName: z.nullable(z.string()),
        validTo: z.string(),
        trusted: z.boolean(),
        /** True when the core can store a pin for this origin (a `tofu` target, ADR 0008). */
        pinnable: z.optional(z.boolean()),
      }),
    ),
  ),
});

export type InstanceResponse = z.infer<typeof instanceResponse>;
export type InstanceListResponse = z.infer<typeof instanceListResponse>;
export type TestResultResponse = z.infer<typeof testResultResponse>;
