import { type AccessToken, ExcessiveAccessError, type HttpResponse, type PluginContext } from '@rxf/sdk';
import * as z from 'zod/mini';
import { API, type TailscaleConfig } from './config.ts';

/** Failures of the Tailscale API itself, as stable codes (docs/integrations/tailscale.md). */
export class TailscaleError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'TailscaleError';
    this.code = code;
  }
}

export type Ctx = PluginContext<TailscaleConfig>;

/** The only right ever asked for, so even a client that may do more yields tokens that can only read. */
const SCOPE = 'devices:core:read';

export const TOKEN_PATH = '/api/v2/oauth/token';
/** `-` is the tailnet the token belongs to. */
export const DEVICES_PATH = '/api/v2/tailnet/-/devices';

const tokenAnswer = z.object({
  access_token: z.string().check(z.minLength(1)),
  expires_in: z.optional(z.number()),
  /** Separated by spaces; left out when it is what was asked for (RFC 6749, section 5.1). */
  scope: z.optional(z.string()),
});
const oauthError = z.object({ error: z.string() });

/** A detail in an unexpected form counts as missing, so one odd device does not hide all the others. */
const detail = <T extends z.ZodMiniType>(schema: T) => z.catch(z.optional(schema), undefined);

/** Fields of `Device` in tailscale-client-go-v2 v2.13.0 that this plugin reads. Owners' addresses stay out. */
const device = z.object({
  nodeId: z.string().check(z.minLength(1), z.maxLength(200)),
  name: z.string(),
  hostname: detail(z.string()),
  os: detail(z.string()),
  tags: detail(z.array(z.string())),
  clientVersion: detail(z.string()),
  updateAvailable: detail(z.boolean()),
  authorized: detail(z.boolean()),
  isExternal: detail(z.boolean()),
  connectedToControl: detail(z.boolean()),
  /** Missing while the device is connected. */
  lastSeen: detail(z.string()),
  expires: detail(z.string()),
  keyExpiryDisabled: detail(z.boolean()),
  tailnetLockError: detail(z.string()),
});
export type Device = z.infer<typeof device>;

const deviceList = z.object({ devices: z.array(device) });

function parse(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

/** Failures every endpoint shares; error texts from Tailscale never reach a message or the log. */
function assertAnswered({ status }: HttpResponse): void {
  if (status === 429) throw new TailscaleError('TS_RATE_LIMITED', 'Tailscale API limit reached');
  if (status >= 500) throw new TailscaleError('TS_UPSTREAM', `Tailscale answered ${status}`);
}

/** OAuth client credentials: the token lasts about an hour (RFC 6749, section 4.4). */
async function requestToken(ctx: Ctx): Promise<AccessToken> {
  const res = await ctx.http.request('POST', `${API}${TOKEN_PATH}`, {
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: ctx.config.clientId,
      client_secret: ctx.secrets.clientSecret ?? '',
      scope: SCOPE,
    }).toString(),
    signal: ctx.signal,
  });
  assertAnswered(res);
  const body = parse(res.body);
  if (res.status === 403 || oauthError.safeParse(body).data?.error === 'invalid_scope') {
    throw new TailscaleError('TS_SCOPE', `the client lacks ${SCOPE}`);
  }
  if (res.status === 400 || res.status === 401) {
    throw new TailscaleError('TS_CLIENT_INVALID', 'client id or secret was rejected');
  }
  const answer = tokenAnswer.safeParse(body);
  if (res.status !== 200 || !answer.success) {
    throw new TailscaleError('TS_INVALID_RESPONSE', `unexpected token answer (${res.status})`);
  }
  // Every reading scope ends in `:read`. A token that can do more must not be used, let alone kept.
  if ((answer.data.scope ?? SCOPE).split(' ').some((scope) => scope && !scope.endsWith(':read'))) {
    throw new ExcessiveAccessError('TS_TOO_PERMISSIVE', 'the token can do more than read');
  }
  return { value: answer.data.access_token, expiresInMs: (answer.data.expires_in ?? 0) * 1000 };
}

export const accessToken = (ctx: Ctx): Promise<string> => ctx.tokens.get(() => requestToken(ctx));

/** All devices of the tailnet; the API has no pages. */
export async function listDevices(ctx: Ctx): Promise<Device[]> {
  const read = async () => {
    const token = await accessToken(ctx);
    const res = await ctx.http.request('GET', `${API}${DEVICES_PATH}`, {
      headers: { authorization: `Bearer ${token}` },
      signal: ctx.signal,
    });
    // Also after 403: rights corrected in the console apply to new tokens only.
    if (res.status === 401 || res.status === 403) ctx.tokens.drop(token);
    return res;
  };
  let res = await read();
  // A token can be revoked before it expires; a fresh one settles whether the client still works.
  if (res.status === 401) res = await read();
  assertAnswered(res);
  if (res.status === 401) throw new TailscaleError('TS_TOKEN_REJECTED', 'the access token was rejected');
  if (res.status === 403) throw new TailscaleError('TS_SCOPE', `the client lacks ${SCOPE}`);
  const answer = deviceList.safeParse(parse(res.body));
  if (res.status !== 200 || !answer.success) {
    throw new TailscaleError('TS_INVALID_RESPONSE', `unexpected device list (${res.status})`);
  }
  return answer.data.devices;
}
