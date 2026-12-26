// @vitest-environment jsdom
import type { EntityResponse } from '@rxf/contracts';
import type { ActionAccess, DataAccess } from '@rxf/web-sdk';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import FritzConfigForm from './config-form.tsx';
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
