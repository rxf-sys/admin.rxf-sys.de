import type { ComponentProps, ReactNode } from 'react';
import styles from './action.module.css';

/** A small button inside a card. The core's own buttons are larger. */
export function Button(props: Omit<ComponentProps<'button'>, 'type' | 'className'>) {
  return <button type="button" className={styles.button} {...props} />;
}

/** The buttons of an object, and what came of the last press. */
export function Actions({ result, children }: { result: string; children: ReactNode }) {
  return (
    <span className={styles.actions}>
      {children}
      <span className={styles.result} role="status">
        {result}
      </span>
    </span>
  );
}
