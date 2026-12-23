import { defineConfig, field } from '@rxf/sdk';
import * as z from 'zod/mini';

const address = z.email().check(z.maxLength(254));

export const config = defineConfig({
  host: field(z.string().check(z.regex(/^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/i)), {
    label: { de: 'SMTP-Server', en: 'SMTP server' },
    adminOnly: true,
  }),
  port: field(z.int().check(z.minimum(1), z.maximum(65_535)), { label: { de: 'Port', en: 'Port' }, adminOnly: true }),
  /** There is no unencrypted option: the password and the alerts would cross the network in plain text. */
  security: field(z.enum(['tls', 'starttls']), {
    label: { de: 'Verschlüsselung', en: 'Encryption' },
    adminOnly: true,
  }),
  username: field(z.optional(z.string().check(z.minLength(1), z.maxLength(254))), {
    label: { de: 'Benutzername', en: 'User name' },
    adminOnly: true,
  }),
  password: field(z.optional(z.string().check(z.maxLength(200))), {
    label: { de: 'Passwort', en: 'Password' },
    secret: true,
  }),
  from: field(address, { label: { de: 'Absender', en: 'Sender' }, adminOnly: true }),
  to: field(z.array(address).check(z.minLength(1), z.maxLength(10)), {
    label: { de: 'Empfänger', en: 'Recipients' },
    adminOnly: true,
  }),
});

export type EmailConfig = z.infer<typeof config.schema>;
