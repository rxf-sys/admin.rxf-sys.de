import type { WebPlugin } from '@rxf/web-sdk';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory } from '@tanstack/react-router';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App.tsx';
import { FakeEventSource } from './fake-event-source.ts';
import { createAppRouter } from './router.tsx';
import { setServerTime } from './server-clock.ts';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const NOW = Date.UTC(2026, 11, 31, 12);
const idOf = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const plugin: WebPlugin = {
  id: 'demo',
  collectors: { tasks: { de: 'Aufgaben', en: 'Tasks' }, nodes: { de: 'Knoten', en: 'Nodes' } },
  widgets: {
    hello: { title: { de: 'Hallo', en: 'Hello' }, sizes: ['L'], component: async () => ({ default: () => null }) },
  },
  pages: [{ path: 'nodes/$name', component: async () => ({ default: ({ params }) => <h1>{params.name}</h1> }) }],
};
vi.mock('./plugins.generated.ts', () => ({ webPluginRegistry: { demo: async () => ({ default: plugin }) } }));

const instance = (n: number, name: string, over: object = {}) => ({
  id: idOf(n),
  pluginId: 'demo',
  category: 'monitoring',
  icon: 'server',
  name,
  status: 'active',
  health: 'ok',
  collectedAt: NOW - 8 * SECOND,
  overdue: [],
  config: {},
  recordable: false,
  secrets: {},
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

let instances: object[];
let asked: string[];

beforeEach(() => {
  // What waits for the page needs real time, so only the clock and what follows it are faked.
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NOW });
  setServerTime(NOW);
  instances = [];
  asked = [];
  FakeEventSource.opened = [];
  vi.stubGlobal('EventSource', FakeEventSource);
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
  vi.stubGlobal('fetch', async (path: string) => {
    asked.push(path);
    if (path === '/api/instances') return Response.json({ instances });
    if (path === '/api/alerts') return Response.json({ alerts: [] });
    if (path === '/api/entities?status=warn,crit') return Response.json({ entities: [] });
    if (path === '/api/board') return Response.json({ layout: null });
    if (path === '/api/alerts/events') return Response.json({ events: [] });
    if (path !== '/api/auth/session') return Response.json({ ok: true });
    return Response.json({
      authenticated: true,
      user: { id: 1, username: 'eve', role: 'viewer', locale: null },
      mfa: 'done',
      csrfToken: 'x',
      elevatedUntil: null,
      instance: { name: 'Heimserver', timeZone: 'Europe/Berlin' },
    });
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function open(path: string) {
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <App router={router} />
    </QueryClientProvider>,
  );
  return (to: string) => act(() => router.navigate({ to }));
}

const say = (type: string, data: object) =>
  act(async () => (FakeEventSource.opened.at(-1) as FakeEventSource).emit(type, data));
const greet = (now = Date.now()) => say('hello', { connectionId: 'c'.repeat(22), now });
const pass = (ms: number) => act(async () => vi.advanceTimersByTime(ms));
const card = async (name: string) => within(await screen.findByRole('region', { name }));

describe('how old the data is', () => {
  it('stands on every card, keeps counting, and starts again with each query that succeeds', async () => {
    instances = [instance(1, 'Proxmox'), instance(2, 'Uptime', { collectedAt: NOW - 47 * MINUTE })];
    open('/');
    const proxmox = await card('Proxmox');
    const uptime = await card('Uptime');
    const age = proxmox.getByText('vor 5 s');
    expect(age.closest('p')?.textContent).toBe('Stand: vor 5 s');
    expect(age.getAttribute('title')).toBe('31.12.2026, 12:59');
    expect(age.getAttribute('datetime')).toBe('2026-12-31T11:59:52.000Z');
    expect(uptime.getByText('vor 47 min')).toBeTruthy();

    await pass(20 * SECOND);
    expect(proxmox.getByText('vor 25 s')).toBeTruthy();
    await say('collected', { instanceId: idOf(1), at: Date.now() });
    expect(await proxmox.findByText('gerade eben')).toBeTruthy();
    expect(uptime.getByText('vor 47 min')).toBeTruthy();
    // The list is not loaded again for it.
    expect(asked.filter((path) => path === '/api/instances')).toHaveLength(1);

    // Without a connection nobody says anything, and the age grows.
    await act(async () => (FakeEventSource.opened.at(-1) as FakeEventSource).fail());
    await pass(3 * MINUTE);
    expect(proxmox.getByText('vor 3 min')).toBeTruthy();
    // Then the list knows better than the last thing that was said.
    instances = [instance(1, 'Proxmox', { collectedAt: Date.now() }), instances[1] as object];
    act(() => window.dispatchEvent(new Event('online')));
    await greet();
    expect(await proxmox.findByText('gerade eben')).toBeTruthy();
  });

  it('counts on for whoever is left, stops with the last one, and starts again', async () => {
    instances = [instance(1, 'Proxmox'), instance(2, 'Uptime')];
    const go = open('/');
    await card('Proxmox');
    const uptime = await card('Uptime');
    expect(vi.getTimerCount()).toBe(1);

    instances = [instance(2, 'Uptime')];
    await say('instance', { instanceId: idOf(1), status: 'deleted', health: 'idle' });
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Proxmox' })).toBeNull());
    await pass(MINUTE);
    expect(uptime.getByText('vor 65 s')).toBeTruthy();

    await go('/alerts');
    await screen.findByRole('heading', { level: 1, name: 'Alarme' });
    expect(vi.getTimerCount()).toBe(0);
    await go('/');
    const again = await card('Uptime');
    await pass(20 * SECOND);
    expect(again.getByText('vor 85 s')).toBeTruthy();
  });

  it('names what is older than the rest, on the card and on every page of the integration', async () => {
    const overdue = [
      { id: 'tasks', collectedAt: NOW - 47 * MINUTE },
      { id: 'nodes', collectedAt: null },
      { id: 'checks-30s', collectedAt: NOW - 3 * MINUTE },
    ];
    instances = [instance(1, 'Proxmox', { overdue })];
    const text =
      'Stand: vor 5 s Überfällig: Aufgaben: vor 47 min Überfällig: Knoten: noch keine Daten Überfällig: Ein Teil: vor 3 min';
    open('/');
    const proxmox = await card('Proxmox');
    expect((await proxmox.findByText('vor 47 min')).closest('p')?.textContent).toBe(text);
    cleanup();
    for (const path of ['', '/nodes/pve']) {
      open(`/p/${idOf(1)}${path}`);
      expect((await screen.findByText('vor 47 min')).closest('p')?.textContent).toBe(text);
      cleanup();
    }
  });

  it.each([5, -5])('goes by the clock of the server when that of the device is %i min wrong', async (minutes) => {
    const server = NOW + minutes * MINUTE;
    instances = [instance(1, 'Proxmox', { collectedAt: server - 8 * SECOND })];
    open('/');
    const proxmox = await card('Proxmox');
    await greet(server);
    await pass(SECOND);
    expect(proxmox.getByText('vor 5 s')).toBeTruthy();
    await say('collected', { instanceId: idOf(1), at: server + SECOND });
    expect(await proxmox.findByText('gerade eben')).toBeTruthy();
    await pass(3 * MINUTE);
    expect(proxmox.getByText('vor 3 min')).toBeTruthy();
  });

  it('says nothing before anything has ever arrived, only what should have by now', async () => {
    const overdue = [{ id: 'nodes', collectedAt: null }];
    instances = [instance(1, 'Proxmox', { collectedAt: null }), instance(2, 'Uptime', { collectedAt: null, overdue })];
    open('/');
    const uptime = await card('Uptime');
    expect((await uptime.findByRole('paragraph')).textContent?.trim()).toBe('Überfällig: Knoten: noch keine Daten');
    const proxmox = await card('Proxmox');
    expect(proxmox.queryByRole('paragraph')).toBeNull();
    await say('collected', { instanceId: idOf(1), at: NOW });
    expect(await proxmox.findByText('gerade eben')).toBeTruthy();
  });
});
