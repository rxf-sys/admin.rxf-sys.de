import { CredentialsRejectedError, type HttpResponse, type PluginContext, type RequestRule } from '@rxf/sdk';
import { type FritzConfig, originOfConfig } from './config.ts';
import { authorization, type Challenge, parseChallenge } from './digest.ts';

/** Failures of TR-064 itself, as stable codes (docs/integrations/fritzbox.md). */
export class FritzError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'FritzError';
    this.code = code;
  }
}

export type Ctx = PluginContext<FritzConfig>;

const SERVICES = {
  DeviceInfo: '/upnp/control/deviceinfo',
  LANConfigSecurity: '/upnp/control/lanconfigsecurity',
  Layer3Forwarding: '/upnp/control/layer3forwarding',
  UserInterface: '/upnp/control/userif',
  WANCommonInterfaceConfig: '/upnp/control/wancommonifconfig1',
  WANDSLInterfaceConfig: '/upnp/control/wandslifconfig1',
  WANIPConnection: '/upnp/control/wanipconnection1',
  WANPPPConnection: '/upnp/control/wanpppconn1',
  'X_AVM-DE_OnTel': '/upnp/control/x_contact',
} as const;

/**
 * Everything this plugin may ask. SOAP sends reading and writing actions to the same path, so the rules for the
 * core name the action as well (docs/SECURITY.md, T9). `DeviceConfig` with its reboot is not even among the paths.
 */
const READS = {
  box: ['DeviceInfo', 'GetInfo'],
  update: ['UserInterface', 'GetInfo'],
  rights: ['LANConfigSecurity', 'X_AVM-DE_GetCurrentUser'],
  route: ['Layer3Forwarding', 'GetDefaultConnectionService'],
  link: ['WANCommonInterfaceConfig', 'GetCommonLinkProperties'],
  dsl: ['WANDSLInterfaceConfig', 'GetInfo'],
  wanIp: ['WANIPConnection', 'GetInfo'],
  wanPpp: ['WANPPPConnection', 'GetInfo'],
  calls: ['X_AVM-DE_OnTel', 'GetCallList'],
} as const satisfies Record<string, readonly [keyof typeof SERVICES, `Get${string}` | `X_AVM-DE_Get${string}`]>;

export type Read = keyof typeof READS;

const soapActionOf = ([service, action]: (typeof READS)[Read]) => `urn:dslforum-org:service:${service}:1#${action}`;

export const ruleOf = (read: Read) => ({
  method: 'POST' as const,
  path: SERVICES[READS[read][0]],
  soapAction: soapActionOf(READS[read]),
});

/** What the collectors and the test may ask. The call list has rules of its own (calls.ts). */
export const REQUESTS: RequestRule[] = (Object.keys(READS) as Read[]).filter((read) => read !== 'calls').map(ruleOf);

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decode(text: string): string {
  return text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(amp|lt|gt|quot|apos));/gi, (whole, dec, hex, name) => {
    if (name) return ENTITIES[name.toLowerCase()] ?? whole;
    const code = dec ? Number(dec) : Number.parseInt(hex, 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : '';
  });
}

/** Elements with text only. Answers are flat and carry no attributes, so this needs no XML parser. */
export function parseElements(xml: string): Record<string, string> {
  const found: Record<string, string> = Object.create(null);
  for (const [, name, value] of xml.matchAll(/<([A-Z][\w.-]{1,80})>([^<]*)<\/\1>/g)) {
    if (name) found[name] = decode(value ?? '').trim();
  }
  return found;
}

/** Text of the box for people: no control or invisible characters, and short; null when nothing is left. */
export const clean = (value: string | undefined, max: number) =>
  value
    ?.slice(0, 10 * max)
    .replace(/\p{C}/gu, '')
    .trim()
    .slice(0, max) || null;

const FAULTS: Record<string, string> = { 401: 'NOT_SUPPORTED', 606: 'RIGHT_MISSING' };

function failureOf(res: HttpResponse, read: Read): FritzError {
  const fault = /<errorCode>\s*(\d{3})\s*<\/errorCode>/.exec(res.body)?.[1];
  // 404: this box has no such service, e.g. DSL on cable.
  const code = res.status === 404 ? 'NOT_SUPPORTED' : (FAULTS[fault ?? ''] ?? (fault ? 'SOAP_FAULT' : 'HTTP_STATUS'));
  return new FritzError(code, `${READS[read].join('.')} failed (HTTP ${res.status}${fault ? `, fault ${fault}` : ''})`);
}

/**
 * Reads from the box, one call after the other. The nonce of the first challenge serves the whole session, which
 * saves the slow box every second request.
 */
export function openSession(ctx: Ctx): (read: Read) => Promise<Record<string, string>> {
  let challenge: Challenge | null = null;
  let count = 0;
  let accepted = false;

  async function send(read: Read): Promise<HttpResponse> {
    const [service, action] = READS[read];
    const type = `urn:dslforum-org:service:${service}:1`;
    const uri = SERVICES[service];
    count += 1;
    return ctx.http.request('POST', `${originOfConfig(ctx.config)}${uri}`, {
      headers: {
        'content-type': 'text/xml; charset=utf-8',
        soapaction: soapActionOf(READS[read]),
        ...(challenge
          ? {
              authorization: authorization(challenge, {
                method: 'POST',
                uri,
                username: ctx.config.username,
                password: ctx.secrets.password ?? '',
                count,
              }),
            }
          : {}),
      },
      body: `<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:${action} xmlns:u="${type}"></u:${action}></s:Body></s:Envelope>`,
      signal: ctx.signal,
    });
  }

  return async (read) => {
    let res = await send(read);
    // The first answer brings the nonce, a later one a new nonce. Only a fresh nonce tells whether the password is
    // wrong, and that is tried once: each failed sign-in brings the account closer to being locked.
    if (res.status === 401) {
      challenge = parseChallenge(res.headers['www-authenticate']);
      if (!challenge) throw new FritzError('AUTH_UNSUPPORTED', 'the box asks for a sign-in this plugin does not know');
      count = 0;
      res = await send(read);
      if (res.status === 401) {
        const again = parseChallenge(res.headers['www-authenticate']);
        challenge = null;
        if (again?.stale) throw new FritzError('AUTH_STALE', 'the box did not accept its own nonce');
        // The same password worked a moment ago, so this is about the one action.
        if (accepted) throw new FritzError('RIGHT_MISSING', `${READS[read].join('.')} was refused`);
        throw new CredentialsRejectedError('AUTH_INVALID', 'user name or password was rejected');
      }
    }
    if (res.status !== 200) throw failureOf(res, read);
    accepted ||= challenge !== null;
    return parseElements(res.body);
  };
}
