import { catalogResponse, type InstanceResponse, instanceResponse, queryKeys } from '@rxf/contracts';
import { linkClass } from '@rxf/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { getJson, okResponse, sendJson } from '../api.ts';
import { localized, t } from '../i18n.ts';
import { errorText } from '../ui/errors.ts';
import { Field, FormError } from '../ui/Field.tsx';
import { useElevated } from '../ui/reauth.tsx';
import ui from '../ui/ui.module.css';
import styles from './app.module.css';
import { healthNote } from './health.ts';
import { OnboardingPage } from './onboarding.tsx';
import { instancesQuery } from './queries.ts';
import { RecordingCard } from './recording.tsx';

function useCatalog() {
  return useQuery({
    queryKey: queryKeys.catalog,
    queryFn: () => getJson('/api/plugins/catalog', catalogResponse),
  });
}

/** Asks before an instance goes for good: the server drops its secrets, values and history with it. */
function RemoveDialog({
  instance,
  onClose,
  onRemoved,
}: {
  instance: InstanceResponse;
  onClose: () => void;
  onRemoved: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [typed, setTyped] = useState('');
  const elevated = useElevated();
  const queryClient = useQueryClient();
  const remove = useMutation({
    mutationFn: () => elevated(() => sendJson('DELETE', `/api/instances/${instance.id}`, okResponse)),
    onSuccess: async (removed) => {
      if (!removed) return;
      await queryClient.invalidateQueries({ queryKey: queryKeys.instances });
      onRemoved();
    },
  });
  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  // A draft has no history to lose, so one click less is fine there.
  const isDraft = instance.status === 'draft';
  const confirmed = isDraft || typed === instance.name;
  return (
    <dialog
      ref={dialog}
      className={ui.dialog}
      aria-labelledby="remove-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!remove.isPending) onClose();
      }}
    >
      <form
        className={ui.dialogBody}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (confirmed && !remove.isPending) remove.mutate();
        }}
      >
        <div className={ui.field}>
          <h2 id="remove-title" className={ui.cardTitle}>
            {t('integrations.removeTitle', { name: instance.name })}
          </h2>
          <p>{isDraft ? t('integrations.removeDraftIntro') : t('integrations.removeIntro')}</p>
        </div>
        {isDraft ? null : (
          <Field
            label={t('integrations.removeType', { name: instance.name })}
            value={typed}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setTyped(event.target.value)}
          />
        )}
        <FormError message={remove.isError ? errorText(remove.error) : null} />
        <div className={ui.actions}>
          <button type="button" className={`${ui.btn} ${ui.ghost}`} disabled={remove.isPending} onClick={onClose}>
            {t('integrations.cancel')}
          </button>
          <button type="submit" className={`${ui.btn} ${ui.primary}`} disabled={!confirmed || remove.isPending}>
            {t('integrations.removeConfirm')}
          </button>
        </div>
      </form>
    </dialog>
  );
}

function IntegrationRow({
  instance,
  pluginName,
  onRemove,
}: {
  instance: InstanceResponse;
  pluginName: string;
  onRemove: () => void;
}) {
  const queryClient = useQueryClient();
  const { id, name, status } = instance;
  const toggle = useMutation({
    mutationFn: (action: 'pause' | 'resume') => sendJson('POST', `/api/instances/${id}/${action}`, instanceResponse),
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.instances }),
  });
  // "Paused" is the state already; only a running instance has something to add.
  const note = status === 'active' ? healthNote(instance) : null;
  const small = `${ui.btn} ${ui.outline} ${ui.small}`;
  return (
    <li className={styles.row}>
      <div className={styles.rowMain}>
        <span className={styles.rowTitle}>{name}</span>
        <span className={styles.rowMeta}>
          {[pluginName, t(`integrations.status.${status}`), note].filter(Boolean).join(' · ')}
        </span>
      </div>
      <div className={ui.actions}>
        <Link
          to="/settings/integrations/$instanceId"
          params={{ instanceId: id }}
          className={small}
          aria-label={t(status === 'draft' ? 'integrations.continueNamed' : 'integrations.editNamed', { name })}
        >
          {t(status === 'draft' ? 'integrations.continue' : 'integrations.edit')}
        </Link>
        {status === 'draft' ? null : (
          <button
            type="button"
            className={small}
            disabled={toggle.isPending}
            aria-label={t(status === 'active' ? 'integrations.pauseNamed' : 'integrations.resumeNamed', { name })}
            onClick={() => toggle.mutate(status === 'active' ? 'pause' : 'resume')}
          >
            {t(status === 'active' ? 'integrations.pause' : 'integrations.resume')}
          </button>
        )}
        <button
          type="button"
          className={`${ui.btn} ${ui.ghost} ${ui.small}`}
          aria-label={t('integrations.removeNamed', { name })}
          onClick={onRemove}
        >
          {t('integrations.remove')}
        </button>
      </div>
      <FormError message={toggle.isError ? errorText(toggle.error) : null} />
    </li>
  );
}

