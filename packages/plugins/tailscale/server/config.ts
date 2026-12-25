import { defineConfig, field } from '@rxf/sdk';
import * as z from 'zod/mini';

/** The only peer: Tailscale's API. Fixed in code, never configurable (docs/integrations/tailscale.md, SSRF). */
export const API = 'https://api.tailscale.com';

/** Machine name, full MagicDNS name or `tag:<name>`. */
const deviceRef = z.string().check(z.regex(/^(?:tag:)?[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/));

export const config = defineConfig({
  clientId: field(z.string().check(z.regex(/^[A-Za-z0-9_-]{5,100}$/)), {
    label: { de: 'Client-ID', en: 'Client ID' },
  }),
  clientSecret: field(z.string().check(z.minLength(20), z.maxLength(200)), {
    label: { de: 'Client-Secret', en: 'Client secret' },
    secret: true,
  }),
  watched: field(z.optional(z.array(deviceRef).check(z.maxLength(100))), {
    label: { de: 'Wichtige Geräte', en: 'Important devices' },
    help: {
      de: 'Name oder Tag, z. B. nas oder tag:server. Nur sie lösen einen Alarm aus, wenn sie offline sind.',
      en: 'Name or tag, e.g. nas or tag:server. Only these raise an alert when they are offline.',
    },
  }),
});

export type TailscaleConfig = z.infer<typeof config.schema>;
