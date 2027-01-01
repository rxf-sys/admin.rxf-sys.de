import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App.tsx';
import { FakeEventSource } from './fake-event-source.ts';
import { createAppRouter } from './router.tsx';

const idOf = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const instance = (n: number, name: string, over: object = {}) => ({
  id: idOf(n),
  pluginId: 'demo',
  category: 'monitoring',
  icon: 'server',
  name,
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
const alert = (n: number, instanceNumber: number, over: object = {}) => ({
  id: n,
  ruleId: 'core-outage',
  ruleName: null,
  ruleOrigin: 'core/outage',
  severity: 'crit',
  condition: { type: 'outage', kinds: ['Service'] },
  instanceId: idOf(instanceNumber),
  instanceName: 'Dienste',
  entityId: n,
  targetName: `Ziel ${n}`,
  value: null,
  unit: null,
  since: 0,
  acknowledgedAt: null,
  acknowledgedBy: null,
  ...over,
});
const problem = (n: number, instanceNumber: number, status: 'warn' | 'crit') => ({
  id: n,
  instanceId: idOf(instanceNumber),
  pluginId: 'demo',
  kind: 'Service',
  externalId: String(n),
  name: `Objekt ${n}`,
  status,
  statusReason: null,
  lastSeen: 1,
  attrs: {},
  updatedAt: 1,
});

const PROBLEMS = '/api/entities?status=warn,crit';
let answers: Record<string, object | null>;
let role: string;
let signedIn: boolean;
let asked: string[];

beforeAll(() => {
  // jsdom lays nothing out, so it does not scroll either.
  Element.prototype.scrollIntoView ??= () => undefined;
  // jsdom has <dialog> without the modal API.
  const proto = HTMLDialogElement.prototype as HTMLDialogElement;
  proto.showModal ??= function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  proto.close ??= function close(this: HTMLDialogElement) {
    this.open = false;
    this.dispatchEvent(new Event('close'));
  };
});

beforeEach(() => {
  role = 'admin';
  signedIn = true;
  asked = [];
  answers = {
    '/api/instances': { instances: [instance(1, 'Dienste')] },
    '/api/alerts': { alerts: [] },
    [PROBLEMS]: { entities: [] },
    '/api/board': { layout: null },
    '/api/users': { users: [] },
    '/api/auth/sessions': { sessions: [] },
    '/api/auth/passkeys': { passkeys: [] },
    '/api/plugins/catalog': { plugins: [] },
    '/api/alerts/events': { events: [] },
    '/api/alert-rules': { rules: [], metrics: [] },
    '/api/audit?': { entries: [], nextBefore: null },
  };
  FakeEventSource.opened = [];
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    asked.push(`${init.method ?? 'GET'} ${path}`);
    if (path === '/api/auth/logout') {
      signedIn = false;
      return Response.json({ ok: true });
    }
    if (path === '/api/auth/session' && !signedIn) return Response.json({ authenticated: false, setupOpen: false });
    if (path === '/api/auth/session') {
      return Response.json({
        authenticated: true,
        user: { id: 1, username: 'eve', role, locale: null },
        mfa: 'done',
        csrfToken: 'x',
        elevatedUntil: null,
        instance: { name: 'Heimserver', timeZone: null },
      });
    }
    return answers[path] ? Response.json(answers[path]) : new Response('', { status: 502 });
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function open(path: string) {
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <App router={router} />
    </QueryClientProvider>,
  );
  await screen.findByRole('heading', { level: 1 });
  return router;
}

const navigation = (name = 'Hauptnavigation') => within(screen.getByRole('navigation', { name }));
type Area = ReturnType<typeof navigation>;
const linksIn = (area: Area) => area.getAllByRole('link').map((link) => link.textContent?.trim());
const currentIn = (area: Area) =>
  area.getAllByRole('link').flatMap((link) => (link.getAttribute('aria-current') ? [link.textContent?.trim()] : []));
const heading = () => screen.getByRole('heading', { level: 1 }).textContent;
const timesAsked = (path: string) => asked.filter((request) => request === `GET ${path}`).length;
const say = (type: string, data: object = {}) =>
  act(async () => (FakeEventSource.opened.at(-1) as FakeEventSource).emit(type, data));

describe('the main navigation', () => {
  it('leads to every integration that has a page, in the order of the server', async () => {
    answers['/api/instances'] = {
      instances: [
        instance(3, 'Zeta'),
        instance(1, 'Alpha', { status: 'paused', health: 'idle' }),
        instance(4, 'Entwurf', { status: 'draft', health: 'idle' }),
        instance(5, 'Post', { category: 'channel' }),
        instance(2, 'Beta'),
      ],
    };
    await open('/');
    const list = within(await navigation().findByRole('list', { name: 'Integrationen' }));
    expect(linksIn(list)).toEqual(['Zeta', 'Alpha', 'Beta']);
    expect(list.getByRole('link', { name: 'Beta' }).getAttribute('href')).toBe(`/p/${idOf(2)}`);
  });

  it.each([
    ['admin', ['Übersicht', 'Alarme', 'Protokoll', 'Dienste', 'Einstellungen']],
    ['viewer', ['Übersicht', 'Alarme', 'Dienste', 'Einstellungen']],
  ])('offers an %s only what the role may open', async (who, links) => {
    role = who;
    await open('/');
    await navigation().findByRole('list', { name: 'Integrationen' });
    expect(linksIn(navigation())).toEqual(links);
  });

  it('marks where one is, on pages below as well', async () => {
    const router = await open('/');
    await navigation().findByRole('list', { name: 'Integrationen' });
    expect(currentIn(navigation())).toEqual(['Übersicht']);
    await act(() => router.navigate({ to: `/p/${idOf(1)}` }));
    expect(currentIn(navigation())).toEqual(['Dienste']);
    await act(() => router.navigate({ to: '/settings/accounts' }));
    expect(currentIn(navigation())).toEqual(['Einstellungen']);
    await act(() => router.navigate({ to: '/alerts/rules' }));
    expect(currentIn(navigation())).toEqual(['Alarme']);
  });

  it('marks the integrations that need attention, in words too, and no others', async () => {
    answers['/api/instances'] = {
      instances: [
        instance(1, 'Alarm und Warnung'),
        instance(2, 'Nur ein Objekt'),
        instance(3, 'Antwortet nicht', { health: 'failing' }),
        instance(4, 'In Ordnung'),
        instance(5, 'Pausiert', { status: 'paused', health: 'idle' }),
      ],
    };
    answers['/api/alerts'] = { alerts: [alert(1, 1), alert(2, 1, { severity: 'warn' })] };
    answers[PROBLEMS] = { entities: [problem(8, 1, 'warn'), problem(9, 2, 'warn')] };
    await open('/');
    const list = within(await navigation().findByRole('list', { name: 'Integrationen' }));
    await list.findByRole('link', { name: 'Nur ein Objekt Warnung' });
    expect(list.getByRole('link', { name: 'Alarm und Warnung Kritisch' })).toBeTruthy();
    expect(list.getByRole('link', { name: 'Antwortet nicht Warnung' })).toBeTruthy();
    expect(list.getByRole('link', { name: 'In Ordnung' })).toBeTruthy();
    expect(list.getByRole('link', { name: 'Pausiert' })).toBeTruthy();
  });

  it('asks again for what needs attention only when something came or went', async () => {
    await open('/');
    await waitFor(() => expect(timesAsked(PROBLEMS)).toBe(1));
    const event = { instanceId: idOf(1), kinds: ['Service'], version: 1 };
    await say('entities', { ...event, problems: false });
    expect(timesAsked(PROBLEMS)).toBe(1);
    answers[PROBLEMS] = { entities: [problem(1, 1, 'crit')] };
    await say('entities', { ...event, problems: true });
    expect(await navigation().findByRole('link', { name: 'Dienste Kritisch' })).toBeTruthy();
    expect(timesAsked(PROBLEMS)).toBe(2);
    answers[PROBLEMS] = { entities: [] };
    await say('instance', { instanceId: idOf(1), status: 'paused', health: 'idle' });
    expect(await navigation().findByRole('link', { name: 'Dienste' })).toBeTruthy();
  });

  it('counts the open alerts, in the title of the tab as well, and follows live', async () => {
    answers['/api/alerts'] = { alerts: [alert(1, 1), alert(2, 1, { acknowledgedAt: 1, acknowledgedBy: 'eve' })] };
    await open('/');
    expect(await navigation().findByRole('link', { name: 'Alarme 2 offen' })).toBeTruthy();
    expect(navigation('Schnellzugriff').getByRole('link', { name: 'Alarme 2 offen' })).toBeTruthy();
    expect(document.title).toBe('(2) Heimserver');
    answers['/api/alerts'] = { alerts: [] };
    await say('alerts');
    expect(await navigation().findByRole('link', { name: 'Alarme' })).toBeTruthy();
    expect(document.title).toBe('Heimserver');
  });

  it.each([
    ['crit', ['warn', 'crit', 'warn']],
    ['warn', ['warn', 'warn']],
  ])('shows the worst of the open alerts: %s', async (worst, severities) => {
    answers['/api/alerts'] = { alerts: severities.map((severity, n) => alert(n + 1, 1, { severity })) };
    await open('/');
    const name = `Alarme ${severities.length} offen`;
    const link = await navigation().findByRole('link', { name });
    const quick = navigation('Schnellzugriff').getByRole('link', { name });
    for (const place of [link, quick]) {
      expect(place.querySelector('[data-severity]')?.getAttribute('data-severity')).toBe(worst);
    }
  });

  it('says so when it does not know how many alerts are open', async () => {
    answers['/api/alerts'] = null;
    await open('/');
    expect(await navigation().findByRole('link', { name: 'Alarme Anzahl unbekannt' })).toBeTruthy();
    expect(document.title).toBe('Heimserver');
  });

  it.each(['/api/instances', '/api/alerts', PROBLEMS])('does not claim that all is well without %s', async (source) => {
    answers[source] = null;
    await open('/');
    expect(await navigation().findByText('Zustand unbekannt')).toBeTruthy();
  });

  it('takes the count out of the title when one signs out', async () => {
    answers['/api/alerts'] = { alerts: [alert(1, 1)] };
    await open('/');
    await waitFor(() => expect(document.title).toBe('(1) Heimserver'));
    fireEvent.click(screen.getByRole('button', { name: 'Abmelden' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Anmelden' })).toBeTruthy();
    expect(document.title).toBe('rxf-sys Control');
  });
});

describe('the account', () => {
  it('names who is signed in, and holds what belongs to this browser as well as the way out', async () => {
    await open('/');
    const banner = within(screen.getByRole('banner'));
    const account = (await banner.findByText('eve')).closest('details') as HTMLDetailsElement;
    expect([account.open, account.querySelector('summary')?.textContent]).toEqual([false, 'eve Admin']);
    fireEvent.click(banner.getByText('eve'));
    expect(account.open).toBe(true);
    const inside = within(account);
    expect(inside.getAllByRole('group').map((group) => group.querySelector('legend')?.textContent)).toEqual([
      'Darstellung',
      'Dichte',
    ]);
    expect(inside.getByRole('button', { name: 'Abmelden' })).toBeTruthy();
  });

  it('shows the same choice beside the page and in the menu', async () => {
    await open('/');
    fireEvent.click(screen.getByRole('button', { name: 'Menü' }));
    const drawer = within(screen.getByRole('dialog', { name: 'Menü' }));
    fireEvent.click(drawer.getByText('eve'));
    fireEvent.click(drawer.getByRole('radio', { name: 'Hell' }));
    // One can look at the page behind it and choose again.
    expect(screen.getByRole('dialog', { name: 'Menü' })).toBeTruthy();
    const chosen = screen.getAllByRole<HTMLInputElement>('radio', { name: 'Hell', hidden: true });
    expect(chosen.map(({ checked }) => checked)).toEqual([true, true]);
    localStorage.clear();
  });
});

describe('the menu on a phone', () => {
  const menu = () => screen.getByRole('button', { name: 'Menü' });

  it('holds the same navigation and closes with a choice', async () => {
    const router = await open('/');
    await navigation().findByRole('list', { name: 'Integrationen' });
    const links = linksIn(navigation());
    expect(menu().getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(menu());
    expect(menu().getAttribute('aria-expanded')).toBe('true');
    const drawer = within(screen.getByRole('dialog', { name: 'Menü' }));
    expect(linksIn(drawer)).toEqual(links);
    expect(drawer.getByRole('button', { name: 'Abmelden' })).toBeTruthy();
    fireEvent.click(drawer.getByRole('link', { name: 'Protokoll' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(router.state.location.pathname).toBe('/audit'));
  });

  it('closes without a choice as well', async () => {
    const router = await open('/');
    fireEvent.click(menu());
    fireEvent.click(screen.getByRole('button', { name: 'Menü schließen' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(menu());
    // Next to it: a click there arrives at the dialog itself.
    fireEvent.click(screen.getByRole('dialog'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(router.state.location.pathname).toBe('/');
  });
});

describe('the settings', () => {
  it('are one page with a tab for each part, and open with the first', async () => {
    const router = await open('/settings');
    await waitFor(() => expect(router.state.location.pathname).toBe('/settings/integrations'));
    expect(heading()).toBe('Einstellungen');
    const tabs = navigation('Einstellungen');
    expect(linksIn(tabs)).toEqual(['Integrationen', 'Konten', 'Sicherheit', 'Instanz']);
    for (const name of ['Integrationen', 'Konten', 'Sicherheit', 'Instanz']) {
      fireEvent.click(tabs.getByRole('link', { name }));
      await waitFor(() => expect(currentIn(tabs)).toEqual([name]));
      expect(heading()).toBe('Einstellungen');
    }
    expect(router.state.location.pathname).toBe('/settings/instance');
  });

  it('are the own account for everyone else, without tabs', async () => {
    role = 'operator';
    const router = await open('/settings');
    expect(await screen.findByRole('heading', { level: 2, name: 'Passkeys' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/settings/security');
    expect(heading()).toBe('Einstellungen');
    expect(screen.queryByRole('navigation', { name: 'Einstellungen' })).toBeNull();
  });

  it('no longer hold the log, whose old address still leads there', async () => {
    const router = await open('/settings/audit');
    await waitFor(() => expect(router.state.location.pathname).toBe('/audit'));
    expect(heading()).toBe('Protokoll');
  });

  it('lead back from the form of an integration', async () => {
    answers['/api/plugins/catalog'] = {
      plugins: [
        {
          id: 'demo',
          name: { de: 'Demo', en: 'Demo' },
          description: { de: 'x', en: 'x' },
          category: 'monitoring',
          icon: 'server',
          version: '1.0.0',
          multiInstance: true,
        },
      ],
    };
    const router = await open(`/settings/integrations/${idOf(1)}`);
    expect(heading()).toBe('Dienste bearbeiten');
    fireEvent.click(navigation('Pfad').getByRole('link', { name: 'Integrationen' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/settings/integrations'));
  });
});

describe('the page of the alerts', () => {
  it('starts with what is open, where one can act on it, and goes on with the history', async () => {
    role = 'operator';
    answers['/api/alerts'] = { alerts: [alert(1, 1)] };
    answers['/api/alerts/1/acknowledge'] = { ok: true };
    await open('/alerts');
    const row = within(await screen.findByRole('list', { name: 'Offen' })).getByRole('listitem');
    expect(row.textContent).toMatch(/^Ziel 1Kritisch/);
    answers['/api/alerts'] = { alerts: [alert(1, 1, { acknowledgedAt: 1, acknowledgedBy: 'eve' })] };
    fireEvent.click(within(row).getByRole('button', { name: 'Alarm für Ziel 1 übernehmen' }));
    expect(await screen.findByText(/übernommen von eve/)).toBeTruthy();
    expect(asked).toContain('POST /api/alerts/1/acknowledge');
    const titles = screen.getAllByRole('heading', { level: 2 }).map((title) => title.textContent);
    expect(titles).toEqual(['Offen', 'Verlauf']);
    expect(screen.queryByRole('navigation', { name: 'Alarme' })).toBeNull();
  });

  it('keeps rules and channels on a tab of their own, for admins', async () => {
    const router = await open('/alerts');
    const tabs = navigation('Alarme');
    expect(currentIn(tabs)).toEqual(['Offen und Verlauf']);
    fireEvent.click(tabs.getByRole('link', { name: 'Regeln und Kanäle' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Regeln' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: 'Benachrichtigungen' })).toBeTruthy();
    expect(currentIn(tabs)).toEqual(['Regeln und Kanäle']);
    expect(router.state.location.pathname).toBe('/alerts/rules');
    cleanup();
    role = 'operator';
    expect((await open('/alerts/rules')).state.location.pathname).toBe('/');
  });

  it('tells admins right there when alerts do not get out', async () => {
    const channel = { category: 'channel', health: 'failing' };
    answers['/api/instances'] = {
      instances: [
        instance(1, 'Post', channel),
        instance(2, 'Zweitpost', { ...channel, status: 'paused', health: 'idle' }),
        instance(3, 'Dienste', { health: 'failing' }),
      ],
    };
    await open('/alerts');
    const text = 'Post: Nachrichten kommen nicht an, neuer Versuch folgt automatisch';
    expect((await screen.findByText(/Nachrichten kommen nicht an/)).textContent).toBe(text);
    expect(screen.queryByText(/Zweitpost/)).toBeNull();
    expect(screen.queryByText(/Dienste:/)).toBeNull();
    cleanup();
    role = 'operator';
    await open('/alerts');
    // By now the page knows the integrations, and with them the channel.
    await screen.findByRole('link', { name: 'Dienste Warnung' });
    expect(screen.queryByText(/Nachrichten kommen nicht an/)).toBeNull();
  });

  it('does not claim that nothing is or was open when it does not know', async () => {
    answers['/api/alerts'] = null;
    answers['/api/alerts/events'] = null;
    await open('/alerts');
    for (const name of ['Offen', 'Verlauf']) {
      expect(await within(screen.getByRole('region', { name })).findByRole('alert')).toBeTruthy();
    }
    expect(screen.queryByText(/[Kk]eine Alarme/)).toBeNull();
  });
});
