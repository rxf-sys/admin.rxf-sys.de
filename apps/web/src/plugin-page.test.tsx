// @vitest-environment jsdom
import type { PageProps, WebPlugin, WidgetProps } from '@rxf/web-sdk';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

vi.mock('./plugins.generated.ts', () => ({ webPluginRegistry: { demo: async () => ({ default: plugin }) } }));

const instance = (over: object = {}) => ({
  id: ID,
  pluginId: 'demo',
  category: 'virtualization',
  name: 'Demo',
  status: 'active',
  health: 'ok',
  config: {},
  recordable: false,
  secrets: {},
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

let instances: object[];
let role: string;

beforeEach(() => {
  instances = [instance()];
  role = 'viewer';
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
    if (path === '/api/instances') return Response.json({ instances });
    if (path === '/api/alerts') return Response.json({ alerts: [] });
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

function renderAt(path: string) {
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <App router={router} />
    </QueryClientProvider>,
  );
  return router;
}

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

describe('plugin pages', () => {
  it('leads from the overview to a page and on to its details, for every role', async () => {
    const router = renderAt('/');
    const nav = await screen.findByRole('navigation', { name: 'Seiten von Demo' });
    fireEvent.click(nav.querySelector('a') as HTMLAnchorElement);
    expect(await screen.findByRole('heading', { level: 1, name: 'Gäste' })).toBeTruthy();
    expect(router.state.location.pathname).toBe(`/p/${ID}/guests`);

    fireEvent.click(await screen.findByRole('link', { name: `lxc/101 on ${ID}` }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Guest lxc/101' })).toBeTruthy();
    // The page brings its own heading; the core adds none.
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    fireEvent.click(screen.getByRole('link', { name: 'Zur Übersicht' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Übersicht' })).toBeTruthy();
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

  it('says what is wrong with a paused instance', async () => {
    instances = [instance({ status: 'paused' })];
    renderAt(`/p/${ID}/guests`);
    expect(await screen.findByText('Pausiert')).toBeTruthy();
  });

  it.each([
    ['an unknown page', `/p/${ID}/nothing`, {}],
    ['no page at all', `/p/${ID}`, {}],
    ['an unknown instance', '/p/00000000-0000-4000-8000-000000000009/guests', {}],
    ['a draft', `/p/${ID}/guests`, { status: 'draft' }],
    ['a plugin without a web part', `/p/${ID}/guests`, { pluginId: 'other' }],
  ])('says "not found" for %s', async (_what, path, over) => {
    instances = [instance(over)];
    role = 'admin';
    renderAt(path);
    expect(await screen.findByRole('heading', { level: 1, name: 'Seite nicht gefunden' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Zur Übersicht' }).getAttribute('href')).toBe('/');
  });
});
