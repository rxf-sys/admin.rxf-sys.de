// @vitest-environment jsdom
import type { EntityResponse } from '@rxf/contracts';
import type { ActionAccess, DataAccess, PluginConfig } from '@rxf/web-sdk';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import PbsConfigForm from './config-form.tsx';
import JobsPage from './pages/jobs.tsx';
import BackupsWidget from './widgets/backups.tsx';
import DatastoresWidget from './widgets/datastores.tsx';

afterEach(cleanup);

const noActions: ActionAccess = { available: async () => [], run: async () => null };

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
  pluginId: 'proxmox-backup-server',
  kind,
  externalId: `${kind}/${id}`,
  name,
  status,
  statusReason,
  lastSeen: 1,
  attrs,
  updatedAt: 1,
});

const access = (entities: Record<string, EntityResponse[]>): DataAccess => ({
  entities: async (_id, kind) => entities[kind ?? ''] ?? [],
  links: async () => [],
  series: async () => [],
  query: async () => ({}),
  points: async () => ({ seriesId: 0, resolution: 'raw', stepMs: 1000, points: [] }),
});

function renderWidget(Widget: typeof BackupsWidget, entities: Record<string, EntityResponse[]>) {
  const data = access(entities);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Widget instanceId="i" size="L" data={data} actions={noActions} locale="de" PageLink={() => null} />
    </QueryClientProvider>,
  );
}

describe('PbsConfigForm', () => {
  it('builds a config with the overdue threshold', () => {
    const onChange = vi.fn();
    render(<PbsConfigForm value={null} onChange={onChange} locale="de" />);
    const last = () => onChange.mock.calls.at(-1) as [PluginConfig, boolean];
    fireEvent.change(screen.getByLabelText('Host'), { target: { value: 'pbs.lan' } });
    fireEvent.change(screen.getByLabelText('Token-ID'), { target: { value: 'rxf-dashboard@pbs!monitor' } });
    fireEvent.change(screen.getByLabelText('Token-Secret'), { target: { value: 'x' } });
    fireEvent.change(screen.getByLabelText('Überfällig nach (Stunden)'), { target: { value: '0' } });
    expect(screen.getByText('Zwischen 1 und 2000 Stunden.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Überfällig nach (Stunden)'), { target: { value: '168' } });
    expect(last()).toEqual([
      { host: 'pbs.lan', tokenId: 'rxf-dashboard@pbs!monitor', tokenSecret: 'x', tlsMode: 'tofu', overdueHours: 168 },
      true,
    ]);
  });
});

describe('widgets', () => {
  it('puts overdue and never-saved groups first and says how old they are', async () => {
    renderWidget(BackupsWidget, {
      Backup: [
        entity(1, 'Backup', 'vm/101', 'ok', null, { store: 'main', ageHours: 3, comment: 'home-assistant' }),
        entity(2, 'Backup', 'ct/104', 'warn', 'BACKUP_OVERDUE', { store: 'main', ageHours: 30 }),
        entity(3, 'Backup', 'vm/300', 'crit', 'BACKUP_OVERDUE', { store: 'main', ageHours: 100 }),
        entity(4, 'Backup', 'host/pve', 'warn', 'BACKUP_NEVER', { store: 'main', ageHours: null }),
        entity(5, 'Backup', 'Verify main', 'crit', 'JOB_FAILED', { job: 'verify', store: 'main' }),
      ],
    });
    expect(await screen.findByText('3 von 4 Sicherungen überfällig')).toBeTruthy();
    const titles = screen.getAllByText(/^(home-assistant|ct\/104|vm\/300|host\/pve)$/).map((el) => el.textContent);
    expect(titles).toEqual(['vm/300', 'host/pve', 'ct/104', 'home-assistant']);
    expect(screen.getByText('vor 4 Tagen')).toBeTruthy();
    expect(screen.getByText('nie gesichert')).toBeTruthy();
    expect(screen.getByText('vor 3 h')).toBeTruthy();
  });

  it('says when all backups are current', async () => {
    renderWidget(BackupsWidget, { Backup: [entity(1, 'Backup', 'vm/1', 'ok', null, { ageHours: 1 })] });
    expect(await screen.findByText('Alle 1 Sicherungen sind aktuell.')).toBeTruthy();
  });

  it('shows the host and datastores with their forecast', async () => {
    renderWidget(DatastoresWidget, {
      Host: [
        entity(9, 'Host', 'pbs.lan', 'ok', null, { cpuPct: 12, memUsed: 6, memTotal: 8, diskUsed: 40, diskTotal: 100 }),
      ],
      StoragePool: [
        entity(1, 'StoragePool', 'main', 'warn', 'DATASTORE_FULL_SOON', {
          used: 500,
          total: 1000,
          fullAt: '2027-01-10T00:00:00.000Z',
        }),
        entity(2, 'StoragePool', 'broken', 'crit', 'DATASTORE_ERROR', {}),
      ],
    });
    expect(await screen.findByText('Backup-Server')).toBeTruthy();
    expect(screen.getByText('Bald voll')).toBeTruthy();
    expect(screen.getByText('Fehler')).toBeTruthy();
    expect(screen.getByText(/voll etwa am 10\.01\.2027/)).toBeTruthy();
    expect(screen.getByLabelText('CPU: 12 %')).toBeTruthy();
  });

  it('shows the empty state', async () => {
    renderWidget(DatastoresWidget, {});
    expect(await screen.findByText('Noch keine Daten. Die erste Abfrage läuft gleich.')).toBeTruthy();
  });
});

