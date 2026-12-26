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
} as const;

/**
 * Everything this plugin may ask. SOAP names the action in a header and sends reading and writing ones to the
 * same path, so the core's allowlist of paths cannot tell `GetInfo` from `ForceTermination`: this list does
 * (docs/SECURITY.md, T9). `DeviceConfig` with its reboot is not even among the paths.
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
} as const satisfies Record<string, readonly [keyof typeof SERVICES, `Get${string}` | `X_AVM-DE_Get${string}`]>;

export type Read = keyof typeof READS;

export const REQUESTS: RequestRule[] = Object.values(SERVICES).map((path) => ({ method: 'POST', path }));

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decode(text: string): string {
  return text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(amp|lt|gt|quot|apos));/gi, (whole, dec, hex, name) => {
    if (name) return ENTITIES[name.toLowerCase()] ?? whole;
    const code = dec ? Number(dec) : Number.parseInt(hex, 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : '';
  });
}

/** Arguments of an answer. They are flat and carry no attributes, so this needs no XML parser. */
export function parseArguments(xml: string): Record<string, string> {
  const found: Record<string, string> = Object.create(null);
  for (const [, name, value] of xml.matchAll(/<(New[\w.-]{1,80})>([^<]*)<\/\1>/g)) {
    if (name) found[name] = decode(value ?? '').trim();
  }
  return found;
}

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

  async function send(read: Read): Promise<HttpResponse> {
    const [service, action] = READS[read];
    const type = `urn:dslforum-org:service:${service}:1`;
    const uri = SERVICES[service];
    count += 1;
    return ctx.http.request('POST', `${originOfConfig(ctx.config)}${uri}`, {
      headers: {
        'content-type': 'text/xml; charset=utf-8',
        soapaction: `${type}#${action}`,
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
        throw new CredentialsRejectedError('AUTH_INVALID', 'user name or password was rejected');
      }
    }
    if (res.status !== 200) throw failureOf(res, read);
    return parseArguments(res.body);
  };
}
