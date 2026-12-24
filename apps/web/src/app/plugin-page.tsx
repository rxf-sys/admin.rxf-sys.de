import { type InstanceResponse, instanceListResponse, queryKeys } from '@rxf/contracts';
import type { PageDefinition, PageLinkProps, PageParams, PageProps } from '@rxf/web-sdk';
import { useQuery } from '@tanstack/react-query';
import { Link, useRouterState } from '@tanstack/react-router';
import { type ComponentType, createContext, type LazyExoticComponent, lazy, Suspense, useContext } from 'react';
import { getJson } from '../api.ts';
import { t } from '../i18n.ts';
import { useWatch } from '../live.ts';
import { dataAccess, loadWebPlugin } from '../plugins.ts';
import ui from '../ui/ui.module.css';
import { useActionAccess } from './actions.tsx';
import { PluginBoundary } from './boundary.tsx';
import styles from './dashboard.module.css';
import { healthNote } from './health.ts';

/** The page behind the rest of the path, with its decoded parameters; null when none fits. */
export function matchPage(
  pages: readonly PageDefinition[],
  rest: string,
): { page: PageDefinition; params: PageParams } | null {
  let segments: string[];
  try {
    segments = rest.split('/').map(decodeURIComponent);
  } catch {
    return null;
  }
  for (const page of pages) {
    const pattern = page.path.split('/');
    if (pattern.length !== segments.length) continue;
    const params: [string, string][] = [];
    const fits = pattern.every((part, i) => {
      const segment = segments[i] as string;
      if (!part.startsWith('$')) return part === segment;
      params.push([part.slice(1), segment]);
      return segment !== '';
    });
    if (!fits) continue;
    const values = Object.fromEntries(params);
    if (!page.params || page.params.safeParse(values).success) return { page, params: values };
  }
  return null;
}

/** Address of a page; every parameter becomes exactly one segment. */
export function pageHref(instanceId: string, page: string, params: PageParams = {}): string {
  const rest = page.split('/').map((part) => {
    if (!part.startsWith('$')) return part;
    const value = params[part.slice(1)];
    if (!value) throw new Error(`page ${page} needs the parameter ${part}`);
    return encodeURIComponent(value);
  });
  return `/p/${instanceId}/${rest.join('/')}`;
}

/** Links to the titled pages of an instance; nothing when its plugin has none. */
export function PageNav({ instance, pages }: { instance: InstanceResponse; pages: readonly PageDefinition[] }) {
  const titled = pages.filter((page) => page.title);
  if (titled.length === 0) return null;
  return (
    <nav aria-label={t('page.nav', { name: instance.name })} className={styles.pageNav}>
      {titled.map((page) => (
        <Link
          key={page.path}
          to={pageHref(instance.id, page.path)}
          className={`${ui.btn} ${ui.ghost} ${ui.small}`}
          activeProps={{ className: `${ui.btn} ${ui.outline} ${ui.small}` }}
        >
          {page.title?.de}
        </Link>
      ))}
    </nav>
  );
}

const lazyPages = new WeakMap<PageDefinition, LazyExoticComponent<ComponentType<PageProps>>>();

function pageComponent(page: PageDefinition) {
  let component = lazyPages.get(page);
  if (!component) {
    component = lazy(page.component);
    lazyPages.set(page, component);
  }
  return component;
}

function Missing() {
  return (
    <>
      <h1>{t('page.missingTitle')}</h1>
      <section className={ui.card}>
        <p>{t('page.missing')}</p>
        <div>
          <Link to="/" className={`${ui.btn} ${ui.primary}`}>
            {t('page.back')}
          </Link>
        </div>
      </section>
    </>
  );
}

const InstanceId = createContext('');

function PageLink({ page, params, className = ui.linkish, children }: PageLinkProps) {
  const instanceId = useContext(InstanceId);
  return (
    <Link to={pageHref(instanceId, page, params)} className={className}>
      {children}
    </Link>
  );
}

function InstancePages({ instance, rest }: { instance: InstanceResponse; rest: string }) {
  const actions = useActionAccess();
  useWatch(instance.id, instance.status === 'active');
  const plugin = useQuery({
    queryKey: ['web-plugin', instance.pluginId],
    queryFn: () => loadWebPlugin(instance.pluginId),
    staleTime: Number.POSITIVE_INFINITY,
  });
  if (plugin.isPending) return <p className={ui.muted}>{t('app.loading')}</p>;
  if (plugin.isError) return <p className={ui.muted}>{t('page.error')}</p>;
  const pages = plugin.data?.pages ?? [];
  const match = matchPage(pages, rest);
  if (!match) return <Missing />;
  const Page = pageComponent(match.page);
  const note = healthNote(instance);
  return (
    <>
      <div className={styles.frameHead}>
        <Link to="/" className={`${ui.btn} ${ui.ghost} ${ui.small}`}>
          {t('page.back')}
        </Link>
        <strong className={ui.cardTitle}>{instance.name}</strong>
        {note ? (
          <span className={styles.note} data-status={instance.status === 'paused' ? 'paused' : 'warn'}>
            {note}
          </span>
        ) : null}
        <PageNav instance={instance} pages={pages} />
      </div>
      {match.page.title ? <h1>{match.page.title.de}</h1> : null}
      {/* Keyed by the address: a page that failed for one entity gets a new chance for the next. */}
      <PluginBoundary key={rest} message={t('page.error')}>
        <InstanceId value={instance.id}>
          <Suspense fallback={<p className={ui.muted}>{t('app.loading')}</p>}>
            <Page
              instanceId={instance.id}
              params={match.params}
              data={dataAccess}
              actions={actions}
              locale="de"
              PageLink={PageLink}
            />
          </Suspense>
        </InstanceId>
      </PluginBoundary>
    </>
  );
}

/** Hosts the pages of plugins under `/p/$instanceId/$` (ADR 0003); the route tree knows no plugin code. */
export function PluginPage({ instanceId }: { instanceId: string }) {
  // From the path, not from the splat parameter: that one is decoded, and an encoded slash would split an id.
  const rest = useRouterState({ select: (state) => state.location.pathname.split('/').slice(3).join('/') });
  const instances = useQuery({
    queryKey: queryKeys.instances,
    queryFn: () => getJson('/api/instances', instanceListResponse),
  });
  if (instances.isPending) return <p className={ui.muted}>{t('app.loading')}</p>;
  if (instances.isError) return <p className={ui.muted}>{t('page.error')}</p>;
  const instance = instances.data.instances.find(({ id, status }) => id === instanceId && status !== 'draft');
  return instance ? <InstancePages instance={instance} rest={rest} /> : <Missing />;
}
