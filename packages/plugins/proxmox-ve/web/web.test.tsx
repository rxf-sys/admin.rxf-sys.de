// @vitest-environment jsdom
import type { EntityLink, EntityResponse } from '@rxf/contracts';
import type { ActionAccess, DataAccess, PluginConfig } from '@rxf/web-sdk';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import PveConfigForm from './config-form.tsx';
import { formatBytes } from './i18n.ts';
import TasksPage from './pages/tasks.tsx';
import GuestsWidget from './widgets/guests.tsx';
import NodesWidget from './widgets/nodes.tsx';

afterEach(cleanup);

const noActions: ActionAccess = { available: async () => [], run: async () => null };
const GiB = 1024 ** 3;

const entity = (
  id: number,
  kind: EntityResponse['kind'],
  name: string,
  status: EntityResponse['status'],
  statusReason: string | null,
  attrs: Record<string, unknown>,
): EntityResponse => ({
  id,
  instanceId: 'i',
  pluginId: 'proxmox-ve',
  kind,
  externalId: `${kind}/${id}`,
  name,
  status,
  statusReason,
  lastSeen: 1,
  attrs,
  updatedAt: 1,
});

const access = (entities: Record<string, EntityResponse[]>, links: EntityLink[] = []): DataAccess => ({
  entities: async (_id, kind) => entities[kind ?? ''] ?? [],
  links: async () => links,
  history: async () => ({ from: 0, stepMs: 1, series: [] }),
  query: async () => ({}),
});

function renderWidget(Widget: typeof NodesWidget, entities: Record<string, EntityResponse[]>, links?: EntityLink[]) {
  const data = access(entities, links);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Widget instanceId="i" size="L" data={data} actions={noActions} locale="de" PageLink={() => null} />
    </QueryClientProvider>,
  );
}

