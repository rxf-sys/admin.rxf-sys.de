import * as z from 'zod/mini';

/** TLS handling per target (ADR 0008, T10). A pin replaces the host name check; nothing disables TLS globally. */
export const tlsModes = ['system', 'pin-leaf', 'pin-spki', 'ca'] as const;
export type TlsMode = (typeof tlsModes)[number];

const sha256Hex = z.string().check(z.regex(/^[0-9a-f]{64}$/));

export const tlsSettings = z.object({
  mode: z.enum(tlsModes),
  /** SHA-256 of the leaf certificate (`pin-leaf`) or of its public key (`pin-spki`), lower-case hex. */
  pinSha256: z.optional(sha256Hex),
  caPem: z.optional(z.string()),
});

export type TlsSettings = z.infer<typeof tlsSettings>;

/**
 * Trust on first use, kept by the core (ADR 0008, T10): the connection test shows the certificate, an admin
 * confirms it with a re-authentication, and the core pins it for this origin. Until then the system trust
 * store applies, so a self-signed device fails with `TLS_SELF_SIGNED` and its certificate can be shown.
 */
export interface TofuTls {
  mode: 'tofu';
}

/** One allowed peer: an origin (`scheme://host:port`) plus its TLS settings. */
export interface Target {
  origin: string;
  tls: TlsSettings | TofuTls;
}

/**
 * Schemes a target may use: `http`/`https` for the HTTP client, `tcp`/`tls` for connection checks,
 * `dns` for a resolver (default port 53) and `icmp` for ping, which has no port.
 */
const DEFAULT_PORTS: Record<string, string | null> = {
  'http:': '80',
  'https:': '443',
  'tcp:': '',
  'tls:': '',
  'dns:': '53',
  'icmp:': null,
};

/** Normalises a URL to `scheme://host:port` (`icmp://host`) so allowlist comparisons are exact. */
export function originOf(url: string | URL): string {
  const parsed = typeof url === 'string' ? new URL(url) : url;
  const fallback = DEFAULT_PORTS[parsed.protocol];
  if (fallback === undefined) throw new Error(`unsupported scheme ${parsed.protocol}`);
  const host = parsed.hostname.toLowerCase();
  if (!host) throw new Error('target without host');
  if (fallback === null) return `${parsed.protocol}//${host}`;
  const port = parsed.port || fallback;
  if (!port) throw new Error(`${parsed.protocol} target without port`);
  return `${parsed.protocol}//${host}:${port}`;
}
