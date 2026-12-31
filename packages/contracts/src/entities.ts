import * as z from 'zod/mini';

/** Core entity kinds every plugin writes into (ADR 0004). */
export const entityKinds = [
  'Host',
  'Guest',
  'NetworkDevice',
  'Client',
  'Service',
  'Backup',
  'Certificate',
  'StoragePool',
] as const;
export type EntityKind = (typeof entityKinds)[number];

export const entityStatuses = ['ok', 'warn', 'crit', 'unknown', 'paused'] as const;
export type EntityStatus = (typeof entityStatuses)[number];

export const entityKind = z.enum(entityKinds);
export const entityStatus = z.enum(entityStatuses);

export const entityResponse = z.object({
  id: z.number(),
  instanceId: z.string(),
  pluginId: z.string(),
  kind: entityKind,
  externalId: z.string(),
  name: z.string(),
  status: entityStatus,
  statusReason: z.nullable(z.string()),
  lastSeen: z.nullable(z.number()),
  attrs: z.record(z.string(), z.unknown()),
  updatedAt: z.number(),
});

export const entityListResponse = z.object({ entities: z.array(entityResponse) });

export const entityQuery = z.object({
  instanceId: z.optional(z.string().check(z.regex(/^[0-9a-f-]{36}$/))),
  kind: z.optional(entityKind),
  /** One state or several, separated by commas. */
  status: z.optional(
    z.pipe(
      z.pipe(
        z.string(),
        z.transform((list) => list.split(',')),
      ),
      z.array(entityStatus),
    ),
  ),
});

/** `backs-up` is the other direction of `backed-up-by`; `same-as`: another plugin's view of the same machine. */
const linkRelation = z.enum(['backed-up-by', 'backs-up', 'same-as']);

export const entityLinksResponse = z.object({
  links: z.array(
    z.object({
      /** The entity of the asked instance. */
      entityId: z.number(),
      relation: linkRelation,
      target: z.object({
        id: z.number(),
        instanceId: z.string(),
        instanceName: z.string(),
        pluginId: z.string(),
        kind: entityKind,
        name: z.string(),
        status: entityStatus,
      }),
    }),
  ),
});
export const entityLinksQuery = z.object({ instanceId: z.string().check(z.regex(/^[0-9a-f-]{36}$/)) });

export type EntityLink = z.infer<typeof entityLinksResponse>['links'][number];
export type EntityResponse = z.infer<typeof entityResponse>;
