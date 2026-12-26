// @vitest-environment jsdom
import type { ActionSummary, EntityResponse } from '@rxf/contracts';
import type { ActionAccess, DataAccess, PageLinkProps, PluginConfig } from '@rxf/web-sdk';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import DockerConfigForm from './config-form.tsx';
import { formatBytes } from './i18n.ts';
import ContainerPage from './pages/container.tsx';
import ContainersWidget from './widgets/containers.tsx';

afterEach(cleanup);

const entity = (
  id: number,
  kind: EntityResponse['kind'],
  name: string,
  status: EntityResponse['status'],
  attrs: Record<string, unknown>,
): EntityResponse => ({
  id,
  instanceId: 'i',
  pluginId: 'docker',
  kind,
  externalId: `${kind}/${id}`,
  name,
  status,
  statusReason: null,
  lastSeen: 1,
  attrs: { type: kind === 'Host' ? 'docker' : 'container', ...attrs },
  updatedAt: 1,
});

const summary = (id: string, label: string, risk: 'medium' | 'high'): ActionSummary => ({
  id,
  label: { de: label, en: `${label} (en)` },
  description: null,
  risk,
  role: risk === 'high' ? 'admin' : 'operator',
  cutsAccess: risk === 'high',
  target: 'Guest',
  enabled: true,
});

const PageLink = ({ page, params, children }: PageLinkProps) => (
  <a href={`${page} ${params?.externalId}`}>{children}</a>
);

const guests = [
  entity(1, 'Guest', 'server', 'ok', {
    state: 'running',
    health: 'healthy',
    image: 'rxf/server',
    protected: true,
    cpuPct: 2.5,
    memBytes: 200 * 1024 ** 2,
  }),
  entity(2, 'Guest', 'immich', 'crit', { state: 'running', health: 'unhealthy', image: 'ghcr.io/immich-app/server' }),
  entity(3, 'Guest', 'job', 'ok', { state: 'exited', exitCode: 0 }),
  entity(4, 'Guest', 'broken', 'crit', { state: 'exited', exitCode: 137 }),
  entity(5, 'Guest', 'boot', 'warn', { state: 'running', health: 'starting' }),
  entity(6, 'Guest', 'loop', 'warn', { state: 'restarting' }),
  entity(7, 'Guest', 'nap', 'warn', { state: 'paused' }),
  entity(8, 'Guest', 'zombie', 'crit', { state: 'dead' }),
  entity(9, 'Guest', 'fresh', 'unknown', { state: 'created' }),
  entity(10, 'Guest', 'plain', 'ok', { state: 'running' }),
  entity(11, 'Guest', 'odd', 'crit', { state: 'exited' }),
];

function renderWidget(list: EntityResponse[], actions: ActionAccess, locale: 'de' | 'en' = 'de', fail = false) {
  const data: DataAccess = {
    entities: async (_id, kind) => {
      if (fail) throw new Error('down');
      return kind === 'Host' ? [entity(20, 'Host', 'ct110', 'ok', { engineVersion: '29.1.0' })] : list;
    },
    links: async () => [],
    series: async () => [],
    query: async () => ({}),
    points: async () => ({ seriesId: 0, resolution: 'raw', stepMs: 1000, points: [] }),
  };
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ContainersWidget instanceId="i" size="L" data={data} actions={actions} locale={locale} PageLink={PageLink} />
    </QueryClientProvider>,
  );
}

const none: ActionAccess = { available: async () => [], run: async () => null };

