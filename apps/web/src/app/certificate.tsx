import type { TlsCertificate } from '@rxf/web-sdk';
import { formatDateTime, t } from '../i18n.ts';
import ui from '../ui/ui.module.css';
import styles from './certificate.module.css';

/** What a device presented, so that an admin can compare it before trusting it (ADR 0008). */
export function Certificate({
  certificate,
  onTrust,
  busy,
}: {
  certificate: TlsCertificate;
  onTrust?: () => void;
  busy: boolean;
}) {
  return (
    <section className={`${ui.callout} ${styles.cert}`} aria-labelledby={`cert-${certificate.leafSha256}`}>
      <h3 id={`cert-${certificate.leafSha256}`} className={styles.certTitle}>
        {t('onboarding.certTitle', { origin: certificate.origin })}
      </h3>
      <p>{t('onboarding.certIntro')}</p>
      <dl className={styles.certFacts}>
        <dt>{t('onboarding.certSubject')}</dt>
        <dd>{certificate.subjectAltName ?? certificate.subject}</dd>
        <dt>{t('onboarding.certIssuer')}</dt>
        <dd>{certificate.issuer}</dd>
        <dt>{t('onboarding.certValid')}</dt>
        <dd>
          {Number.isNaN(Date.parse(certificate.validTo))
            ? certificate.validTo
            : formatDateTime(Date.parse(certificate.validTo))}
        </dd>
        <dt>{t('onboarding.certFingerprint')}</dt>
        <dd className={styles.fingerprint}>{certificate.leafSha256.replace(/(..)(?=.)/g, '$1:')}</dd>
      </dl>
      {onTrust ? (
        <div className={ui.actions}>
          <button type="button" className={`${ui.btn} ${ui.outline}`} disabled={busy} onClick={onTrust}>
            {t('onboarding.trust')}
          </button>
        </div>
      ) : null}
    </section>
  );
}
