import { isTimeZone } from '@rxf/contracts';
import { type CoreCatalog, coreDe, createTranslator, type Translate, type Translation } from '@rxf/i18n';
import type { Locale } from '@rxf/web-sdk';

/** British English: day before month and a 24-hour clock, like the German texts. */
const TAGS = { de: 'de-DE', en: 'en-GB' } as const satisfies Record<Locale, string>;
const STORAGE_KEY = 'rxf.locale';

let current: Locale = 'de';
let translate = createTranslator(coreDe, TAGS.de);

export const t: Translate<CoreCatalog> = (key, params) => translate(key, params);

export type MessageKey = keyof CoreCatalog & string;

export function hasMessage(key: string): key is MessageKey {
  return Object.hasOwn(coreDe, key);
}

/** The language of this page load. */
export const currentLocale = (): Locale => current;

/** Text a plugin brings in both languages. */
export const localized = (text: Readonly<Record<Locale, string>>): string => text[current];

/** What this browser was set to; German unless someone chose otherwise. */
function storedLocale(): Locale {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'en' ? 'en' : 'de';
  } catch {
    // Storage is blocked in this browser, so there is no choice to read.
    return 'de';
  }
}

/** Remembers the language for this browser; false when it keeps nothing. It applies from the next page load. */
export function storeLocale(locale: Locale): boolean {
  try {
    localStorage.setItem(STORAGE_KEY, locale);
    // Some browsers drop the value without an error.
    return localStorage.getItem(STORAGE_KEY) === locale;
  } catch {
    return false;
  }
}

/**
 * Takes over the language of the signed-in account. True when the page has to load again for it. Never when
 * that would change nothing and repeat without end: the browser keeps nothing, or it already holds the
 * language and this page load could not fetch its texts.
 */
export function followAccount(locale: Locale | null): boolean {
  if (locale === null || locale === current || locale === storedLocale()) return false;
  return storeLocale(locale);
}

function use(locale: Locale, catalog: Translation<CoreCatalog>): void {
  current = locale;
  translate = createTranslator(catalog, TAGS[locale]);
  setTimeZone(null);
  document.documentElement.lang = locale;
}

/** Call before the first render. The English texts are a chunk of their own, so German users do not load them. */
export async function loadLocale(): Promise<void> {
  if (storedLocale() === 'de') return use('de', coreDe);
  const { coreEn } = await import('@rxf/i18n/en');
  use('en', coreEn);
}

const formatters = (timeZone?: string) => {
  const format = (style: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(TAGS[current], { ...style, timeZone }).format;
  return {
    day: format({ dateStyle: 'medium' }),
    time: format({ timeStyle: 'short' }),
    dateTime: format({ dateStyle: 'medium', timeStyle: 'short' }),
  };
};

let dates = formatters();

/** The time zone of the instance; null, or one this browser does not know, means the zone of the device. */
export function setTimeZone(name: string | null): void {
  dates = formatters(name !== null && isTimeZone(name) ? name : undefined);
}

export function formatDateTime(ms: number): string {
  return dates.dateTime(ms);
}

/** The time alone for today, with its date for any other day. */
export function formatTime(ms: number, now = Date.now()): string {
  return dates.day(ms) === dates.day(now) ? dates.time(ms) : dates.dateTime(ms);
}
