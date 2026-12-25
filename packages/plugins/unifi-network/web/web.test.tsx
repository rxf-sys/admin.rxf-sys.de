// @vitest-environment jsdom
import type { ActionSummary, EntityResponse } from '@rxf/contracts';
import type { ActionAccess, DataAccess, PluginConfig } from '@rxf/web-sdk';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import UnifiConfigForm from './config-form.tsx';
import DevicesWidget from './widgets/devices.tsx';

afterEach(cleanup);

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
  pluginId: 'unifi-network',
  kind,
  externalId: `${kind}/${id}`,
  name,
  status,
  statusReason,
  lastSeen: 1,
  attrs,
  updatedAt: 1,
});

const summary = (id: string, label: string, risk: 'medium' | 'high'): ActionSummary => ({
  id,
  label: { de: label, en: `${label} (en)` },
  description: null,
  risk,
  role: risk === 'high' ? 'admin' : 'operator',
  cutsAccess: risk === 'high',
  target: 'NetworkDevice',
  enabled: true,
});

const devices = [
  entity(1, 'NetworkDevice', 'AP Flur', 'ok', null, {
    role: 'ap',
    model: 'U7 Pro',
    state: 'ONLINE',
    cpuPct: 3,
    memPct: 41.4,
    clients: 2,
    firmwareUpdatable: true,
  }),
  entity(2, 'NetworkDevice', 'Gateway', 'ok', null, {
    role: 'gateway',
    model: 'UCG Ultra',
    state: 'ONLINE',
    clients: 1,
  }),
  entity(3, 'NetworkDevice', 'Keller', 'crit', 'DEVICE_OFFLINE', { role: 'switch', state: 'OFFLINE' }),
  entity(4, 'NetworkDevice', 'Neu', 'warn', 'DEVICE_BUSY', { role: 'weird', state: 'ADOPTING' }),
  entity(5, 'NetworkDevice', 'Wackel', 'warn', 'DEVICE_INTERRUPTED', { role: 'ap', state: 'CONNECTION_INTERRUPTED' }),
  entity(6, 'NetworkDevice', 'Rätsel', 'unknown', 'DEVICE_UNKNOWN', { state: 'X' }),
];

function renderWidget(entities: Record<string, EntityResponse[]>, actions: ActionAccess, locale: 'de' | 'en' = 'de') {
  const data: DataAccess = {
    entities: async (_id, kind) => entities[kind ?? ''] ?? [],
    links: async () => [],
    series: async () => [],
    query: async () => ({}),
    points: async () => ({ seriesId: 0, resolution: 'raw', stepMs: 1000, points: [] }),
  };
  render(
    <QueryClientProvider client={new QueryClient()}>
      <DevicesWidget instanceId="i" size="L" data={data} actions={actions} locale={locale} PageLink={() => null} />
    </QueryClientProvider>,
  );
}

describe('UnifiConfigForm', () => {
  function renderForm(value: PluginConfig | null) {
    const onChange = vi.fn();
    render(<UnifiConfigForm value={value} onChange={onChange} locale="de" />);
    return () => onChange.mock.calls.at(-1) as [PluginConfig, boolean];
  }

  it('builds a config and requires the key for new instances', () => {
    const last = renderForm(null);
    expect(last()[1]).toBe(false);
    fireEvent.change(screen.getByLabelText('Konsole'), { target: { value: '-bad' } });
    expect(screen.getByText('Bitte eine IP-Adresse oder einen Hostnamen angeben.')).toBeTruthy();
    expect(screen.getByText('Der API-Key fehlt oder ist zu kurz.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Konsole'), { target: { value: '192.168.2.1' } });
    fireEvent.change(screen.getByLabelText('API-Key'), { target: { value: 'abcdefghijklmnop' } });
    expect(last()).toEqual([{ host: '192.168.2.1', apiKey: 'abcdefghijklmnop', tlsMode: 'tofu' }, true]);

    fireEvent.change(screen.getByLabelText('Port'), { target: { value: '99999' } });
    expect(screen.getByText('Port zwischen 1 und 65535.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Port'), { target: { value: '8443' } });
    fireEvent.change(screen.getByLabelText('Site (optional)'), { target: { value: ' Home ' } });
    fireEvent.change(screen.getByLabelText('Zertifikat'), { target: { value: 'system' } });
    expect(last()).toEqual([
      { host: '192.168.2.1', port: 8443, apiKey: 'abcdefghijklmnop', site: 'Home', tlsMode: 'system' },
      true,
    ]);
  });

  it('keeps the stored key when editing', () => {
    const last = renderForm({ host: 'unifi.lan', port: 443, site: 'default', tlsMode: 'system' });
    expect(screen.getByText('Leer lassen, um den gespeicherten Key zu behalten.')).toBeTruthy();
    expect(last()).toEqual([{ host: 'unifi.lan', port: 443, site: 'default', tlsMode: 'system' }, true]);
  });
});

