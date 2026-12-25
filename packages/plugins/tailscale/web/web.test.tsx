// @vitest-environment jsdom
import type { EntityResponse } from '@rxf/contracts';
import type { ActionAccess, DataAccess, PluginConfig } from '@rxf/web-sdk';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import TailscaleConfigForm from './config-form.tsx';
import DevicesWidget from './widgets/devices.tsx';

afterEach(cleanup);

let lastId = 0;
const device = (
  name: string,
  attrs: Record<string, unknown>,
  status: EntityResponse['status'] = 'ok',
  statusReason: string | null = null,
): EntityResponse => {
  lastId += 1;
  return {
    id: lastId,
    instanceId: 'i',
    pluginId: 'tailscale',
    kind: 'Client',
    externalId: name,
    name,
    status,
    statusReason,
    lastSeen: 1,
    attrs: { os: 'linux', version: '1.92.3', online: true, keyDaysLeft: null, ...attrs },
    updatedAt: 1,
  };
};

describe('TailscaleConfigForm', () => {
  it('needs id and secret for a new instance and checks the important devices', () => {
    const onChange = vi.fn();
    render(<TailscaleConfigForm value={null} onChange={onChange} locale="de" />);
    const last = () => onChange.mock.calls.at(-1) as [PluginConfig, boolean];
    const type = (label: string, value: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    type('Client-ID', 'kClientCNTRL');
    expect(last()[1]).toBe(false);
    expect(screen.getByText('Das Client-Secret fehlt oder ist zu kurz.')).toBeTruthy();
    type('Client-Secret', 's'.repeat(30));
    type('Wichtige Geräte (eines je Zeile)', 'nas\nzwei wörter');
    expect(screen.getByText('„zwei wörter“ ist kein gültiger Name oder Tag.')).toBeTruthy();
    type('Wichtige Geräte (eines je Zeile)', 'nas\n tag:server, nas\n');
    expect(last()).toEqual([
      { clientId: 'kClientCNTRL', clientSecret: 's'.repeat(30), watched: ['nas', 'tag:server'] },
      true,
    ]);
  });

  it('keeps the stored secret when editing', () => {
    const onChange = vi.fn();
    render(
      <TailscaleConfigForm value={{ clientId: 'kClientCNTRL', watched: ['nas'] }} onChange={onChange} locale="de" />,
    );
    expect(onChange.mock.calls.at(-1)).toEqual([{ clientId: 'kClientCNTRL', watched: ['nas'] }, true]);
    expect(screen.getByText('Leer lassen, um das gespeicherte Secret zu behalten.')).toBeTruthy();
  });
});

describe('DevicesWidget', () => {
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
        <DevicesWidget instanceId="i" size="M" data={data} actions={actions} locale="de" PageLink={() => null} />
      </QueryClientProvider>,
    );
  };

  it('puts problems first and says what is wrong', async () => {
    show(async () => [
      device('attic', { online: false, lastSeenAt: Date.UTC(2026, 5, 1, 12), keyDaysLeft: -3 }),
      device('nas', { updateAvailable: true, keyDaysLeft: 14 }),
      device('friend', { external: true, online: null, os: null, version: null }),
      device('laptop', { keyDaysLeft: 0 }, 'warn', 'KEY_ENDING'),
      device('tablet', { keyDaysLeft: 5 }, 'warn', 'NOT_AUTHORIZED'),
      device('vault', { online: false }, 'crit', 'TAILNET_LOCK'),
      device('tag:server', { missing: true, online: undefined }, 'crit', 'WATCHED_MISSING'),
    ]);
    expect(await screen.findByText('3 von 6 Geräten online · Updates verfügbar: 1')).toBeTruthy();
    const rows = screen.getAllByRole('listitem').map((row) => row.textContent);
    expect(rows).toEqual([
      'Fehlttag:serverKein Gerät mit diesem Namen oder Tag: umbenannt, entfernt oder vertippt',
      'OfflinevaultProblem mit Tailnet Lock · linux · 1.92.3',
      'OnlinelaptopSchlüssel läuft heute ab · linux · 1.92.3',
      'Onlinetabletwartet auf Freigabe · Schlüssel läuft in 5 Tagen ab · linux · 1.92.3',
      'Onlinenaslinux · 1.92.3 · Update verfügbar',
      expect.stringMatching(/^OfflineatticSchlüssel abgelaufen · linux · 1\.92\.3 · zuletzt 01\.06\.2026/),
      'Unbekanntfriendgeteilt von außen',
    ]);
  });

  it('says so when there is nothing yet or loading failed', async () => {
    show(async () => []);
    expect(await screen.findByText('Noch keine Daten. Die erste Abfrage läuft gleich.')).toBeTruthy();
    cleanup();
    show(async () => {
      throw new Error('offline');
    });
    expect(await screen.findByText('Die Daten konnten nicht geladen werden.')).toBeTruthy();
  });
});
