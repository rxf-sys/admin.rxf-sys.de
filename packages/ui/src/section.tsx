import type { ComponentProps, ReactNode } from 'react';
import styles from './section.module.css';

/** Muted text: what something means, how much there is, or `crit`: what went wrong. */
export function Note({ tone, ...props }: { tone?: 'crit' | undefined } & Omit<ComponentProps<'p'>, 'className'>) {
  return <p className={tone === 'crit' ? styles.crit : styles.note} {...props} />;
}

/** The title of a page about one object: the name comes from a server and can be long. */
export function PageTitle({ children }: { children: ReactNode }) {
  return <h1 className={styles.pageTitle}>{children}</h1>;
}

/** What belongs together, one below the other. */
export function Stack({ children }: { children: ReactNode }) {
  return <div className={styles.stack}>{children}</div>;
}

/** Text on the left, a button on the right. */
export function Head({ children }: { children: ReactNode }) {
  return <div className={styles.head}>{children}</div>;
}

/** A card on the page of a plugin. */
export function Section({ title, action, children }: { title?: string; action?: ReactNode; children: ReactNode }) {
  const heading = title ? <h2 className={styles.heading}>{title}</h2> : null;
  return (
    <section className={styles.section}>
      {action ? (
        <Head>
          {heading}
          {action}
        </Head>
      ) : (
        heading
      )}
      {children}
    </section>
  );
}