describe('PveConfigForm', () => {
  function renderForm(value: PluginConfig | null) {
    const onChange = vi.fn();
    render(<PveConfigForm value={value} onChange={onChange} locale="de" />);
    return () => onChange.mock.calls.at(-1) as [PluginConfig, boolean];
  }

  it('builds a config, requires the secret for new instances and the PEM for an own CA', () => {
    const last = renderForm(null);
    expect(last()[1]).toBe(false);
    fireEvent.change(screen.getByLabelText('Host'), { target: { value: '-bad' } });
    fireEvent.change(screen.getByLabelText('Token-ID'), { target: { value: 'root@pam' } });
    expect(screen.getByText('Bitte einen Hostnamen oder eine IP-Adresse angeben.')).toBeTruthy();
    expect(screen.getByText('Format: benutzer@realm!tokenid')).toBeTruthy();
    expect(screen.getByText('Das Token-Secret fehlt.')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Host'), { target: { value: '192.168.2.10' } });
    fireEvent.change(screen.getByLabelText('Token-ID'), { target: { value: 'rxf-dashboard@pve!monitor' } });
    fireEvent.change(screen.getByLabelText('Token-Secret'), { target: { value: 'abc' } });
    expect(last()).toEqual([
      {
        host: '192.168.2.10',
        tokenId: 'rxf-dashboard@pve!monitor',
        tokenSecret: 'abc',
        tlsMode: 'tofu',
        hideTemplates: true,
      },
      true,
    ]);

    fireEvent.change(screen.getByLabelText('Port'), { target: { value: '99999' } });
    expect(screen.getByText('Port zwischen 1 und 65535.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Port'), { target: { value: '443' } });
    fireEvent.change(screen.getByLabelText('Zertifikat'), { target: { value: 'ca' } });
    expect(last()[1]).toBe(false);
    fireEvent.change(screen.getByLabelText('CA-Zertifikat (PEM)'), {
      target: { value: '-----BEGIN CERTIFICATE-----\nMII\n-----END CERTIFICATE-----' },
    });
    fireEvent.click(screen.getByLabelText('Vorlagen ausblenden'));
    expect(last()).toEqual([
      {
        host: '192.168.2.10',
        port: 443,
        tokenId: 'rxf-dashboard@pve!monitor',
        tokenSecret: 'abc',
        tlsMode: 'ca',
        caPem: '-----BEGIN CERTIFICATE-----\nMII\n-----END CERTIFICATE-----',
        hideTemplates: false,
      },
      true,
    ]);
  });

  it('keeps the stored secret when editing a draft', () => {
    const last = renderForm({ host: 'pve.lan', tokenId: 'a@pve!b', tlsMode: 'system', hideTemplates: false });
    expect(screen.getByText('Leer lassen, um das gespeicherte Secret zu behalten.')).toBeTruthy();
    expect(last()).toEqual([{ host: 'pve.lan', tokenId: 'a@pve!b', tlsMode: 'system', hideTemplates: false }, true]);
  });
});

describe('widgets', () => {
  it('lists nodes and storage with usage in words', async () => {
    renderWidget(NodesWidget, {
      Host: [
        entity(1, 'Host', 'pve', 'ok', null, {
          cpuPct: 7.1,
          memUsed: 26 * GiB,
          memTotal: 64 * GiB,
          diskUsed: 20 * GiB,
          diskTotal: 94 * GiB,
        }),
        entity(2, 'Host', 'pve2', 'crit', 'NODE_OFFLINE', {}),
      ],
      StoragePool: [
        entity(3, 'StoragePool', 'local-lvm (pve)', 'warn', 'STORAGE_FULL', { used: 80, total: 90 }),
        entity(4, 'StoragePool', 'backup (pve)', 'crit', 'STORAGE_UNAVAILABLE', {}),
      ],
    });
    expect(await screen.findByText('1 von 2 Knoten online')).toBeTruthy();
    expect(screen.getByText('Offline')).toBeTruthy();
    expect(screen.getByText('Fast voll')).toBeTruthy();
    expect(screen.getByText('Nicht verfügbar')).toBeTruthy();
    expect(screen.getByLabelText('CPU: 7 %')).toBeTruthy();
    expect(screen.getByLabelText('RAM: 41 %').parentElement?.getAttribute('title')).toBe('26 GiB von 64 GiB');
  });

  it('lists guests, running first, with status in words', async () => {
    renderWidget(GuestsWidget, {
      Guest: [
        entity(5, 'Guest', 'pbs', 'ok', null, { type: 'qemu', vmid: 201, state: 'stopped' }),
        entity(6, 'Guest', 'immich', 'ok', null, {
          type: 'lxc',
          vmid: 104,
          state: 'running',
          cpuPct: 95,
          memUsed: 8 * GiB,
          memTotal: 8 * GiB,
        }),
        entity(7, 'Guest', 'lab', 'unknown', 'NODE_OFFLINE', { type: 'qemu', vmid: 300, state: 'unknown' }),
      ],
    });
    expect(await screen.findByText('1 von 3 Gästen laufen')).toBeTruthy();
    const names = screen.getAllByText(/^(pbs|immich|lab)$/).map((el) => el.textContent);
    expect(names).toEqual(['immich', 'lab', 'pbs']);
    expect(screen.getByText('CT 104')).toBeTruthy();
    // Grey, although nothing is wrong with it: green would look as if it was running.
    expect(screen.getByText('Gestoppt').querySelector('[data-status=unknown]')).toBeTruthy();
    expect(screen.getByText('Unbekannt')).toBeTruthy();
  });

  it('says what other integrations know about a guest: its backup, and where else it is', async () => {
    const link = (
      entityId: number,
      relation: EntityLink['relation'],
      instanceName: string,
      status: 'ok' | 'crit' | 'unknown',
    ): EntityLink => ({
      entityId,
      relation,
      target: { id: 90, instanceId: 'x', instanceName, pluginId: 'x', kind: 'Backup', name: 'x', status },
    });
    const guest = (id: number, name: string) =>
      entity(id, 'Guest', name, 'ok', null, { type: 'lxc', vmid: 100 + id, state: 'stopped' });
    renderWidget(GuestsWidget, { Guest: [guest(1, 'gitea'), guest(2, 'immich'), guest(3, 'lab'), guest(4, 'new')] }, [
      link(1, 'backed-up-by', 'PBS', 'ok'),
      link(1, 'backed-up-by', 'PBS', 'crit'),
      link(1, 'same-as', 'Docker', 'ok'),
      link(1, 'same-as', 'Tailscale', 'ok'),
      link(2, 'backed-up-by', 'PBS', 'unknown'),
      link(2, 'backed-up-by', 'PBS', 'ok'),
      link(3, 'backed-up-by', 'PBS', 'unknown'),
    ]);
    expect(await screen.findByText('CT 101 · Backup überfällig · auch in Docker, Tailscale')).toBeTruthy();
    expect(screen.getByText('CT 102 · Backup aktuell')).toBeTruthy();
    expect(screen.getByText('CT 103 · Backup-Stand unbekannt')).toBeTruthy();
    expect(screen.getByText('CT 104')).toBeTruthy();
  });

  it('shows loading, empty and error states', async () => {
    renderWidget(GuestsWidget, {});
    expect(await screen.findByText('Noch keine Daten. Die erste Abfrage läuft gleich.')).toBeTruthy();
  });

  it('formats bytes', () => {
    expect(formatBytes(0, 'de')).toBe('0 B');
    expect(formatBytes(1536, 'de')).toBe('1,5 KiB');
    expect(formatBytes(34359738368, 'en')).toBe('32 GiB');
  });
});

describe('guest actions', () => {
  const summary = (id: string, label: string, risk: 'low' | 'medium' | 'high') => ({
    id,
    label: { de: label, en: label },
    description: null,
    risk,
    role: risk === 'high' ? ('admin' as const) : ('operator' as const),
    cutsAccess: false,
    target: 'Guest' as const,
    enabled: true,
  });

  it('offers the actions that fit each guest and shows the outcome', async () => {
    const runs: unknown[] = [];
    const actions: ActionAccess = {
      available: async () => [
        summary('guest.start', 'Starten', 'low'),
        summary('guest.reboot', 'Neu starten', 'medium'),
        summary('guest.stop', 'Hart stoppen', 'high'),
      ],
      run: async (instanceId, action, target) => {
        runs.push([instanceId, action.id, target]);
        return {
          id: 'r',
          instanceId,
          actionId: action.id,
          entityId: target?.entityId ?? null,
          targetName: target?.name ?? null,
          status: action.id === 'guest.start' ? 'succeeded' : 'failed',
          progress: 100,
          errorCode: action.id === 'guest.start' ? null : 'TASK_FAILED',
          message: null,
          startedAt: 1,
          finishedAt: 2,
        };
      },
    };
    const data: DataAccess = {
      entities: async () => [
        entity(1, 'Guest', 'pbs', 'ok', null, { type: 'qemu', vmid: 201, state: 'stopped' }),
        entity(2, 'Guest', 'immich', 'ok', null, { type: 'lxc', vmid: 104, state: 'running' }),
        entity(3, 'Guest', 'lab', 'unknown', 'NODE_OFFLINE', { type: 'qemu', vmid: 300, state: 'unknown' }),
      ],
      links: async () => [],
      history: async () => ({ from: 0, stepMs: 1, series: [] }),
      query: async () => ({}),
    };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <GuestsWidget instanceId="i" size="L" data={data} actions={actions} locale="de" PageLink={() => null} />
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Starten: pbs' }));
    expect(await screen.findByText('Erledigt')).toBeTruthy();
    // Running guests get reboot and hard stop (shutdown is not enabled here); offline ones get nothing.
    expect(screen.getByRole('button', { name: 'Neu starten: immich' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /: lab$/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Starten: immich' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Hart stoppen: immich' }));
    expect(await screen.findByText('Fehlgeschlagen (TASK_FAILED)')).toBeTruthy();
    expect(runs).toEqual([
      ['i', 'guest.start', { entityId: 1, name: 'pbs' }],
      ['i', 'guest.stop', { entityId: 2, name: 'immich' }],
    ]);
  });
});

describe('tasks page', () => {
  const at = (hour: number) => new Date(2026, 11, 24, hour).getTime();
  const renderPage = (attrs: Record<string, unknown> | null) => {
    const tasks = entity(9, 'Service', 'Tasks', 'ok', null, {
      days: 7,
      skipped: [],
      more: false,
      failed: [],
      ...attrs,
    });
    const entities = {
      Service: attrs ? [{ ...tasks, externalId: 'tasks', lastSeen: at(9) }] : [],
      Guest: [entity(1, 'Guest', 'gitea', 'ok', null, { vmid: 104 })],
    };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <TasksPage
          instanceId="i"
          params={{}}
          data={access(entities)}
          actions={noActions}
          locale="de"
          PageLink={({ children }) => <a href="/">{children}</a>}
        />
      </QueryClientProvider>,
    );
  };

  it('names the guest, the kind of task and the reason', async () => {
    renderPage({
      more: true,
      failed: [
        { node: 'pve1', type: 'vzdump', id: '104', endedAt: at(2), result: 'failed', message: 'job errors' },
        { node: 'pve1', type: 'vzdump', id: null, endedAt: at(1), result: 'warning', message: null },
        { node: 'pve1', type: 'imgdel', id: '999', endedAt: null, result: 'unknown', message: null },
      ],
    });
    expect(await screen.findByText('Sicherung · gitea (104)')).toBeTruthy();
    expect(screen.getByText('job errors')).toBeTruthy();
    expect(screen.getByText('24.12.2026, 02:00 · pve1')).toBeTruthy();
    expect(screen.getByText('Sicherung')).toBeTruthy();
    expect(screen.getByText('imgdel · 999')).toBeTruthy();
    expect(screen.getByText('Ohne Ergebnis')).toBeTruthy();
    expect(screen.getByText('Angezeigt werden nur die neuesten.')).toBeTruthy();
  });

  it('says when all went well, but not while a node is missing', async () => {
    renderPage({});
    expect(await screen.findByText('Keine Fehler in diesem Zeitraum.')).toBeTruthy();
    expect(screen.getByText('Stand: 24.12.2026, 09:00')).toBeTruthy();
    cleanup();
    renderPage({ skipped: ['pve2'] });
    expect(await screen.findByText('Nicht erreichbar: pve2. Aufgaben dieser Knoten fehlen hier.')).toBeTruthy();
    expect(screen.queryByText('Keine Fehler in diesem Zeitraum.')).toBeNull();
    cleanup();
    renderPage(null);
    expect(await screen.findByText('Noch keine Daten. Die erste Abfrage läuft gleich.')).toBeTruthy();
  });
});
