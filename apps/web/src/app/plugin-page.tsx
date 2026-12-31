import { type InstanceResponse, instanceListResponse, queryKeys } from '@rxf/contracts';
import { linkClass, Section, Tabs, tabClass } from '@rxf/ui';
import type { PageDefinition, PageParams, PageProps, WebPlugin } from '@rxf/web-sdk';
import { useQuery } from '@tanstack/react-query';
import { Link, useRouterState } from '@tanstack/react-router';
import { type ComponentType, type LazyExoticComponent, lazy, Suspense } from 'react';
import { getJson } from '../api.ts';
import { currentLocale, localized, t } from '../i18n.ts';
import { useWatch } from '../live.ts';
import { dataAccess, webPluginQuery } from '../plugins.ts';
import ui from '../ui/ui.module.css';
import { useActionAccess } from './actions.tsx';
import { LoadError, PartBoundary } from './boundary.tsx';
import { HealthNote, InstanceTools, Widget } from './instance-parts.tsx';
import { InstanceId, PageLink, pageHref } from './page-link.tsx';
import styles from './plugin-page.module.css';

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

/** The widgets and every titled page of an instance as tabs; nothing when there are only the widgets. */
function PageTabs({ instance, pages }: { instance: InstanceResponse; pages: readonly PageDefinition[] }) {
  const titled = pages.flatMap(({ path, title }) => (title ? [{ path, title: localized(title) }] : []));
  if (titled.length === 0) return null;
  return (
    <Tabs label={t('page.nav', { name: instance.name })}>
      {[{ path: '', title: t('page.status') }, ...titled].map(({ path, title }) => (
        <Link key={path} to={pageHref(instance.id, path)} className={tabClass} activeOptions={{ exact: true }}>
          {title}
        </Link>
      ))}
    </Tabs>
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

/** Everything the card on the overview shows, with more room. */
function Widgets({ instance, plugin }: { instance: InstanceResponse; plugin: WebPlugin | null }) {
  const widgets = Object.entries(plugin?.widgets ?? {});
  if (widgets.length === 0) return <p className={ui.muted}>{t('dashboard.unknownPlugin')}</p>;
  return widgets.map(([id, definition]) => (
    <Section key={id} title={localized(definition.title)}>
      <Widget instanceId={instance.id} definition={definition} />
    </Section>
  ));
}

function Page({ instance, match }: { instance: InstanceResponse; match: NonNullable<ReturnType<typeof matchPage>> }) {
  const actions = useActionAccess();
  const Content = pageComponent(match.page);
  return (
    <InstanceId value={instance.id}>
      <Suspense fallback={<p className={ui.muted}>{t('app.loading')}</p>}>
        <Content
          instanceId={instance.id}
          params={match.params}
          data={dataAccess}
          actions={actions}
          locale={currentLocale()}
          PageLink={PageLink}
        />
      </Suspense>
    </InstanceId>
  );
}

/**
 * The page of an instance: its name, what admins do with it, and as tabs its widgets and the titled pages of the
 * plugin. A page without a title is about one object and brings its own heading; the path leads back from there.
 */
function InstancePages({ instance, rest }: { instance: InstanceResponse; rest: string }) {
  useWatch(instance.id, instance.status === 'active');
  const plugin = useQuery(webPluginQuery(instance.pluginId));
  if (plugin.isPending) return <p className={ui.muted}>{t('app.loading')}</p>;
  const pages = plugin.data?.pages ?? [];
  const match = matchPage(pages, rest);
  if (plugin.isSuccess && !match && rest !== '') return <Missing />;
  const isTab = !match || match.page.title !== undefined;
  return (
    <>
      <nav aria-label={t('page.path')} className={styles.path}>
        <Link to="/" className={linkClass}>
          {t('dashboard.title')}
        </Link>
        {isTab ? null : (
          <>
            <Link to={pageHref(instance.id)} className={linkClass}>
              {instance.name}
            </Link>
            <HealthNote instance={instance} />
          </>
        )}
      </nav>
      {isTab ? (
        <header className={styles.head}>
          <div className={styles.line}>
            <h1 className={styles.name}>{instance.name}</h1>
            <HealthNote instance={instance} />
            <span className={styles.tools}>
              <InstanceTools instance={instance} />
            </span>
          </div>
          <PageTabs instance={instance} pages={pages} />
        </header>
      ) : null}
      {plugin.isError ? (
        <LoadError message={t('page.error')} page />
      ) : match ? (
        // Keyed by the address: a page that failed for one entity gets a new chance for the next.
        <PartBoundary key={rest} message={t('page.error')} page>
          <Page instance={instance} match={match} />
        </PartBoundary>
      ) : (
        <Widgets instance={instance} plugin={plugin.data} />
      )}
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
  if (instances.isLoadingError) return <p className={ui.muted}>{t('page.error')}</p>;
  // Channels have nothing to show; they are listed with the alerts.
  const instance = instances.data.instances.find(
    ({ id, status, category }) => id === instanceId && status !== 'draft' && category !== 'channel',
  );
  // Keyed, so that nothing of one instance, such as an open dialog, stays when another takes its place.
  return instance ? <InstancePages key={instance.id} instance={instance} rest={rest} /> : <Missing />;
}
