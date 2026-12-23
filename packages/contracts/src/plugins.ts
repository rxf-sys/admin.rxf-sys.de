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
  name: z.string(),
  status: instanceStatus,
  health: instanceHealth,
  config: z.record(z.string(), z.unknown()),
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
