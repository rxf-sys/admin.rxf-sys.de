import type { Locale } from '@rxf/web-sdk';
import { formatBytes, translator } from './i18n.ts';

/** How much is in use, in per cent; null when it was not measured. */
export const percent = (used: unknown, total: unknown): number | null =>
  typeof used === 'number' && typeof total === 'number' && total > 0
    ? Math.round((Math.min(used, total) / total) * 1000) / 10
    : null;

/** The numbers behind the percentage. */
export const usedOf = (used: unknown, total: unknown, locale: Locale): string | undefined =>
  typeof used === 'number' && typeof total === 'number' && total > 0
    ? translator(locale)('usage.of', { used: formatBytes(used, locale), total: formatBytes(total, locale) })
    : undefined;
