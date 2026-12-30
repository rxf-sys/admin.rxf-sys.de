import type { ReactNode } from 'react';
import { t } from '../i18n.ts';
import { Logo } from '../ui/Logo.tsx';
import { Main } from '../ui/Main.tsx';
import styles from './auth.module.css';

/** Two-column sign-in frame from the design preview; the side column collapses on narrow screens. */
export function AuthLayout({ title, intro, children }: { title: string; intro?: ReactNode; children: ReactNode }) {
  return (
    <div className={styles.auth}>
      <section className={styles.side} aria-label={t('auth.side.label')}>
        <span className={styles.brand}>
          <Logo size="large" />
          {t('app.name')}
        </span>
        <h2 className={styles.claim}>{t('auth.side.title')}</h2>
        <ul className={styles.points}>
          <li>{t('auth.side.point1')}</li>
          <li>{t('auth.side.point2')}</li>
          <li>{t('auth.side.point3')}</li>
        </ul>
        <span className={styles.band} aria-hidden="true" />
      </section>
      <Main className={styles.main}>
        <div className={styles.card}>
          <span className={styles.brandNarrow}>
            <Logo size="large" />
            {t('app.name')}
          </span>
          <div>
            <h1>{title}</h1>
            {intro ? <p className={styles.sub}>{intro}</p> : null}
          </div>
          {children}
        </div>
      </Main>
    </div>
  );
}
