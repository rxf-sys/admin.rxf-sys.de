// @vitest-environment jsdom
import type { EntityResponse } from '@rxf/contracts';
import type { ActionAccess, DataAccess, PageProps } from '@rxf/web-sdk';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import FritzConfigForm from './config-form.tsx';
import CallsPage from './pages/calls.tsx';
import InternetWidget from './widgets/internet.tsx';

afterEach(cleanup);

const NOW = Date.UTC(2026, 11, 26, 12);
const entity = (
  kind: EntityResponse['kind'],
  attrs: Record<string, unknown>,
  status: EntityResponse['status'] = 'ok',
  statusReason: string | null = null,
): EntityResponse => ({
  id: kind === 'Host' ? 1 : 2,
  instanceId: 'i',
  pluginId: 'fritzbox',
  kind,
  externalId: kind,
  name: kind === 'Host' ? 'FRITZ!Box 7590' : 'Internet',
  status,
  statusReason,
  lastSeen: NOW,
  attrs,
  updatedAt: NOW,
});

describe('FritzConfigForm', () => {
  it('needs address, user and password, and warns about the unencrypted mode', () => {
    const onChange = vi.fn();
    render(<FritzConfigForm value={null} onChange={onChange} locale="de" />);
    const type = (label: string, value: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    type('Adresse', '192.168.178.1');
    type('Benutzer', 'a:b');
    expect(screen.getByText(/Der Benutzer fehlt oder enthält/)).toBeTruthy();
    type('Benutzer', 'rxf-admin');
    type('Kennwort', 'kurz');
    expect(onChange.mock.calls.at(-1)?.[1]).toBe(false);
    type('Kennwort', ' mit Leerzeichen ');
    type('Verbindung', 'off');
    expect(screen.getByText(/Zertifikat nach jedem Neustart/)).toBeTruthy();
    expect(onChange.mock.calls.at(-1)).toEqual([
      { host: '192.168.178.1', username: 'rxf-admin', password: ' mit Leerzeichen ', tlsMode: 'off' },
      true,
    ]);
  });

  it('keeps the stored password when editing', () => {
    const onChange = vi.fn();
    const value = { host: 'fd00::1', username: 'rxf-admin', tlsMode: 'tofu' };
    render(<FritzConfigForm value={value} onChange={onChange} locale="en" />);
    expect(onChange.mock.calls.at(-1)).toEqual([value, true]);
    expect(screen.getByText('Leave empty to keep the stored password.')).toBeTruthy();
  });
});

describe('InternetWidget', () => {
  const actions: ActionAccess = {
    available: async () => [],
    run: async () => {
      throw new Error('there are no actions');
    },
  };
  const show = (entities: DataAccess['entities']) => {
    const data = { entities } as DataAccess;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <InternetWidget instanceId="i" size="M" data={data} actions={actions} locale="de" PageLink={() => null} />
      </QueryClientProvider>,
    );
  };
  const withAll =
    (...all: EntityResponse[]): DataAccess['entities'] =>
    async (_, kind) =>
      all.filter((e) => e.kind === kind);

  it('shows the connection with its line, and the box with its update', async () => {
    show(
      withAll(
        entity('Service', {
          connectedS: 3600,
          access: 'dsl',
          linkUp: true,
          downMbps: 318.557,
          upMbps: 51.805,
          marginDownDb: 8,
          marginUpDb: null,
        }),
        entity('Host', { firmware: '154.08.20', uptimeS: 86_400, update: '8.21' }),
      ),
    );
    expect(await screen.findByText('Verbunden')).toBeTruthy();
    expect(screen.getByText(/^DSL · seit 26\.12\.2026/)).toBeTruthy();
    expect(screen.getByText('↓ 318,6 · ↑ 51,8 Mbit/s · Störabstand ↓ 8 · ↑ – dB')).toBeTruthy();
    expect(screen.getByText(/^FRITZ!OS 154\.08\.20 · läuft seit 25\.12\.2026/)).toBeTruthy();
    expect(screen.getByText('Update auf 8.21 verfügbar')).toBeTruthy();
  });

  it('tells a lost connection from a box that does not make one', async () => {
    show(withAll(entity('Service', { linkUp: false }, 'crit', 'WAN_DOWN')));
    expect(await screen.findByText('Getrennt')).toBeTruthy();
    expect(screen.getByText('Die Leitung ist unterbrochen')).toBeTruthy();
    cleanup();
    show(withAll(entity('Service', {}, 'unknown', 'WAN_UNCONFIGURED')));
    expect(await screen.findByText('Diese FRITZ!Box stellt die Internetverbindung nicht selbst her.')).toBeTruthy();
    cleanup();
    show(withAll(entity('Service', {}, 'warn', 'WAN_CONNECTING')));
    expect(await screen.findByText('Verbindet …')).toBeTruthy();
  });

  it('explains missing data and failures', async () => {
    show(async () => []);
    expect(await screen.findByText('Noch keine Daten. Die erste Abfrage läuft gleich.')).toBeTruthy();
    cleanup();
    show(async () => {
      throw new Error('no');
    });
    expect(await screen.findByText('Die Daten konnten nicht geladen werden.')).toBeTruthy();
  });
});

describe('CallsPage', () => {
  const show = (query: DataAccess['query'], locale: 'de' | 'en' = 'de', hosts = [entity('Host', {})]) => {
    const data = { entities: async () => hosts, query } as unknown as DataAccess;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const props = { instanceId: 'i', data, locale, params: {} } as unknown as PageProps;
    render(
      <QueryClientProvider client={client}>
        <CallsPage {...props} />
      </QueryClientProvider>,
    );
  };
  const call = (type: string, name: string | null, number: string | null, minutes: number | null = null) => ({
    type,
    name,
    number,
    device: null,
    at: '2026-12-26T10:15',
    minutes,
  });
  const calls = [
    call('incoming', 'Praxis', '03023125001', 5),
    call('missed', null, null),
    call('outgoing', null, '03023125002'),
  ];
  const fails = (code: string) => async () => {
    throw Object.assign(new Error('no'), { code });
  };

  it('lists the calls in the time of the box and filters them', async () => {
    const query = vi.fn(async () => ({ calls }));
    show(query);
    expect(await screen.findByText('03023125001 · 26.12.2026, 10:15 · 5 min')).toBeTruthy();
    expect(screen.getByText('Nummer unterdrückt')).toBeTruthy();
    expect(screen.getByText('03023125002')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Anzeigen'), { target: { value: 'missed' } });
    expect(screen.getByText('1 von 3 Anrufen')).toBeTruthy();
    expect(screen.queryByText('Praxis')).toBeNull();
    expect(query).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledWith('i', 'box.calls', 1);
    fireEvent.click(screen.getByRole('button', { name: 'Neu laden' }));
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('says what is missing', async () => {
    show(fails('RIGHT_MISSING'));
    expect(await screen.findByText(/fehlt das Recht „Sprachnachrichten/)).toBeTruthy();
    cleanup();
    show(fails('FORBIDDEN'), 'en');
    expect(await screen.findByText('Only operators and admins see calls.')).toBeTruthy();
    cleanup();
    show(fails('SOAP_FAULT'));
    expect(await screen.findByText('Die FRITZ!Box hat nicht geantwortet (SOAP_FAULT).')).toBeTruthy();
    cleanup();
    show(async () => ({ calls: [] }));
    expect(await screen.findByText('Die Anrufliste ist leer.')).toBeTruthy();
    cleanup();
    show(async () => ({ calls }), 'de', []);
    expect(await screen.findByText(/Noch keine Daten/)).toBeTruthy();
  });
});
