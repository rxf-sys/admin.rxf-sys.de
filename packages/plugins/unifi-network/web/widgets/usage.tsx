import type { Locale } from '@rxf/web-sdk';
import { translator } from '../i18n.ts';
import styles from '../unifi.module.css';

/** One usage line: label, native meter (accessible without colour) and the percentage in words. */
export function UsageMeter({ what, pct, locale }: { what: 'cpu' | 'mem'; pct: unknown; locale: Locale }) {
  const t = translator(locale);
  if (typeof pct !== 'number') return null;
  const label = t(`usage.${what}`);
  return (
    <span className={styles.meterRow}>
      <span>{label}</span>
      <meter
        className={styles.meter}
        min={0}
        max={100}
        low={70}
        high={90}
        optimum={0}
        value={Math.min(pct, 100)}
        aria-label={t('usage.label', { what: label, pct: Math.round(pct) })}
      />
      <span className={styles.value}>{Math.round(pct)} %</span>
    </span>
  );
}