/** Every instance, drafts included: edit, pause, resume and remove (admins only). */
export function IntegrationsPage() {
  const instances = useQuery(instancesQuery);
  const catalog = useCatalog();
  const [removing, setRemoving] = useState<InstanceResponse | null>(null);
  const [removed, setRemoved] = useState<string | null>(null);
  const status = useRef<HTMLParagraphElement>(null);
  // The button that opened the dialog is gone with its row, so the focus moves to the outcome.
  useEffect(() => {
    if (removed) status.current?.focus();
  }, [removed]);

  const error = instances.error ?? catalog.error;
  const pluginName = (id: string) => {
    const plugin = catalog.data?.plugins.find((candidate) => candidate.id === id);
    return plugin ? localized(plugin.name) : id;
  };
  return (
    <>
      <section className={ui.card} aria-labelledby="integrations-title">
        <div className={ui.field}>
          <h2 id="integrations-title" className={ui.cardTitle}>
            {t('integrations.title')}
          </h2>
          <p className={ui.muted}>{t('integrations.intro')}</p>
        </div>
        <FormError message={error ? errorText(error) : null} />
        <p ref={status} role="status" tabIndex={-1} hidden={!removed} className={`${ui.callout} ${ui.ok}`}>
          {removed ? t('integrations.removed', { name: removed }) : null}
        </p>
        {instances.isPending || catalog.isPending ? <p className={ui.muted}>{t('app.loading')}</p> : null}
        {instances.data && !catalog.isPending ? (
          instances.data.instances.length > 0 ? (
            <ul className={styles.list}>
              {instances.data.instances.map((instance) => (
                <IntegrationRow
                  key={instance.id}
                  instance={instance}
                  pluginName={pluginName(instance.pluginId)}
                  onRemove={() => {
                    setRemoved(null);
                    setRemoving(instance);
                  }}
                />
              ))}
            </ul>
          ) : (
            <p>{t('dashboard.empty')}</p>
          )
        ) : null}
        <div className={ui.actions}>
          <Link to="/onboarding" className={`${ui.btn} ${ui.primary}`}>
            {t('dashboard.add')}
          </Link>
        </div>
      </section>
      {removing ? (
        <RemoveDialog
          instance={removing}
          onClose={() => setRemoving(null)}
          onRemoved={() => {
            setRemoved(removing.name);
            setRemoving(null);
          }}
        />
      ) : null}
    </>
  );
}

/** Opens one instance in the assistant; the form starts from the config that was stored when the page opened. */
export function EditIntegrationPage() {
  const { instanceId } = useParams({ strict: false });
  const instances = useQuery(instancesQuery);
  const catalog = useCatalog();
  const error = instances.error ?? catalog.error;
  const instance = instances.data?.instances.find((candidate) => candidate.id === instanceId);
  const plugin = catalog.data?.plugins.find((candidate) => candidate.id === instance?.pluginId);
  if (instance && plugin) {
    return (
      <>
        <nav aria-label={t('page.path')} className={styles.path}>
          <Link to="/settings/integrations" className={linkClass}>
            {t('integrations.title')}
          </Link>
        </nav>
        <OnboardingPage key={instance.id} existing={{ instance, plugin }} />
        {instance.recordable && instance.status !== 'draft' ? <RecordingCard instance={instance} /> : null}
      </>
    );
  }
  return (
    <section className={ui.card}>
      {error ? (
        <FormError message={errorText(error)} />
      ) : instances.isFetching || catalog.isFetching ? (
        <p className={ui.muted}>{t('app.loading')}</p>
      ) : (
        <p>{instance ? t('dashboard.unknownPlugin') : t('integrations.gone')}</p>
      )}
      <div className={ui.actions}>
        <Link to="/settings/integrations" className={`${ui.btn} ${ui.outline}`}>
          {t('integrations.back')}
        </Link>
      </div>
    </section>
  );
}
