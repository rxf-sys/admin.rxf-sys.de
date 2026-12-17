import type { Locale } from '@rxf/web-sdk';
import { formatBytes, translator } from '../i18n.ts';
import styles from '../pbs.module.css';

/** One usage line: label, native meter (accessible without colour) and the percentage in words. */
export function UsageMeter({
  what,
  pct,
  used,
  total,
  locale,
}: {
  what: 'cpu' | 'mem' | 'disk';
  pct: number | null;
  used?: number | null;
  total?: number | null;
  locale: Locale;
}) {
  const t = translator(locale);
  if (pct === null) return null;
  const label = t(`usage.${what}`);
  const detail =
    typeof used === 'number' && typeof total === 'number' && total > 0
      ? t('usage.of', { used: formatBytes(used, locale), total: formatBytes(total, locale) })
      : undefined;
  return (
    <span className={styles.meterRow} title={detail}>
      <span>{label}</span>
      <meter
        className={styles.meter}
        min={0}
        max={100}
        low={70}
        high={90}
        optimum={0}
        value={Math.min(pct, 100)}
        aria-label={t('usage.label', { what: label, pct })}
      />
      <span className={styles.value}>{Math.round(pct)} %</span>
    </span>
  );
}

export const percent = (used: unknown, total: unknown): number | null =>
  typeof used === 'number' && typeof total === 'number' && total > 0
    ? Math.round((Math.min(used, total) / total) * 1000) / 10
    : null;
