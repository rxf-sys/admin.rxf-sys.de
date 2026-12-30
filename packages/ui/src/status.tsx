import type { ReactNode } from 'react';
import styles from './status.module.css';

/** `off` is a hollow ring: nothing is wrong, nothing is there. */
export type StatusColor = 'ok' | 'warn' | 'crit' | 'unknown' | 'paused' | 'off';

/** A state in words. The dot only repeats it in colour; without a status there is none. */
export function Status({ status, children }: { status?: StatusColor | undefined; children?: ReactNode }) {
  return (
    <span className={styles.status}>
      {status ? <span className={styles.dot} data-status={status} aria-hidden="true" /> : null}
      {children}
    </span>
  );
}
