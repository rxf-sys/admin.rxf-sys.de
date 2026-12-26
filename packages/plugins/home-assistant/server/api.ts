import { CredentialsRejectedError, originOf, type PluginContext } from '@rxf/sdk';
import * as z from 'zod/mini';
import type { HaConfig } from './config.ts';

/** `code` is stable; the texts of Home Assistant never get into a message or the log. */
export class HaError extends Error {
  override readonly name = 'HaError';
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export const tokenRejected = () =>
  // Home Assistant shows a notification for each failed sign-in and may ban the address: never try twice.
  new CredentialsRejectedError('TOKEN_INVALID', 'Home Assistant does not accept the token');

/** `GET /api/config` and the answer to `get_config` alike. The location of the home stays unread. */
export const haConfig = z.object({
  version: z.string(),
  recovery_mode: z.optional(z.boolean()),
  safe_mode: z.optional(z.boolean()),
});
export type HaInfo = z.infer<typeof haConfig>;

export const haStates = z.array(
  z.object({
    entity_id: z.string(),
    attributes: z.object({ friendly_name: z.optional(z.unknown()) }),
  }),
);

export async function read<T>(ctx: PluginContext<HaConfig>, path: string, schema: z.ZodMiniType<T>): Promise<T> {
  const res = await ctx.http.request('GET', `${originOf(ctx.config.url)}${path}`, {
    headers: { authorization: `Bearer ${ctx.secrets.token}` },
    signal: ctx.signal,
    timeoutMs: 10_000,
  });
  if (res.status === 401) throw tokenRejected();
  if (res.status === 403) throw new HaError('ADDRESS_BANNED', 'Home Assistant refuses this server (ip_bans.yaml)');
  if (res.status !== 200) throw new HaError('HTTP_STATUS', `${path} answered HTTP ${res.status}`);
  if (res.truncated) throw new HaError('LIST_TOO_LONG', 'Home Assistant has more entities than can be listed');
  let body: unknown;
  try {
    body = JSON.parse(res.body);
  } catch {
    body = null;
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new HaError('NOT_HOME_ASSISTANT', `${path} is not an answer of Home Assistant`);
  return parsed.data;
}

/** One line without control characters. Cut first, for the text may be as long as a message can be. */
export const oneLine = (value: string, max: number) => value.slice(0, max).replace(/\p{C}/gu, ' ').trim();

/** For people, and never empty. */
export function nameOf(value: unknown, entityId: string): string {
  return (typeof value === 'string' ? oneLine(value, 200) : '') || entityId;
}
