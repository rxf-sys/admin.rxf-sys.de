// @vitest-environment jsdom
import type { ActionSummary, EntityResponse } from '@rxf/contracts';
import type { ActionAccess, DataAccess, PageLinkProps, PageProps, PluginConfig } from '@rxf/web-sdk';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import UnifiConfigForm from './config-form.tsx';
import plugin from './index.ts';
import ClientsPage from './pages/clients.tsx';
import DevicePage from './pages/device.tsx';
import DevicesWidget from './widgets/devices.tsx';

afterEach(cleanup);

const PageLink = ({ page, params, children }: PageLinkProps) => (
  <a href={`#${page}?${params?.externalId ?? ''}`}>{children}</a>
);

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
      <DevicesWidget instanceId="i" size="L" data={data} actions={actions} locale={locale} PageLink={PageLink} />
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
          PageLink={PageLink}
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

describe('pages', () => {
  const noActions: ActionAccess = { available: async () => [], run: async () => null };

  function renderPage(
    Page: (props: PageProps) => React.ReactNode,
    entities: Record<string, EntityResponse[]>,
    options: { params?: Record<string, string>; query?: DataAccess['query']; locale?: 'de' | 'en' } = {},
  ) {
    const query = vi.fn(options.query ?? (async () => ({})));
    const data: DataAccess = {
      entities: async (_id, kind) => entities[kind ?? ''] ?? [],
      links: async () => [],
      series: async () => [],
      query,
      points: async () => ({ seriesId: 0, resolution: 'raw', stepMs: 1000, points: [] }),
    };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Page
          instanceId="i"
          params={options.params ?? {}}
          data={data}
          actions={noActions}
          locale={options.locale ?? 'de'}
          PageLink={PageLink}
        />
      </QueryClientProvider>,
    );
    return query;
  }

  const gateway = entity(1, 'NetworkDevice', 'Gateway', 'ok', null, {
    role: 'gateway',
    model: 'UCG Ultra',
    state: 'ONLINE',
    deviceId: 'gw',
    ip: null,
    firmware: '4.1.13',
    uptimeS: 0,
    clients: 1,
    uplinkId: null,
    ports: [
      { idx: 1, state: 'up', connector: 'RJ45', speedMbps: 2500, maxSpeedMbps: 2500, poe: 'on' },
      { idx: 2, state: 'down', connector: 'RJ45', speedMbps: null, maxSpeedMbps: 1000, poe: 'disabled' },
      { idx: 3, state: 'up', connector: null, speedMbps: null, maxSpeedMbps: null, poe: null },
    ],
    radios: [],
  });
  const ap = entity(2, 'NetworkDevice', 'AP Flur', 'ok', null, {
    role: 'ap',
    state: 'ONLINE',
    deviceId: 'ap',
    ip: '192.168.2.3',
    firmwareUpdatable: true,
    uplinkId: 'gw',
    ports: [],
    radios: [
      { ghz: 2.4, standard: '802.11ax', channel: 6, widthMhz: 20 },
      { ghz: 5, standard: null, channel: null, widthMhz: null },
    ],
  });
  const off = entity(3, 'NetworkDevice', 'Keller', 'crit', 'DEVICE_OFFLINE', { role: 'switch', state: 'OFFLINE' });
  const network = { NetworkDevice: [gateway, ap, off] };

  it('registers a page per device and one for the clients', () => {
    expect(plugin.pages?.map((page) => [page.path, page.title?.de])).toEqual([
      ['devices/$externalId', undefined],
      ['clients', 'Clients'],
    ]);
  });

  it('shows the ports of a device with speed and PoE in words', async () => {
    renderPage(DevicePage, network, { params: { externalId: gateway.externalId } });
    expect(await screen.findByRole('heading', { level: 1, name: 'Gateway' })).toBeTruthy();
    expect(screen.getByText(/^Gateway · UCG Ultra · Firmware 4\.1\.13 · Läuft seit .* · 1 Clients/)).toBeTruthy();
    expect(screen.getByText('2 von 3 Ports verbunden')).toBeTruthy();
    const rows = screen.getAllByRole('row').map((row) => [...row.children].map((cell) => cell.textContent));
    expect(rows).toEqual([
      ['Port', 'Verbindung', 'PoE'],
      ['1 · RJ45', '2,5 Gbit/s', 'Liefert Strom'],
      ['2 · RJ45', 'Frei', 'Aus'],
      ['3', 'Verbunden', '–'],
    ]);
    expect(screen.queryByText('Funk')).toBeNull();
  });

  it('shows radios and what the device is connected to', async () => {
    renderPage(DevicePage, network, { params: { externalId: ap.externalId }, locale: 'en' });
    expect((await screen.findByRole('link', { name: 'Gateway' })).getAttribute('href')).toBe(
      `#devices/$externalId?${gateway.externalId}`,
    );
    expect(screen.getByText('2.4 GHz').nextSibling?.textContent).toBe('802.11ax · Channel 6 · 20 MHz wide');
    expect(screen.getByText('This device reports no ports.')).toBeTruthy();
    expect(screen.getByText('Firmware update available')).toBeTruthy();
  });

  it('says that ports are unknown while a device is offline, and when a device is gone', async () => {
    renderPage(DevicePage, network, { params: { externalId: off.externalId } });
    expect(await screen.findByText(/^Ports und Funk sind gerade nicht bekannt/)).toBeTruthy();
    cleanup();
    renderPage(DevicePage, network, { params: { externalId: 'mac/none' } });
    expect(await screen.findByRole('heading', { level: 1, name: 'Gerät nicht gefunden' })).toBeTruthy();
  });

  const site = entity(9, 'Service', 'Default', 'ok', null, { kind: 'site', clients: 3 });
  const nothing = { ip: null, guest: false, connectedAt: null, deviceId: null };
  const list = {
    total: 3,
    clients: [
      { ...nothing, name: null, type: 'vpn' },
      { ...nothing, name: 'Laptop', ip: '192.168.2.50', type: 'wireless', guest: true, deviceId: 'ap' },
      { ...nothing, name: 'Drucker', ip: '192.168.2.60', type: 'wired', deviceId: 'gw', connectedAt: 0 },
    ],
  };
  const names = () => screen.getAllByRole('listitem').map((item) => item.firstChild?.textContent);

  it('lists clients once, and filters by name, address and device without asking again', async () => {
    const query = renderPage(ClientsPage, { ...network, Service: [site] }, { query: async () => list });
    expect(await screen.findByText('3 von 3 Clients')).toBeTruthy();
    expect(names()).toEqual(['Drucker', 'Laptop', 'Ohne Namen']);
    expect(screen.getByText('192.168.2.50 · WLAN · Gast · AP Flur')).toBeTruthy();
    expect(screen.getByText(/^192\.168\.2\.60 · Kabel · Gateway · verbunden seit /)).toBeTruthy();
    const search = screen.getByLabelText('Suche nach Name oder IP');
    fireEvent.change(search, { target: { value: ' LAP' } });
    expect(names()).toEqual(['Laptop']);
    fireEvent.change(search, { target: { value: '2.60' } });
    expect(names()).toEqual(['Drucker']);
    fireEvent.change(screen.getByLabelText('Gerät'), { target: { value: 'ap' } });
    expect(screen.getByText('Kein Client passt zur Auswahl.')).toBeTruthy();
    expect(query.mock.calls).toEqual([['i', 'site.clients', 9]]);
    fireEvent.click(screen.getByRole('button', { name: 'Neu laden' }));
    await vi.waitFor(() => expect(query).toHaveBeenCalledTimes(2));
  });

  it('tells viewers why there is no list, and others why it failed', async () => {
    const fail = (code: string) => async () => {
      throw Object.assign(new Error('x'), { code });
    };
    renderPage(ClientsPage, { ...network, Service: [site] }, { query: fail('FORBIDDEN') });
    expect(await screen.findByText('Namen und Adressen der Clients sehen nur Operatoren und Admins.')).toBeTruthy();
    cleanup();
    renderPage(ClientsPage, { ...network, Service: [site] }, { query: fail('HTTP_TIMEOUT') });
    expect(await screen.findByText('Die UniFi-Konsole hat nicht rechtzeitig geantwortet.')).toBeTruthy();
    cleanup();
    const failing = renderPage(ClientsPage, { ...network, Service: [site] }, { query: fail('HTTP_STATUS') });
    expect(await screen.findByText('Abruf fehlgeschlagen (HTTP_STATUS).')).toBeTruthy();
    // Coming back to the tab must not ask the console again: each time is an entry in the audit log.
    fireEvent(window, new Event('visibilitychange'));
    fireEvent(window, new Event('online'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(failing).toHaveBeenCalledTimes(1);
  });

  it('handles an empty network and a site that is not known yet', async () => {
    renderPage(ClientsPage, { Service: [site] }, { query: async () => ({ total: 0, clients: [] }) });
    expect(await screen.findByText('Gerade ist kein Client verbunden.')).toBeTruthy();
    cleanup();
    const query = renderPage(ClientsPage, {});
    expect(await screen.findByText('Noch keine Daten. Die erste Abfrage läuft gleich.')).toBeTruthy();
    expect(query).not.toHaveBeenCalled();
  });
});