describe('ContainerPage', () => {
  const AT = new Date(2026, 11, 24, 10, 0, 5).getTime();
  const web = {
    ...(guests[1] as EntityResponse),
    externalId: 'compose/shop/web',
    attrs: {
      type: 'container',
      state: 'running',
      health: 'unhealthy',
      image: 'shop/web:1',
      compose: 'shop/web',
      protected: true,
      createdAt: AT,
      cpuPct: 12,
      memBytes: 1024 ** 2,
    },
  };
  const healthy = { defined: true, failingStreak: 0, checks: [] };
  const refuse = (code: string) => Promise.reject(Object.assign(new Error('x'), { code }));

  function renderPage(query: DataAccess['query'], externalId = web.externalId, locale: 'de' | 'en' = 'de') {
    const data: DataAccess = {
      entities: async () => [web],
      links: async () => [],
      series: async () => [],
      points: async () => ({ seriesId: 0, resolution: 'raw', stepMs: 1000, points: [] }),
      query,
    };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ContainerPage
          instanceId="i"
          params={{ externalId }}
          data={data}
          actions={none}
          locale={locale}
          PageLink={PageLink}
        />
      </QueryClientProvider>,
    );
  }

  it('shows the container with its checks and loads the log only on request', async () => {
    const asked: string[] = [];
    renderPage(async (_instanceId, queryId, entityId) => {
      asked.push(`${queryId} ${entityId}`);
      if (queryId === 'container.logs') {
        const lines = [
          { time: AT, stream: 'stdout', text: 'listening' },
          { time: null, stream: 'stderr', text: 'warn <b>x</b>' },
        ];
        return { lines, tail: asked.length === 2 ? 2 : 200 };
      }
      return {
        defined: true,
        failingStreak: 3,
        checks: [
          { startedAt: AT, durationMs: 80, exitCode: 1, output: 'connection refused' },
          { startedAt: AT - 30_000, durationMs: null, exitCode: 0, output: '' },
          { startedAt: null, durationMs: null, exitCode: null, output: '' },
        ],
      };
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'immich' })).toBeTruthy();
    expect(screen.getByText('shop/web:1 · shop/web · geschützt · Erstellt am 24.12.2026, 10:00')).toBeTruthy();
    expect(await screen.findByText('Fehlschläge in Folge: 3')).toBeTruthy();
    expect(screen.getByText('Fehler (Code 1)')).toBeTruthy();
    expect(screen.getByText('24.12.2026, 10:00:05 · 80 ms')).toBeTruthy();
    expect(screen.getByText('connection refused')).toBeTruthy();
    expect(screen.getByText('Bestanden')).toBeTruthy();
    expect(screen.getByText('Fehler (Code ?)')).toBeTruthy();
    expect(asked).toEqual(['container.health 2']);

    fireEvent.click(screen.getByRole('button', { name: 'Log laden' }));
    expect(await screen.findByText('warn <b>x</b>')).toBeTruthy();
    expect(screen.getByText('– · stderr')).toBeTruthy();
    expect(screen.getByText('Angezeigt werden die letzten 2 Zeilen.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Neu laden' }));
    await waitFor(() => expect(screen.queryByText(/Angezeigt werden/)).toBeNull());
    expect(asked).toEqual(['container.health 2', 'container.logs 2', 'container.logs 2']);
  });

  it('tells viewers once that operators see more', async () => {
    renderPage(() => refuse('FORBIDDEN'));
    expect(await screen.findByText('Health-Prüfungen und Log sehen nur Operatoren und Admins.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Log laden' })).toBeNull();
  });

  it('explains failures, an empty log and a missing check', async () => {
    renderPage((_i, queryId) =>
      queryId === 'container.logs'
        ? refuse('PROXY_DENIED_LOGS')
        : Promise.resolve({ defined: false, failingStreak: 0, checks: [] }),
    );
    expect(await screen.findByText('Dieser Container hat keine Health-Prüfung.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Log laden' }));
    expect(await screen.findByText(/ALLOW_LOGS=1/)).toBeTruthy();
    cleanup();
    renderPage(
      async (_i, queryId) => (queryId === 'container.logs' ? { lines: [], tail: 200 } : healthy),
      web.externalId,
      'en',
    );
    expect(await screen.findByText('No check has run yet.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Load log' }));
    expect(await screen.findByText('The log is empty.')).toBeTruthy();
    cleanup();
    renderPage(() => refuse('HTTP_TIMEOUT'));
    expect(await screen.findByText('Abruf fehlgeschlagen (HTTP_TIMEOUT).')).toBeTruthy();
  });

  it('says when the container is gone', async () => {
    renderPage(async () => healthy, 'name/other');
    expect(await screen.findByRole('heading', { level: 1, name: 'Container nicht gefunden' })).toBeTruthy();
  });
});

describe('DockerConfigForm', () => {
  function renderForm(value: PluginConfig | null) {
    const onChange = vi.fn();
    render(<DockerConfigForm value={value} onChange={onChange} locale="de" />);
    return () => onChange.mock.calls.at(-1) as [PluginConfig, boolean];
  }

  it('builds a config with the default protected list and validates entries', () => {
    const last = renderForm(null);
    expect(last()[1]).toBe(false);
    fireEvent.change(screen.getByLabelText('Docker-Host'), { target: { value: '-x' } });
    expect(screen.getByText('Bitte eine IP-Adresse oder einen Hostnamen angeben.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Docker-Host'), { target: { value: '192.168.2.213' } });
    expect(last()).toEqual([
      {
        host: '192.168.2.213',
        includeStopped: true,
        stats: true,
        protectedContainers: ['socket-proxy', 'cloudflared', 'vaultwarden', 'rxf-admin-v2/server', 'rxf-admin-v2/web'],
      },
      true,
    ]);
    fireEvent.change(screen.getByLabelText('Port'), { target: { value: '70000' } });
    expect(screen.getByText('Port zwischen 1 und 65535.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Port'), { target: { value: '2376' } });
    fireEvent.change(screen.getByLabelText('Geschützte Container (einer je Zeile)'), {
      target: { value: 'cloudflared\n a/b/c ' },
    });
    expect(screen.getByText('Ungültiger Eintrag: a/b/c')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Geschützte Container (einer je Zeile)'), {
      target: { value: 'cloudflared\n\n immich ' },
    });
    fireEvent.click(screen.getByLabelText('Gestoppte Container zeigen'));
    fireEvent.click(screen.getByLabelText('CPU und RAM abfragen'));
    expect(last()).toEqual([
      {
        host: '192.168.2.213',
        port: 2376,
        includeStopped: false,
        stats: false,
        protectedContainers: ['cloudflared', 'immich'],
      },
      true,
    ]);
  });

  it('loads a stored config, including an empty protected list', () => {
    const last = renderForm({
      host: 'docker.lan',
      port: 2375,
      includeStopped: false,
      stats: true,
      protectedContainers: [],
    });
    expect(last()).toEqual([
      { host: 'docker.lan', port: 2375, includeStopped: false, stats: true, protectedContainers: [] },
      true,
    ]);
  });
});

