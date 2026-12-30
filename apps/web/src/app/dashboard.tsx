import { boardResponse, type InstanceResponse, instanceListResponse, queryKeys, type Role } from '@rxf/contracts';
import type { WidgetDefinition, WidgetProps } from '@rxf/web-sdk';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { type ComponentType, type LazyExoticComponent, lazy, Suspense, useEffect, useRef, useState } from 'react';
import { getJson } from '../api.ts';
import { currentLocale, localized, t } from '../i18n.ts';
import { useWatch } from '../live.ts';
import { dataAccess, webPluginQuery } from '../plugins.ts';
import ui from '../ui/ui.module.css';
import { ManageActions, useActionAccess } from './actions.tsx';
import { AlertsWidget } from './alerts.tsx';
import { arrange } from './board.ts';
import { LoadError, PartBoundary } from './boundary.tsx';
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
  const plugin = useQuery({ ...webPluginQuery(instance.pluginId), enabled: seen });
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
      {plugin.isError ? <LoadError message={t('dashboard.widgetError')} /> : null}
      {plugin.data === null ? <p className={ui.muted}>{t('dashboard.unknownPlugin')}</p> : null}
      {widgets.map(([widgetId, definition]) => {
        const Widget = widgetComponent(`${instance.pluginId}:${widgetId}`, definition);
        return (
          <div key={widgetId} className={styles.widget}>
            <h3 className={styles.widgetTitle}>{localized(definition.title)}</h3>
            <PartBoundary message={t('dashboard.widgetError')}>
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
            </PartBoundary>
          </div>
        );
      })}
    </section>
  );
}

const BoardEditor = lazy(() => import('./board-editor.tsx'));

/** The widgets of every active or paused instance, in the order each person chose (ADR 0004). */
export function DashboardPage({ role }: { role: Role }) {
  const isAdmin = role === 'admin';
  const [arranging, setArranging] = useState(false);
  const arrangeButton = useRef<HTMLButtonElement>(null);
  const wasArranging = useRef(false);
  // The editor takes its buttons with it; the focus goes back to where it was opened.
  useEffect(() => {
    if (wasArranging.current && !arranging) arrangeButton.current?.focus();
    wasArranging.current = arranging;
  }, [arranging]);
  const instances = useQuery({
    queryKey: queryKeys.instances,
    queryFn: () => getJson('/api/instances', instanceListResponse),
  });
  const board = useQuery({ queryKey: queryKeys.board, queryFn: () => getJson('/api/board', boardResponse) });
  // Channels have nothing to show here; they are listed with the alerts.
  const shown =
    instances.data?.instances.filter(({ status, category }) => status !== 'draft' && category !== 'channel') ?? [];
  const byId = new Map(shown.map((instance) => [instance.id, instance]));
  // Without the arrangement the default order is better than no overview; until it is known, cards would jump.
  const ready = instances.data !== undefined && !board.isPending;
  const layout = board.data?.layout ?? null;
  const cards = ready && shown.length > 0 ? arrange(layout, [...byId.keys()]) : [];
  const visible = cards.filter((card) => !card.hidden);
  return (
    <>
      <div className={styles.head}>
        <h1>{t('dashboard.title')}</h1>
        {cards.length > 0 && !arranging ? (
          <div className={styles.pageNav}>
            {board.data ? (
              <button
                ref={arrangeButton}
                type="button"
                className={`${ui.btn} ${ui.outline} ${ui.small}`}
                onClick={() => setArranging(true)}
              >
                {t('dashboard.arrange')}
              </button>
            ) : null}
            {isAdmin ? (
              <Link to="/onboarding" className={`${ui.btn} ${ui.outline} ${ui.small}`}>
                {t('dashboard.add')}
              </Link>
            ) : null}
          </div>
        ) : null}
      </div>
      {instances.isPending || (shown.length > 0 && board.isPending) ? (
        <p className={ui.muted}>{t('app.loading')}</p>
      ) : null}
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
      {arranging && cards.length > 0 ? (
        <PartBoundary message={t('page.error')}>
          <Suspense fallback={<p className={ui.muted}>{t('app.loading')}</p>}>
            <BoardEditor
              cards={cards}
              nameOf={(id) => byId.get(id)?.name ?? t('alerts.title')}
              arranged={layout !== null}
              onClose={() => setArranging(false)}
            />
          </Suspense>
        </PartBoundary>
      ) : (
        <div className={styles.board}>
          {visible.map((card) => {
            const instance = byId.get(card.id);
            return (
              <div key={card.id} className={styles.card} data-width={card.width}>
                {instance ? <InstanceWidgets instance={instance} isAdmin={isAdmin} /> : <AlertsWidget role={role} />}
              </div>
            );
          })}
        </div>
      )}
      {cards.length > 1 && visible.length === 1 && !arranging ? (
        <p className={ui.muted}>{t('dashboard.allHidden')}</p>
      ) : null}
    </>
  );
}
