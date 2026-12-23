import { isTimeZone } from '@rxf/contracts';
import { type CoreCatalog, coreDe, createTranslator } from '@rxf/i18n';

const LOCALE = 'de-DE';

/** German is the only UI language until the language setting arrives (roadmap). */
export const t = createTranslator(coreDe, LOCALE);

export type MessageKey = keyof CoreCatalog & string;

export function hasMessage(key: string): key is MessageKey {
  return Object.hasOwn(coreDe, key);
}

const formatter = (timeZone?: string) =>
  new Intl.DateTimeFormat(LOCALE, { dateStyle: 'medium', timeStyle: 'short', timeZone });

let dateTime = formatter();

/** The time zone of the instance; null, or one this browser does not know, means the zone of the device. */
export function setTimeZone(name: string | null): void {
  dateTime = formatter(name !== null && isTimeZone(name) ? name : undefined);
}

export function formatDateTime(ms: number): string {
  return dateTime.format(ms);
}
