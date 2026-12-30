import { boardResponse, type InstanceResponse, instanceListResponse, queryKeys, type Role } from '@rxf/contracts';
import { linkClass } from '@rxf/ui';
import type { PageDefinition } from '@rxf/web-sdk';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { getJson } from '../api.ts';
import { localized, t } from '../i18n.ts';
import { useWatch } from '../live.ts';
import { webPluginQuery } from '../plugins.ts';
import ui from '../ui/ui.module.css';
import { AlertsWidget } from './alerts.tsx';
import { arrange } from './board.ts';
import { LoadError, PartBoundary } from './boundary.tsx';
import styles from './dashboard.module.css';
import { HealthNote, InstanceTools, Widget } from './instance-parts.tsx';
import { pageHref } from './page-link.tsx';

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

/** Links to the titled pages of an instance; nothing when its plugin has none. */
function PageNav({ instance, pages }: { instance: InstanceResponse; pages: readonly PageDefinition[] }) {
  const titled = pages.filter((page) => page.title);
  if (titled.length === 0) return null;
  return (
    <nav aria-label={t('page.nav', { name: instance.name })} className={styles.pageNav}>
      {titled.map((page) => (
        <Link key={page.path} to={pageHref(instance.id, page.path)} className={`${ui.btn} ${ui.ghost} ${ui.small}`}>
          {page.title ? localized(page.title) : null}
        </Link>
      ))}
    </nav>
  );
}

/** The widgets of one instance; plugin code loads only when the frame first scrolls into view (ADR 0003). */
function InstanceWidgets({ instance }: { instance: InstanceResponse }) {
  const { ref, visible, seen } = useInView<HTMLElement>();
  useWatch(instance.id, visible && instance.status === 'active');
  const plugin = useQuery({ ...webPluginQuery(instance.pluginId), enabled: seen });
  const widgets = plugin.data ? Object.entries(plugin.data.widgets) : [];
  return (
    <section ref={ref} className={styles.frame} aria-labelledby={`instance-${instance.id}`}>
      <header className={styles.frameHead}>
        <h2 id={`instance-${instance.id}`} className={ui.cardTitle}>
          <Link to={pageHref(instance.id)} className={linkClass}>
            {instance.name}
          </Link>
        </h2>
        <HealthNote instance={instance} />
        {plugin.data?.pages ? <PageNav instance={instance} pages={plugin.data.pages} /> : null}
        <InstanceTools instance={instance} />
      </header>
      {plugin.isError ? <LoadError message={t('dashboard.widgetError')} /> : null}
      {plugin.data === null ? <p className={ui.muted}>{t('dashboard.unknownPlugin')}</p> : null}
      {widgets.map(([widgetId, definition]) => (
        <div key={widgetId} className={styles.widget}>
          <h3 className={styles.widgetTitle}>{localized(definition.title)}</h3>
          <Widget instanceId={instance.id} definition={definition} />
        </div>
      ))}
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
                {instance ? <InstanceWidgets instance={instance} /> : <AlertsWidget role={role} />}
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
