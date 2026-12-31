// @vitest-environment jsdom
import type { PageProps, WebPlugin, WidgetProps } from '@rxf/web-sdk';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as z from 'zod/mini';
import { App } from './App.tsx';
import { pageHref } from './app/page-link.tsx';
import { matchPage } from './app/plugin-page.tsx';
import { createAppRouter } from './router.tsx';

const ID = '00000000-0000-4000-8000-000000000001';

function Guests({ instanceId, PageLink }: PageProps) {
  return (
    <ul>
      {['lxc/101', 'broken', 'ä b?#%$'].map((externalId) => (
        <li key={externalId}>
          <PageLink page="guests/$externalId" params={{ externalId }}>
            {`${externalId} on ${instanceId}`}
          </PageLink>
        </li>
      ))}
    </ul>
  );
}

function Guest({ params }: PageProps) {
  const [first] = useState(params.externalId);
  if (first === 'broken') throw new Error('page failed');
  return <h1>{`Guest ${params.externalId}`}</h1>;
}

const lookups: unknown[] = [];

function GuestsWidget({ instanceId, data, PageLink }: WidgetProps) {
  const ask = (queryId: string) =>
    data.query(instanceId, queryId, 7).then(
      (result) => lookups.push(result),
      (error: { code: string }) => lookups.push(error.code),
    );
  return (
    <>
      <PageLink page="guests/$externalId" params={{ externalId: 'compose/a/b' }}>
        a/b
      </PageLink>
      <button type="button" onClick={() => void ask('guest.log')}>
        log
      </button>
      <button type="button" onClick={() => void ask('guest.secret')}>
        secret
      </button>
    </>
  );
}

const plugin: WebPlugin = {
  id: 'demo',
  widgets: {
    guests: {
      title: { de: 'Gäste-Widget', en: 'Guests widget' },
      sizes: ['L'],
      component: async () => ({ default: GuestsWidget }),
    },
  },
  pages: [
    { path: 'guests', title: { de: 'Gäste', en: 'Guests' }, component: async () => ({ default: Guests }) },
    {
      path: 'guests/$externalId',
      params: z.object({ externalId: z.string().check(z.maxLength(20)) }),
      component: async () => ({ default: Guest }),
    },
    {
      path: 'gone',
      component: async () => {
        throw new Error('chunk is gone');
      },
    },
  ],
};

const gone = vi.hoisted(() => async () => {
  throw new TypeError('Failed to fetch dynamically imported module');
});

vi.mock('./plugins.generated.ts', () => ({
  webPluginRegistry: {
    demo: async () => ({ default: plugin }),
    single: async () => ({ default: { id: 'single', widgets: plugin.widgets } }),
    empty: async () => ({ default: { id: 'empty', widgets: {} } }),
    half: async () => ({
      default: {
        id: 'half',
        widgets: { gone: { title: { de: 'Fehlt', en: 'Gone' }, sizes: ['L'], component: gone }, ...plugin.widgets },
      },
    }),
    'gone-plugin': gone,
    'gone-form': async () => ({ default: { id: 'gone-form', widgets: {}, onboarding: { configForm: gone } } }),
  },
}));
vi.mock('./app/board-editor.tsx', gone);
vi.mock('./app/audit.tsx', gone);