describe('DevicesWidget', () => {
  it('lists gateway first, then switches and access points, with state in words and the site summary', async () => {
    renderWidget(
      {
        NetworkDevice: devices,
        Service: [entity(9, 'Service', 'Default', 'ok', null, { kind: 'site', clients: 3, wired: 1, wireless: 2 })],
      },
      { available: async () => [], run: async () => null },
    );
    expect(await screen.findByText('2 von 6 Geräten online, 3 Clients')).toBeTruthy();
    expect(await screen.findByText('1 per Kabel, 2 per WLAN')).toBeTruthy();
    const names = screen.getAllByText(/^(AP Flur|Gateway|Keller|Neu|Wackel|Rätsel)$/).map((el) => el.textContent);
    expect(names).toEqual(['Gateway', 'Keller', 'AP Flur', 'Wackel', 'Neu', 'Rätsel']);
    expect(screen.getByText('Access Point · U7 Pro · 2 Clients')).toBeTruthy();
    expect(screen.getByText('Firmware-Update verfügbar')).toBeTruthy();
    expect(screen.getByText('Offline')).toBeTruthy();
    expect(screen.getByText('Wird vorbereitet')).toBeTruthy();
    expect(screen.getByText('Verbindung unterbrochen')).toBeTruthy();
    expect(screen.getByText('Unbekannt')).toBeTruthy();
    expect(screen.getByLabelText('RAM: 41 %')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows the empty and error states', async () => {
    renderWidget({}, { available: async () => [], run: async () => null });
    expect(await screen.findByText('Noch keine Daten. Die erste Abfrage läuft gleich.')).toBeTruthy();
    cleanup();
    const data: DataAccess = {
      entities: async () => {
        throw new Error('down');
      },
      links: async () => [],
      series: async () => [],
      query: async () => ({}),
      points: async () => ({ seriesId: 0, resolution: 'raw', stepMs: 1000, points: [] }),
    };
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <DevicesWidget
          instanceId="i"
          size="L"
          data={data}
          actions={{ available: async () => [], run: async () => null }}
          locale="en"
          PageLink={() => null}
        />
      </QueryClientProvider>,
    );
    expect(await screen.findByText('The data could not be loaded.')).toBeTruthy();
  });

  it('offers the restart that fits each online device and shows the outcome', async () => {
    const runs: unknown[] = [];
    const actions: ActionAccess = {
      available: async () => [
        summary('device.restart', 'Neu starten', 'medium'),
        summary('gateway.restart', 'Gateway neu starten', 'high'),
      ],
      run: async (instanceId, action, target) => {
        runs.push([action.id, target]);
        if (action.id === 'device.restart') throw new Error('network');
        return {
          id: 'r',
          instanceId,
          actionId: action.id,
          entityId: target?.entityId ?? null,
          targetName: target?.name ?? null,
          status: 'succeeded',
          progress: 100,
          errorCode: null,
          message: null,
          startedAt: 1,
          finishedAt: 2,
        };
      },
    };
    renderWidget({ NetworkDevice: devices }, actions);
    fireEvent.click(await screen.findByRole('button', { name: 'Gateway neu starten: Gateway' }));
    expect(await screen.findByText('Neustart angenommen')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Neu starten: Gateway' })).toBeNull();
    expect(screen.queryByRole('button', { name: /: Keller$/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Neu starten: AP Flur' }));
    expect(await screen.findByText('Fehlgeschlagen')).toBeTruthy();
    expect(runs).toEqual([
      ['gateway.restart', { entityId: 2, name: 'Gateway' }],
      ['device.restart', { entityId: 1, name: 'AP Flur' }],
    ]);
  });

  it('labels actions in the viewer language and reports failure codes', async () => {
    const actions: ActionAccess = {
      available: async () => [summary('device.restart', 'Neu starten', 'medium')],
      run: async (instanceId, action) => ({
        id: 'r',
        instanceId,
        actionId: action.id,
        entityId: 1,
        targetName: 'AP Flur',
        status: 'failed',
        progress: 100,
        errorCode: 'DEVICE_OFFLINE',
        message: null,
        startedAt: 1,
        finishedAt: 2,
      }),
    };
    renderWidget({ NetworkDevice: [devices[0] as EntityResponse] }, actions, 'en');
    fireEvent.click(await screen.findByRole('button', { name: 'Neu starten (en): AP Flur' }));
    expect(await screen.findByText('Failed (DEVICE_OFFLINE)')).toBeTruthy();
  });
});
