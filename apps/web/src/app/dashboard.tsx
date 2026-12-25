import { type InstanceResponse, instanceListResponse, queryKeys, type Role } from '@rxf/contracts';
import type { WidgetDefinition, WidgetProps } from '@rxf/web-sdk';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { type ComponentType, type LazyExoticComponent, lazy, Suspense, useEffect, useRef, useState } from 'react';
import { getJson } from '../api.ts';
import { currentLocale, localized, t } from '../i18n.ts';
import { useWatch } from '../live.ts';
import { dataAccess, loadWebPlugin } from '../plugins.ts';
import ui from '../ui/ui.module.css';
import { ManageActions, useActionAccess } from './actions.tsx';
import { AlertsWidget } from './alerts.tsx';
import { PluginBoundary } from './boundary.tsx';
import styles from './dashboard.module.css';
import { healthNote } from './health.ts';
import { InstanceId, PageLink } from './page-link.tsx';
import { PageNav } from './plugin-page.tsx';
import { ReviewCertificate } from './trust.tsx';

/** True while the element is on screen; `seen` stays true once it was, so code is loaded only once. */
function useInView<T extends Element>() {
  const ref = useRef<T>(null);
  const [state, setState] = useState({ visible: false, seen: false });
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new IntersectionObserver(([entry]) => {
      const visible = entry?.isIntersecting ?? false;
      setState((s) => ({ visible, seen: s.seen || visible }));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { ref, ...state };
}

const lazyWidgets = new Map<string, LazyExoticComponent<ComponentType<WidgetProps>>>();

function widgetComponent(key: string, definition: WidgetDefinition) {
  let component = lazyWidgets.get(key);
  if (!component) {
    component = lazy(definition.component);
    lazyWidgets.set(key, component);
  }
  return component;
}

/** The widgets of one instance; plugin code loads only when the frame first scrolls into view (ADR 0003). */
function InstanceWidgets({ instance, isAdmin }: { instance: InstanceResponse; isAdmin: boolean }) {
  const { ref, visible, seen } = useInView<HTMLElement>();
  const actions = useActionAccess();
  useWatch(instance.id, visible && instance.status === 'active');
  const plugin = useQuery({
    queryKey: ['web-plugin', instance.pluginId],
    queryFn: () => loadWebPlugin(instance.pluginId),
    enabled: seen,
    staleTime: Number.POSITIVE_INFINITY,
  });
  const note = healthNote(instance);
  const widgets = plugin.data ? Object.entries(plugin.data.widgets) : [];
  return (
    <section ref={ref} className={styles.frame} aria-labelledby={`instance-${instance.id}`}>
      <header className={styles.frameHead}>
        <h2 id={`instance-${instance.id}`} className={ui.cardTitle}>
          {instance.name}
        </h2>
        {note ? (
          <span className={styles.note} data-status={instance.status === 'paused' ? 'paused' : 'warn'}>
            {note}
          </span>
        ) : null}
        {plugin.data?.pages ? <PageNav instance={instance} pages={plugin.data.pages} /> : null}
        {isAdmin && instance.health === 'certificate-changed' ? <ReviewCertificate instance={instance} /> : null}
        {isAdmin ? <ManageActions instanceId={instance.id} name={instance.name} /> : null}
        {isAdmin ? (
          <Link
            to="/settings/integrations/$instanceId"
            params={{ instanceId: instance.id }}
            className={`${ui.btn} ${ui.ghost} ${ui.small}`}
            aria-label={t('integrations.editNamed', { name: instance.name })}
          >
            {t('integrations.edit')}
          </Link>
        ) : null}
      </header>
      {plugin.data === null ? <p className={ui.muted}>{t('dashboard.unknownPlugin')}</p> : null}
      {widgets.map(([widgetId, definition]) => {
        const Widget = widgetComponent(`${instance.pluginId}:${widgetId}`, definition);
        return (
          <div key={widgetId} className={styles.widget}>
            <h3 className={styles.widgetTitle}>{localized(definition.title)}</h3>
            <PluginBoundary message={t('dashboard.widgetError')}>
              <Suspense fallback={<p className={ui.muted}>{t('app.loading')}</p>}>
                <InstanceId value={instance.id}>
                  <Widget
                    instanceId={instance.id}
                    size="L"
                    data={dataAccess}
                    actions={actions}
                    locale={currentLocale()}
                    PageLink={PageLink}
                  />
                </InstanceId>
              </Suspense>
            </PluginBoundary>
          </div>
        );
      })}
    </section>
  );
}

/** Fixed board template (owner decision 18.11.2026): the widgets of every active or paused instance. */
export function DashboardPage({ role }: { role: Role }) {
  const isAdmin = role === 'admin';
  const instances = useQuery({
    queryKey: queryKeys.instances,
    queryFn: () => getJson('/api/instances', instanceListResponse),
  });
  // Channels have nothing to show here; they are listed with the alerts.
  const shown =
    instances.data?.instances.filter(({ status, category }) => status !== 'draft' && category !== 'channel') ?? [];
  return (
    <>
      <div className={styles.head}>
        <h1>{t('dashboard.title')}</h1>
        {isAdmin && shown.length > 0 ? (
          <Link to="/onboarding" className={`${ui.btn} ${ui.outline} ${ui.small}`}>
            {t('dashboard.add')}
          </Link>
        ) : null}
      </div>
      {instances.isPending ? <p className={ui.muted}>{t('app.loading')}</p> : null}
      {instances.data && shown.length === 0 ? (
        <section className={ui.card}>
          <p>{t('dashboard.empty')}</p>
          <p className={ui.muted}>{isAdmin ? t('dashboard.emptyAdmin') : t('dashboard.emptyViewer')}</p>
          {isAdmin ? (
            <div>
              <Link to="/onboarding" className={`${ui.btn} ${ui.primary}`}>
                {t('dashboard.add')}
              </Link>
            </div>
          ) : null}
        </section>
      ) : null}
      <div className={styles.board}>
        {shown.length > 0 ? <AlertsWidget role={role} /> : null}
        {shown.map((instance) => (
          <InstanceWidgets key={instance.id} instance={instance} isAdmin={isAdmin} />
        ))}
      </div>
    </>
  );
}
