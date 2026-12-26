import { createHash, randomBytes } from 'node:crypto';

/** HTTP Digest (RFC 7616), as far as a FRITZ!Box needs it: `qop=auth` and no proxies. */
export interface Challenge {
  realm: string;
  nonce: string;
  opaque: string | null;
  algorithm: 'MD5' | 'SHA-256';
  /** Null for boxes that still speak RFC 2069. */
  qop: 'auth' | null;
  /** The nonce ran out; user and password were fine. */
  stale: boolean;
}

const MAX_HEADER = 2_000;
const PARAMETER = /([a-z]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s,"]+))/gi;
/** Goes back into a header, so nothing that could end the quotes or the line. */
const SAFE = /^[\x20-\x21\x23-\x5b\x5d-\x7e]*$/;

/** The first challenge this client can answer; null when there is none. */
export function parseChallenge(header: string | undefined): Challenge | null {
  if (!header || header.length > MAX_HEADER) return null;
  for (const part of header.split(/(?=\bDigest\s)/i)) {
    if (!/^Digest\s/i.test(part)) continue;
    const values = new Map([...part.matchAll(PARAMETER)].map((m) => [m[1]?.toLowerCase(), m[2] ?? m[3] ?? '']));
    const realm = values.get('realm');
    const nonce = values.get('nonce');
    const opaque = values.get('opaque') ?? null;
    const algorithm = (values.get('algorithm') ?? 'MD5').toUpperCase();
    const qops = values
      .get('qop')
      ?.split(',')
      .map((qop) => qop.trim().toLowerCase());
    if (realm === undefined || !nonce || (algorithm !== 'MD5' && algorithm !== 'SHA-256')) continue;
    if (qops && !qops.includes('auth')) continue;
    if (![realm, nonce, opaque ?? ''].every((value) => SAFE.test(value))) continue;
    const stale = values.get('stale')?.toLowerCase() === 'true';
    return { realm, nonce, opaque, algorithm, qop: qops ? 'auth' : null, stale };
  }
  return null;
}

/** The `Authorization` header for one request; `count` is how often this nonce was used, starting at 1. */
export function authorization(
  challenge: Challenge,
  request: { method: string; uri: string; username: string; password: string; count: number; cnonce?: string },
): string {
  const { realm, nonce, opaque, algorithm, qop } = challenge;
  const { method, uri, username, password, count } = request;
  const hash = (text: string) =>
    createHash(algorithm === 'MD5' ? 'md5' : 'sha256')
      .update(text, 'utf8')
      .digest('hex');
  const cnonce = request.cnonce ?? randomBytes(16).toString('hex');
  const nc = count.toString(16).padStart(8, '0');
  const secret = hash(`${username}:${realm}:${password}`);
  const target = hash(`${method}:${uri}`);
  const response = hash(qop ? `${secret}:${nonce}:${nc}:${cnonce}:${qop}:${target}` : `${secret}:${nonce}:${target}`);
  return `Digest ${[
    `username="${username}"`,
    `realm="${realm}"`,
    `nonce="${nonce}"`,
    `uri="${uri}"`,
    `algorithm=${algorithm}`,
    `response="${response}"`,
    ...(qop ? [`qop=${qop}`, `nc=${nc}`, `cnonce="${cnonce}"`] : []),
    ...(opaque !== null ? [`opaque="${opaque}"`] : []),
  ].join(', ')}`;
}
