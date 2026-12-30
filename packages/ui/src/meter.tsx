import type { ReactNode } from 'react';
import styles from './meter.module.css';

/**
 * One usage line: label, native meter (accessible without colour) and the percentage in words. Values come from
 * the attributes of an entity, so anything but a number means "not measured" and shows nothing.
 */
export function Meter({ label, pct, detail }: { label: string; pct: unknown; detail?: string | undefined }) {
  if (typeof pct !== 'number') return null;
  const value = `${Math.round(pct)} %`;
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
        aria-label={`${label}: ${value}`}
      />
      <span className={styles.value}>{value}</span>
    </span>
  );
}

/** The usage lines of a row, as its last cell. */
export function Meters({ children }: { children: ReactNode }) {
  return <span className={styles.meters}>{children}</span>;
}
