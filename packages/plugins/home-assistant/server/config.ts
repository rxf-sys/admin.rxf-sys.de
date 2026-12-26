import { defineConfig, field } from '@rxf/sdk';
import * as z from 'zod/mini';

/** Subscribing to more would only cost: the widget is a choice, not a copy of Home Assistant. */
const MAX_ENTITIES = 200;
/**
 * The rule of Home Assistant itself: no underscore at an edge, no two in the domain. It refuses the whole
 * subscription for a single id that breaks it.
 */
export const ENTITY_ID = /^(?!_)(?![a-z0-9_]*__[a-z0-9_]*\.)[a-z0-9_]+(?<!_)\.(?!_)[a-z0-9_]+(?<!_)$/;

/** Only scheme, host and port: the paths belong to the plugin. */
function isOrigin(value: string): boolean {
  const url = URL.parse(value);
  return (
    url !== null &&
    /^https?:$/.test(url.protocol) &&
    url.pathname === '/' &&
    !(url.search || url.hash || url.username || url.password)
  );
}

export const config = defineConfig({
  url: field(z.string().check(z.maxLength(300), z.refine(isOrigin, 'http(s)://host:port')), {
    label: { de: 'Adresse', en: 'Address' },
    help: { de: 'Zum Beispiel http://192.168.2.10:8123.', en: 'For example http://192.168.2.10:8123.' },
    adminOnly: true,
  }),
  /** Goes into a header, so no spaces or line breaks. */
  token: field(z.string().check(z.minLength(20), z.maxLength(1000), z.regex(/^[\w.-]+$/)), {
    label: { de: 'Zugangstoken', en: 'Access token' },
    secret: true,
  }),
  /** Empty while the choices cannot be read yet, i.e. before the first save. */
  entities: field(
    z.array(z.string().check(z.maxLength(200), z.regex(ENTITY_ID))).check(
      z.maxLength(MAX_ENTITIES),
      z.refine((ids) => new Set(ids).size === ids.length, 'no entity twice'),
    ),
    { label: { de: 'Entitäten', en: 'Entities' }, options: 'entities' },
  ),
});

export type HaConfig = z.infer<typeof config.schema>;
