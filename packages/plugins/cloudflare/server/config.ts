import { defineConfig, field } from '@rxf/sdk';
import * as z from 'zod/mini';

/** The only peer: Cloudflare's API. Fixed in code, never configurable (docs/integrations/cloudflare.md, SSRF). */
export const API = 'https://api.cloudflare.com';

export const DEFAULT_CERT_WARN_DAYS = 14;

export const config = defineConfig({
  accountId: field(z.string().check(z.regex(/^[0-9a-f]{32}$/)), {
    label: { de: 'Account-ID', en: 'Account ID' },
    help: { de: 'Dashboard › Account-Übersicht, rechte Spalte.', en: 'Dashboard › account overview, right column.' },
  }),
  apiToken: field(z.string().check(z.minLength(20), z.maxLength(200)), {
    label: { de: 'API-Token (nur lesen)', en: 'API token (read-only)' },
    secret: true,
  }),
  actionToken: field(z.optional(z.string().check(z.maxLength(200))), {
    label: { de: 'Token für „Cache leeren“ (optional)', en: 'Token for "purge cache" (optional)' },
    help: {
      de: 'Ein zweites Token nur mit Zone › Cache Purge. Ohne es gibt es keine Aktion.',
      en: 'A second token with Zone › Cache Purge only. Without it there is no action.',
    },
    secret: true,
  }),
  certWarnDays: field(z.optional(z.number().check(z.int(), z.minimum(1), z.maximum(90))), {
    label: { de: 'Zertifikate: warnen ab (Tage)', en: 'Certificates: warn from (days)' },
  }),
});

export type CfConfig = z.infer<typeof config.schema>;
