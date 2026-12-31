import type { InstanceResponse } from '@rxf/contracts';
import type { WidgetDefinition, WidgetProps } from '@rxf/web-sdk';
import { Link } from '@tanstack/react-router';
import { type ComponentType, type LazyExoticComponent, lazy, Suspense } from 'react';
import { currentLocale, t } from '../i18n.ts';
import { dataAccess } from '../plugins.ts';
import { useIsAdmin } from '../session.ts';
import ui from '../ui/ui.module.css';
import { ManageActions, useActionAccess } from './actions.tsx';
import { PartBoundary } from './boundary.tsx';
import { healthNote } from './health.ts';
import styles from './instance-parts.module.css';
import { InstanceId, PageLink } from './page-link.tsx';
import { ReviewCertificate } from './trust.tsx';

/** What the card of an instance on the overview and its own page have in common. */

/** What needs attention, next to the name; nothing while everything runs. */
export function HealthNote({ instance }: { instance: InstanceResponse }) {
  const note = healthNote(instance);
  if (!note) return null;
  return (
    <span className={styles.note} data-status={instance.status === 'paused' ? 'paused' : 'warn'}>
      {note}
    </span>
  );
}

/** What only admins do with an instance; the server checks it again. */
export function InstanceTools({ instance }: { instance: InstanceResponse }) {
  if (!useIsAdmin()) return null;
  return (
    <>
      {instance.health === 'certificate-changed' ? <ReviewCertificate instance={instance} /> : null}
      <ManageActions instanceId={instance.id} name={instance.name} />
      <Link
        to="/settings/integrations/$instanceId"
        params={{ instanceId: instance.id }}
        className={`${ui.btn} ${ui.ghost} ${ui.small}`}
        aria-label={t('integrations.editNamed', { name: instance.name })}
      >
        {t('integrations.edit')}
      </Link>
    </>
  );
}

const lazyWidgets = new WeakMap<WidgetDefinition, LazyExoticComponent<ComponentType<WidgetProps>>>();

function widgetComponent(definition: WidgetDefinition) {
  let component = lazyWidgets.get(definition);
  if (!component) {
    component = lazy(definition.component);
    lazyWidgets.set(definition, component);
  }
  return component;
}

/** The content of a widget; one that fails does not take the others with it. */
export function Widget({ instanceId, definition }: { instanceId: string; definition: WidgetDefinition }) {
  const actions = useActionAccess();
  const Content = widgetComponent(definition);
  return (
    <PartBoundary message={t('dashboard.widgetError')}>
      <Suspense fallback={<p className={ui.muted}>{t('app.loading')}</p>}>
        <InstanceId value={instanceId}>
          <Content
            instanceId={instanceId}
            size="L"
            data={dataAccess}
            actions={actions}
            locale={currentLocale()}
            PageLink={PageLink}
          />
        </InstanceId>
      </Suspense>
    </PartBoundary>
  );
}