describe('ContainersWidget', () => {
  it('lists problems first with state in words, usage and the engine', async () => {
    renderWidget(guests, none);
    expect(await screen.findByText('4 von 11 Containern laufen · 7 mit Problemen · Docker 29.1.0')).toBeTruthy();
    const names = screen.getAllByText(/^(server|immich|broken|zombie|odd|boot)$/).map((el) => el.textContent);
    expect(names).toEqual(['broken', 'immich', 'odd', 'zombie', 'boot', 'server']);
    for (const text of [
      'Läuft, gesund',
      'Ungesund',
      'Beendet',
      'Abgestürzt (Code 137)',
      'Abgestürzt (Code ?)',
      'Startet',
      'Startet neu',
      'Pausiert',
      'Tot',
      'Unbekannt',
      'Läuft',
      'rxf/server · geschützt',
      'RAM 200 MiB',
    ]) {
      expect(screen.getByText(text)).toBeTruthy();
    }
    expect(screen.getByLabelText('CPU: 3 %')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'immich' }).getAttribute('href')).toBe('containers/$externalId Guest/2');
  });

  it('shows empty and error states', async () => {
    renderWidget([], none);
    expect(await screen.findByText('Noch keine Daten. Die erste Abfrage läuft gleich.')).toBeTruthy();
    cleanup();
    renderWidget([], none, 'en', true);
    expect(await screen.findByText('The data could not be loaded.')).toBeTruthy();
  });

  it('offers the restart that fits protection and shows the outcome', async () => {
    const runs: unknown[] = [];
    const actions: ActionAccess = {
      available: async () => [
        summary('container.restart', 'Neu starten', 'medium'),
        summary('container.restart-protected', 'Geschützt neu starten', 'high'),
      ],
      run: async (instanceId, action, target) => {
        runs.push([action.id, target]);
        if (action.id === 'container.restart') throw new Error('network');
        return {
          id: 'r',
          instanceId,
          actionId: action.id,
          entityId: target?.entityId ?? null,
          targetName: target?.name ?? null,
          status: 'failed',
          progress: 100,
          errorCode: 'CONTAINER_NOT_FOUND',
          message: null,
          startedAt: 1,
          finishedAt: 2,
        };
      },
    };
    renderWidget(guests.slice(0, 2), actions);
    fireEvent.click(await screen.findByRole('button', { name: 'Geschützt neu starten: server' }));
    expect(await screen.findByText('Fehlgeschlagen (CONTAINER_NOT_FOUND)')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Neu starten: server' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Neu starten: immich' }));
    expect(await screen.findByText('Fehlgeschlagen')).toBeTruthy();
    expect(runs).toEqual([
      ['container.restart-protected', { entityId: 1, name: 'server' }],
      ['container.restart', { entityId: 2, name: 'immich' }],
    ]);
  });

  it('labels actions in the viewer language and confirms success', async () => {
    const actions: ActionAccess = {
      available: async () => [summary('container.restart', 'Neu starten', 'medium')],
      run: async (instanceId, action) => ({
        id: 'r',
        instanceId,
        actionId: action.id,
        entityId: 2,
        targetName: 'immich',
        status: 'succeeded',
        progress: 100,
        errorCode: null,
        message: null,
        startedAt: 1,
        finishedAt: 2,
      }),
    };
    renderWidget([guests[1] as EntityResponse], actions, 'en');
    fireEvent.click(await screen.findByRole('button', { name: 'Neu starten (en): immich' }));
    expect(await screen.findByText('Restarted')).toBeTruthy();
  });

  it('formats bytes', () => {
    expect(formatBytes(0, 'de')).toBe('0 B');
    expect(formatBytes(1536, 'de')).toBe('1,5 KiB');
  });
});