describe('jobs page', () => {
  const at = (hour: number) => new Date(2026, 11, 24, hour).getTime();
  const tasks = (attrs: Record<string, unknown>) => ({
    ...entity(9, 'Service', 'Tasks', 'ok', null, { days: 7, complete: true, more: false, failed: [], ...attrs }),
    externalId: 'tasks',
    lastSeen: at(9),
  });
  const renderPage = (entities: Record<string, EntityResponse[]>) =>
    render(
      <QueryClientProvider client={new QueryClient()}>
        <JobsPage
          instanceId="i"
          params={{}}
          data={access(entities)}
          actions={noActions}
          locale="de"
          PageLink={({ children }) => <a href="/">{children}</a>}
        />
      </QueryClientProvider>,
    );

  it('shows the last run of every job and leaves out the backups themselves', async () => {
    renderPage({
      Backup: [
        entity(1, 'Backup', 'vm/101', 'ok', null, { store: 'main', ageHours: 3 }),
        entity(2, 'Backup', 'Prune main', 'warn', 'JOB_FAILED', {
          job: 'prune',
          store: 'main',
          comment: 'nachts',
          state: 'failed',
          message: 'mount failed',
          schedule: 'daily',
          lastRun: at(3),
          nextRun: at(23),
        }),
        entity(3, 'Backup', 'GC main', 'ok', null, {
          job: 'gc',
          store: 'main',
          state: 'ok',
          lastRun: at(5),
          removedBytes: 5 * 1024 ** 3,
          pendingBytes: 0,
          dedupFactor: 8.4,
        }),
        entity(4, 'Backup', 'GC usb', 'ok', null, { job: 'gc', store: 'usb', state: 'never', removedBytes: 0 }),
      ],
      Service: [tasks({})],
    });
    expect(await screen.findByText('main · nachts')).toBeTruthy();
    expect(screen.getByText('mount failed')).toBeTruthy();
    expect(screen.getByText('Letzter Lauf: 24.12.2026, 03:00 · Nächster Lauf: 24.12.2026, 23:00')).toBeTruthy();
    expect(screen.getByText('Letzter Lauf: 24.12.2026, 05:00 · Kein Zeitplan')).toBeTruthy();
    expect(screen.getByText('5 GiB entfernt, 0 B zum Löschen vorgemerkt · Deduplizierung 8,4-fach')).toBeTruthy();
    expect(screen.getByText('Noch nie gelaufen')).toBeTruthy();
    expect(screen.getByText(/^Kein Verify-Job eingerichtet/)).toBeTruthy();
    expect(screen.getByText('Keine Fehler in diesem Zeitraum.')).toBeTruthy();
    expect(screen.getByText('Stand: 24.12.2026, 09:00')).toBeTruthy();
    expect(screen.queryByText('vm/101')).toBeNull();
  });

  it('names failed tasks, and never claims there are none when the token cannot see them all', async () => {
    renderPage({
      Service: [
        tasks({
          complete: false,
          more: true,
          failed: [
            { type: 'backup', id: 'main:vm/101', endedAt: at(2), result: 'failed', message: 'connection error' },
            { type: 'logrotate', id: null, endedAt: at(1), result: 'warning', message: null },
          ],
        }),
      ],
    });
    expect(await screen.findByText('Sicherung · main:vm/101')).toBeTruthy();
    expect(screen.getByText('connection error')).toBeTruthy();
    expect(screen.getByText('logrotate')).toBeTruthy();
    expect(screen.getByText('Mit Warnungen')).toBeTruthy();
    expect(screen.getByText('Angezeigt werden nur die neuesten.')).toBeTruthy();
    cleanup();
    renderPage({ Service: [tasks({ complete: false })] });
    expect(await screen.findByText(/^Das Token sieht nicht alle Aufgaben/)).toBeTruthy();
    expect(screen.queryByText('Keine Fehler in diesem Zeitraum.')).toBeNull();
    cleanup();
    renderPage({});
    expect(await screen.findByText('Noch keine Daten. Die erste Abfrage läuft gleich.')).toBeTruthy();
  });
});