const instance = (over: object = {}) => ({
  id: ID,
  pluginId: 'demo',
  category: 'virtualization',
  icon: 'server',
  name: 'Demo',
  status: 'active',
  health: 'ok',
  collectedAt: null,
  overdue: [],
  config: {},
  recordable: false,
  secrets: {},
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

/** The instances, or what the server answers in place of them. */
let instances: object[] | Response;
let role: string;
/** What the address of the dashboard answers. */
let site: () => Response | Promise<Response>;

beforeAll(() => {
  // jsdom has <dialog> without the modal API.
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
});

beforeEach(() => {
  instances = [instance()];
  role = 'viewer';
  site = () => new Response('', { status: 502 });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      readonly callback: IntersectionObserverCallback;
      constructor(callback: IntersectionObserverCallback) {
        this.callback = callback;
      }
      observe() {
        this.callback([{ isIntersecting: true } as IntersectionObserverEntry], this as never);
      }
      disconnect() {}
    },
  );
  vi.stubGlobal(
    'EventSource',
    class {
      addEventListener() {}
      removeEventListener() {}
      close() {}
    },
  );
  lookups.length = 0;
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    if (path === '/api/auth/session') {
      return Response.json({
        authenticated: true,
        user: { id: 1, username: 'eve', role, locale: null },
        mfa: 'done',
        csrfToken: 'x',
        elevatedUntil: null,
        instance: { name: 'rxf-sys Control', timeZone: null },
      });
    }
    if (path === '/' && init?.cache === 'no-store') return site();
    if (path === '/api/instances') return Array.isArray(instances) ? Response.json({ instances }) : instances;
    if (path === '/api/board') return Response.json({ layout: null });
    if (path === '/api/plugins/catalog') return Response.json({ plugins: catalog });
    if (path === '/api/alerts') return Response.json({ alerts: [] });
    if (path === '/api/entities?status=warn,crit') return Response.json({ entities: [] });
    if (path === `/api/instances/${ID}/queries/guest.log`) {
      const csrf = new Headers(init?.headers).get('x-csrf-token');
      return Response.json({ result: { method: init?.method, csrf, body: init?.body } });
    }
    if (path === `/api/instances/${ID}/queries/guest.secret`) {
      return Response.json({ error: { code: 'FORBIDDEN', message: 'x' } }, { status: 403 });
    }
    return Response.json({ error: { code: 'NOT_FOUND', message: 'x' } }, { status: 404 });
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function renderAt(path: string, client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  render(
    <QueryClientProvider client={client}>
      <App router={router} />
    </QueryClientProvider>,
  );
  return router;
}

const catalog = ['gone-plugin', 'gone-form'].map((id) => ({
  id,
  name: { de: id, en: id },
  description: { de: 'x', en: 'x' },
  category: 'virtualization',
  icon: 'x',
  version: '1.0.0',
  multiInstance: true,
}));

describe('matchPage and pageHref', () => {
  const pages = plugin.pages ?? [];

  it('round-trips ids with slashes, umlauts and reserved characters', () => {
    for (const externalId of ['101', 'lxc/101', 'compose/a b/c', 'ä?#%$&', '%2F', '..']) {
      const rest = pageHref(ID, 'guests/$externalId', { externalId }).split('/').slice(3).join('/');
      expect(matchPage(pages, rest)).toEqual({ page: pages[1], params: { externalId } });
    }
  });

  it('finds nothing for unknown, incomplete, malformed or refused paths', () => {
    for (const rest of ['', 'guest', 'guests/', 'guests/a/b', 'guests/%E0%A4%A', `guests/${'x'.repeat(21)}`]) {
      expect(matchPage(pages, rest), rest).toBeNull();
    }
  });

  it('leads to the page of the instance without a page', () => {
    expect(pageHref(ID, '')).toBe(`/p/${ID}`);
  });

  it('takes the first page that fits, and refuses to link without a parameter', () => {
    const component = async () => ({ default: Guest });
    const both = [
      { path: 'guests/new', component },
      { path: 'guests/$id', component },
    ];
    expect(matchPage(both, 'guests/new')?.page).toBe(both[0]);
    expect(() => pageHref(ID, 'guests/$id')).toThrow('$id');
    expect(() => pageHref(ID, 'guests/$id', { id: '' })).toThrow('$id');
  });
});

describe('plugin widgets', () => {
  it('link to a page of their instance', async () => {
    const router = renderAt('/');
    fireEvent.click(await screen.findByRole('link', { name: 'a/b' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Guest compose/a/b' })).toBeTruthy();
    expect(router.state.location.pathname).toBe(`/p/${ID}/guests/compose%2Fa%2Fb`);
  });

  it('ask the device through the core, with the CSRF token, and get a stable code when refused', async () => {
    renderAt('/');
    fireEvent.click(await screen.findByRole('button', { name: 'log' }));
    await waitFor(() => expect(lookups).toEqual([{ method: 'POST', csrf: 'x', body: '{"entityId":7}' }]));
    fireEvent.click(screen.getByRole('button', { name: 'secret' }));
    await waitFor(() => expect(lookups.at(-1)).toBe('FORBIDDEN'));
  });
});

describe('the page of an instance', () => {
  const tabs = () => within(screen.getByRole('navigation', { name: 'Seiten von Demo' })).getAllByRole('link');
  const current = () => tabs().find((tab) => tab.getAttribute('aria-current') === 'page')?.textContent;

  it('shows its widgets with everything they can do, one click from the overview, for every role', async () => {
    const router = renderAt('/');
    fireEvent.click(await screen.findByRole('link', { name: 'Demo' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Demo' })).toBeTruthy();
    expect(router.state.location.pathname).toBe(`/p/${ID}`);
    expect(await screen.findByRole('heading', { level: 2, name: 'Gäste-Widget' })).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'log' }));
    await waitFor(() => expect(lookups).toHaveLength(1));
    expect(screen.queryByRole('link', { name: 'Demo bearbeiten' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Aktionen' })).toBeNull();
  });

  it('has a tab for every page with a title, and the focus stays on the one just opened', async () => {
    renderAt(`/p/${ID}`);
    await screen.findByRole('heading', { level: 2, name: 'Gäste-Widget' });
    expect(tabs().map((tab) => tab.textContent)).toEqual(['Status', 'Gäste']);
    expect(current()).toBe('Status');
    const guests = tabs()[1] as HTMLElement;
    guests.focus();
    fireEvent.click(guests);
    expect(await screen.findByRole('link', { name: `lxc/101 on ${ID}` })).toBeTruthy();
    expect(current()).toBe('Gäste');
    expect(document.activeElement).toBe(guests);
    expect(screen.queryByText('Gäste-Widget')).toBeNull();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Demo');
  });

  it('does without tabs when there is nothing to choose', async () => {
    instances = [instance({ pluginId: 'single' })];
    renderAt(`/p/${ID}`);
    expect(await screen.findByRole('heading', { level: 2, name: 'Gäste-Widget' })).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Seiten von Demo' })).toBeNull();
  });

  it('gives admins the tools of the card, also when the certificate has changed', async () => {
    role = 'admin';
    instances = [instance({ health: 'certificate-changed' })];
    renderAt(`/p/${ID}`);
    expect(await screen.findByText('Zertifikat hat sich geändert, Abfragen gestoppt')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Zertifikat prüfen' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Aktionen' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Demo bearbeiten' }).getAttribute('href')).toBe(
      `/settings/integrations/${ID}`,
    );
  });

  it.each(['other', 'empty'])('says so when the plugin shows nothing (%s)', async (pluginId) => {
    instances = [instance({ pluginId })];
    renderAt(`/p/${ID}`);
    expect(await screen.findByText('Für dieses Plugin gibt es noch keine Widgets.')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: 'Demo' })).toBeTruthy();
  });

  it('leaves nothing of an instance open when another one takes its place', async () => {
    role = 'admin';
    const second = ID.replace(/1$/, '2');
    instances = [instance(), instance({ id: second, name: 'Labor' })];
    const router = renderAt(`/p/${ID}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Aktionen' }));
    expect(screen.getByRole('dialog').textContent).toContain('Demo');
    await act(() => router.navigate({ to: `/p/${second}` }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Labor' })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('stays while the list of instances cannot be refreshed', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderAt(`/p/${ID}`, client);
    await screen.findByRole('heading', { level: 2, name: 'Gäste-Widget' });
    instances = new Response('', { status: 502 });
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['instances'] });
      // The page hears about it one turn later.
      await new Promise((resolve) => setTimeout(resolve));
    });
    expect(client.getQueryState(['instances'])?.status).toBe('error');
    expect(screen.getByRole('heading', { level: 2, name: 'Gäste-Widget' })).toBeTruthy();
  });

  it('keeps the name and the tools when the code of the plugin does not arrive', async () => {
    role = 'admin';
    instances = [instance({ pluginId: 'gone-plugin' })];
    renderAt(`/p/${ID}/guests`);
    expect(await screen.findByText('Diese Seite konnte nicht geladen werden.')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: 'Demo' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Aktionen' })).toBeTruthy();
  });

  it('contains a widget whose code is missing', async () => {
    instances = [instance({ pluginId: 'half' })];
    renderAt(`/p/${ID}`);
    expect(await screen.findByText('Dieses Widget konnte nicht geladen werden.')).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'log' })).toBeTruthy();
  });
});

describe('plugin pages', () => {
  it('leads from the overview to a page and on to its details, for every role', async () => {
    const router = renderAt('/');
    const nav = await screen.findByRole('navigation', { name: 'Seiten von Demo' });
    fireEvent.click(nav.querySelector('a') as HTMLAnchorElement);
    expect(await screen.findByRole('heading', { level: 1, name: 'Demo' })).toBeTruthy();
    expect(router.state.location.pathname).toBe(`/p/${ID}/guests`);

    fireEvent.click(await screen.findByRole('link', { name: `lxc/101 on ${ID}` }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Guest lxc/101' })).toBeTruthy();
    // The page brings its own heading; the core adds none.
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    const path = screen.getByRole('navigation', { name: 'Pfad' });
    expect(within(path).getByRole('link', { name: 'Übersicht' }).getAttribute('href')).toBe('/');
    fireEvent.click(within(path).getByRole('link', { name: 'Demo' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Demo' })).toBeTruthy();
    expect(router.state.location.pathname).toBe(`/p/${ID}`);
  });

  it('opens a deep link whose id needs encoding', async () => {
    renderAt(pageHref(ID, 'guests/$externalId', { externalId: 'ä b?#%$' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Guest ä b?#%$' })).toBeTruthy();
  });

  it('contains a failing page, and recovers on the next one', async () => {
    const router = renderAt(`/p/${ID}/guests/broken`);
    expect(await screen.findByText('Diese Seite konnte nicht geladen werden.')).toBeTruthy();
    await router.navigate({ to: pageHref(ID, 'guests/$externalId', { externalId: '102' }) });
    expect(await screen.findByRole('heading', { level: 1, name: 'Guest 102' })).toBeTruthy();
    await router.navigate({ to: `/p/${ID}/gone` });
    expect(await screen.findByText('Diese Seite konnte nicht geladen werden.')).toBeTruthy();
  });

  it.each(['', '/guests', '/guests/101'])('says what is wrong with a paused instance (%s)', async (page) => {
    instances = [instance({ status: 'paused' })];
    renderAt(`/p/${ID}${page}`);
    expect(await screen.findByText('Pausiert')).toBeTruthy();
  });

  it.each([
    ['an unknown page', `/p/${ID}/nothing`, {}],
    ['an unknown instance', '/p/00000000-0000-4000-8000-000000000009', {}],
    ['a page of an unknown instance', '/p/00000000-0000-4000-8000-000000000009/guests', {}],
    ['a draft', `/p/${ID}/guests`, { status: 'draft' }],
    ['a channel, which has nothing to show', `/p/${ID}`, { category: 'channel' }],
    ['a plugin without a web part', `/p/${ID}/guests`, { pluginId: 'other' }],
  ])('says "not found" for %s', async (_what, path, over) => {
    instances = [instance(over)];
    role = 'admin';
    renderAt(path);
    expect(await screen.findByRole('heading', { level: 1, name: 'Seite nicht gefunden' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Zur Übersicht' }).getAttribute('href')).toBe('/');
  });
});

describe('a tab from before a deploy', () => {
  const serves = (entry: string) => () =>
    new Response(`<!doctype html><script type="module" crossorigin src="/assets/${entry}.js"></script>`);
  const NEWS = 'Neue Version, bitte neu laden.';
  let reload: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    const own = document.createElement('script');
    own.type = 'module';
    own.setAttribute('src', '/assets/index-old.js');
    document.head.append(own);
    site = serves('index-new');
    reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
  });

  afterEach(() => {
    document.head.replaceChildren();
    sessionStorage.clear();
  });

  it('loads the new version by itself when a page is missing its files, but only once', async () => {
    renderAt(`/p/${ID}/gone`);
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    cleanup();

    // Something on the way still served the old version: from here on it is up to the person.
    renderAt(`/p/${ID}/gone`);
    expect(await screen.findByText(NEWS)).toBeTruthy();
    expect(reload).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Neu laden' }));
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('does the same when all files of the plugin are missing', async () => {
    instances = [instance({ pluginId: 'gone-plugin' })];
    renderAt(`/p/${ID}/guests`);
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  });

  it('does the same for a page of the app itself', async () => {
    role = 'admin';
    renderAt('/audit');
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  });

  it('says so in a card instead of leaving it empty, and lets the person decide', async () => {
    instances = [instance({ pluginId: 'gone-plugin' })];
    renderAt('/');
    const card = await screen.findByRole('region', { name: 'Demo' });
    expect(await within(card).findByText(NEWS)).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
    fireEvent.click(within(card).getByRole('button', { name: 'Neu laden' }));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it.each(['gone-plugin', 'gone-form'])('says so in place of the form of a new integration (%s)', async (id) => {
    role = 'admin';
    renderAt('/onboarding');
    fireEvent.click(await screen.findByRole('button', { name: new RegExp(id) }));
    fireEvent.change(await screen.findByLabelText('Name der Integration'), { target: { value: 'Typed' } });
    expect(await screen.findByText(NEWS)).toBeTruthy();
    expect((screen.getByLabelText('Name der Integration') as HTMLInputElement).value).toBe('Typed');
    expect(reload).not.toHaveBeenCalled();
  });

  it('says so in place of the board editor', async () => {
    renderAt('/');
    fireEvent.click(await screen.findByRole('button', { name: 'Anordnen' }));
    expect(await screen.findByText(NEWS)).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: 'Übersicht' })).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
  });

  it.each([
    ['the same version', serves('index-old')],
    ['an error of the proxy', () => new Response('', { status: 502 })],
    ['a page of somebody else', () => new Response('<h1>Sign in to the Wi-Fi</h1>')],
    ['nothing', () => Promise.reject(new TypeError('Failed to fetch'))],
  ])('stays where it is when the address serves %s', async (_what, answer) => {
    site = answer;
    renderAt(`/p/${ID}/gone`);
    expect(await screen.findByText('Diese Seite konnte nicht geladen werden.')).toBeTruthy();
    expect(screen.queryByText(NEWS)).toBeNull();
    expect(reload).not.toHaveBeenCalled();
  });
});
