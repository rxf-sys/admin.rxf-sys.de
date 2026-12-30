import { type InstanceResponse, instanceResponse, queryKeys, testResultResponse } from '@rxf/contracts';
import type { TlsCertificate } from '@rxf/web-sdk';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { sendJson } from '../api.ts';
import { t } from '../i18n.ts';
import { errorText } from '../ui/errors.ts';
import { FormError } from '../ui/Field.tsx';
import { useElevated } from '../ui/reauth.tsx';
import ui from '../ui/ui.module.css';
import { Certificate } from './certificate.tsx';

/**
 * Admins re-trust a device whose pinned certificate changed (ADR 0008, T10): the connection test shows the
 * new certificate, and trusting it needs a re-authentication. The server compares it once more and restarts
 * the stopped collectors.
 */
export function ReviewCertificate({ instance }: { instance: InstanceResponse }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const queryClient = useQueryClient();
  const elevated = useElevated();
  const test = useMutation({
    mutationFn: () => sendJson('POST', `/api/instances/${instance.id}/test`, testResultResponse),
  });
  const trust = useMutation({
    mutationFn: (certificate: TlsCertificate) =>
      elevated(() =>
        sendJson('POST', `/api/instances/${instance.id}/trust`, instanceResponse, {
          origin: certificate.origin,
          leafSha256: certificate.leafSha256,
        }),
      ),
    onSuccess: async (stored) => {
      if (!stored) return;
      await queryClient.invalidateQueries({ queryKey: queryKeys.instances });
      setOpen(false);
    },
  });

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) element.showModal();
    if (!open && element.open) element.close();
  }, [open]);

  const pinnable = test.data?.tls?.filter((certificate) => certificate.pinnable) ?? [];

  return (
    <>
      <button
        type="button"
        className={`${ui.btn} ${ui.outline} ${ui.small}`}
        onClick={() => {
          setOpen(true);
          test.mutate();
        }}
      >
        {t('trust.open')}
      </button>
      <dialog
        ref={dialog}
        className={ui.dialog}
        aria-labelledby={`trust-${instance.id}`}
        onCancel={(event) => {
          event.preventDefault();
          setOpen(false);
        }}
      >
        {open ? (
          <div className={ui.dialogBody}>
            <div className={ui.field}>
              <h2 id={`trust-${instance.id}`} className={ui.cardTitle}>
                {t('trust.title', { name: instance.name })}
              </h2>
              <p>{t('trust.intro')}</p>
            </div>
            {test.isPending ? <p className={ui.muted}>{t('trust.checking')}</p> : null}
            <FormError message={test.isError ? errorText(test.error) : trust.isError ? errorText(trust.error) : null} />
            {test.isSuccess && pinnable.length === 0 ? <p>{t('trust.none')}</p> : null}
            {pinnable.map((certificate) => (
              <Certificate
                key={certificate.leafSha256}
                certificate={certificate}
                busy={trust.isPending}
                onTrust={() => trust.mutate(certificate)}
              />
            ))}
            <div className={ui.actions}>
              <button type="button" className={`${ui.btn} ${ui.ghost}`} onClick={() => setOpen(false)}>
                {t('trust.close')}
              </button>
            </div>
          </div>
        ) : null}
      </dialog>
    </>
  );
}
