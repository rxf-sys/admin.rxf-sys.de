import { isIP } from 'node:net';
import { defineConfig, field } from '@rxf/sdk';
import * as z from 'zod/mini';

/**
 * An address, not a name: `fritz.box` is a real domain on the internet too. With another DNS server than the box, the
 * sign-in would go to a stranger, whose certificate may even be valid.
 */
const host = z.string().check(z.refine((value) => isIP(value) !== 0 && !value.includes('%'), 'IP address'));
/** Printable ASCII, for it goes into a header; without `"` and `\`, and without the `:` that separates it in the digest. */
const username = z.string().check(z.maxLength(64), z.regex(/^[ !#-9;-[\]-~]+$/));

export const config = defineConfig({
  host: field(host, {
    label: { de: 'Adresse', en: 'Address' },
    help: { de: 'IP-Adresse der FRITZ!Box, z. B. 192.168.178.1.', en: 'IP address, e.g. 192.168.178.1.' },
    adminOnly: true,
  }),
  username: field(username, {
    label: { de: 'Benutzer', en: 'User' },
  }),
  password: field(z.string().check(z.minLength(8), z.maxLength(200)), {
    label: { de: 'Kennwort', en: 'Password' },
    secret: true,
  }),
  tlsMode: field(z.enum(['tofu', 'off']), {
    label: { de: 'Verbindung', en: 'Connection' },
    adminOnly: true,
  }),
});

export type FritzConfig = z.infer<typeof config.schema>;

/** The ports of TR-064; AVM does not let anyone change them. */
export function originOfConfig(cfg: FritzConfig): string {
  const name = isIP(cfg.host) === 6 ? `[${cfg.host}]` : cfg.host;
  return cfg.tlsMode === 'off' ? `http://${name}:49000` : `https://${name}:49443`;
}
