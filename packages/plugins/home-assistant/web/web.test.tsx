// @vitest-environment jsdom
import type { EntityResponse } from '@rxf/contracts';
import type { ActionAccess, DataAccess, PageLinkProps } from '@rxf/web-sdk';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import HomeAssistantConfigForm from './config-form.tsx';
import EntitiesPage from './pages/entities.tsx';
import { groupOf, stateOf } from './state.ts';
import EntitiesWidget from './widgets/entities.tsx';

afterEach(cleanup);

const NOW = Date.UTC(2026, 11, 26, 12);
let lastId = 0;
function entity(
  name: string,
  attrs: Record<string, unknown>,
  status: EntityResponse['status'] = 'ok',
  statusReason: string | null = null,
  kind: EntityResponse['kind'] = 'Service',
): EntityResponse {
  lastId += 1;
  const ids = { id: lastId, instanceId: 'i', pluginId: 'home-assistant', externalId: name };
  return { ...ids, kind, name, status, statusReason, lastSeen: NOW, attrs, updatedAt: NOW };
}
const home = (reason: string | null = null) =>
  entity('Home Assistant', { version: '2026.12.3' }, reason ? 'warn' : 'ok', reason, 'Host');

const actions: ActionAccess = {
  available: async () => [],
  run: async () => {
    throw new Error('there are no actions');
  },
};
const PageLink = ({ page, children }: PageLinkProps) => <a href={page}>{children}</a>;
const common = { instanceId: 'i', actions, locale: 'de', PageLink } as const;
const withData = (children: ReactNode) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}>{children}</QueryClientProvider>);
};
const dataOf = (...all: EntityResponse[]) =>
  ({ entities: async (_, kind) => all.filter((e) => e.kind === kind) }) as DataAccess;

describe('stateOf', () => {
  it.each([
    [{ domain: 'sensor', state: '21.456', value: 21.456, unit: '°C' }, '21,46 °C'],
    [{ domain: 'climate', state: 'heat', value: 20.5, unit: '°C' }, '20,5 °C'],
    [{ domain: 'climate', state: 'heat' }, 'Heizen'],
    [{ domain: 'binary_sensor', state: 'on', deviceClass: 'window' }, 'Offen'],
    [{ domain: 'binary_sensor', state: 'off', deviceClass: 'lock' }, 'Verriegelt'],
    [{ domain: 'binary_sensor', state: 'off', deviceClass: 'connectivity' }, 'Getrennt'],
    [{ domain: 'binary_sensor', state: 'on', deviceClass: 'battery' }, 'Batterie schwach'],
    [{ domain: 'binary_sensor', state: 'off', deviceClass: 'problem' }, 'In Ordnung'],
    [{ domain: 'binary_sensor', state: 'on', deviceClass: 'smoke' }, 'Erkannt'],
    [{ domain: 'binary_sensor', state: 'on' }, 'An'],
    [{ domain: 'update', state: 'on' }, 'Update verfügbar'],
    [{ domain: 'light', state: 'off' }, 'Aus'],
    [{ domain: 'sensor', state: 'home' }, 'home'],
    [{ domain: 'select', state: 'constructor' }, 'constructor'],
  ])('words %o as %s', (attrs, expected) => {
    expect(stateOf(entity('x', attrs), 'de')).toBe(expected);
  });

  it('puts the reason before the last state', () => {
    const lost = entity('x', { domain: 'light', state: 'on' }, 'unknown', 'NO_CONNECTION');
    expect(stateOf(lost, 'de')).toBe('Unbekannt');
    expect(stateOf(entity('x', { domain: 'light' }, 'warn', 'ENTITY_NOT_FOUND'), 'en')).toBe(
      'Not found in Home Assistant',
    );
  });

  it('formats times', () => {
    const attrs = { domain: 'sensor', deviceClass: 'timestamp', state: '2026-12-26T12:00:00+00:00' };
    expect(stateOf(entity('x', attrs), 'de')).toMatch(/^26\.12\.2026/);
  });
});

describe('widget and page', () => {
  it('shows what needs a look first and links to the rest', async () => {
    const many = Array.from({ length: 6 }, (_, i) =>
      entity(`Lampe ${i}`, { domain: 'light', state: 'on', since: NOW }),
    );
    const leak = entity('Keller', { domain: 'binary_sensor', state: 'on', deviceClass: 'moisture' }, 'crit', 'DANGER');
    withData(<EntitiesWidget {...common} size="M" data={dataOf(home(), ...many, leak)} />);
    expect(await screen.findByText('Alle 7 Geräte anzeigen')).toBeTruthy();
    expect(screen.getAllByRole('listitem')[0]?.textContent).toContain('KellerErkannt');
    expect(screen.getAllByRole('listitem')).toHaveLength(5);
    expect(screen.getByText('Home Assistant 2026.12.3')).toBeTruthy();
    expect(screen.getAllByText(/^seit 26\.12\.2026/).length).toBeGreaterThan(0);
  });

  it.each([
    ['NO_CONNECTION', /Keine Verbindung zu Home Assistant/],
    ['RECOVERY_MODE', /Wiederherstellungsmodus/],
    ['SAFE_MODE', /abgesicherten Modus/],
  ])('says so on %s', async (reason, message) => {
    withData(<EntitiesWidget {...common} size="L" data={dataOf(home(reason))} />);
    expect(await screen.findByText(message)).toBeTruthy();
  });

  it('groups the page by purpose', async () => {
    const all = [
      entity('Bad', { domain: 'climate', state: 'heat', value: 21, target: 22, unit: '°C' }),
      entity('Fenster', { domain: 'binary_sensor', state: 'off', deviceClass: 'window' }),
      entity('Akku', { domain: 'sensor', value: 12, unit: '%' }, 'warn', 'BATTERY_LOW'),
      entity('Musik', { domain: 'media_player', state: 'playing' }),
    ];
    withData(<EntitiesPage {...common} params={{}} data={dataOf(home(), ...all)} />);
    expect(await screen.findByText('Heizen · Soll 22 °C')).toBeTruthy();
    expect(screen.getAllByRole('heading').map((h) => h.textContent)).toEqual([
      'Klima',
      'Türen, Fenster und Sicherheit',
      'Sensoren',
      'Weitere',
    ]);
    expect(screen.getByText('Batterie schwach')).toBeTruthy();
    expect(groupOf(entity('x', { domain: 'switch' }))).toBe('switches');
  });

  it('explains missing data and failures', async () => {
    withData(<EntitiesWidget {...common} size="M" data={dataOf()} />);
    expect(await screen.findByText(/^Noch keine Daten/)).toBeTruthy();
    cleanup();
    const broken = {
      entities: async () => {
        throw new Error('no');
      },
    } as unknown as DataAccess;
    withData(<EntitiesWidget {...common} size="M" data={broken} />);
    expect(await screen.findByText('Die Daten konnten nicht geladen werden.')).toBeTruthy();
  });
});

describe('form', () => {
  const type = (label: RegExp | string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  const stored = { url: 'http://ha.test:8123', entities: ['light.gone'] };
  const options = [
    { value: 'light.desk', label: 'Schreibtisch' },
    { value: 'sensor.temp', label: 'Wohnzimmer' },
  ];

  it('needs address and token first, and leaves the choice for later', () => {
    const onChange = vi.fn();
    render(<HomeAssistantConfigForm value={null} onChange={onChange} locale="de" />);
    expect(screen.getByText(/Speichere zuerst/)).toBeTruthy();
    type('Adresse', 'http://ha.test:8123/lovelace');
    expect(screen.getByText(/ohne Pfad/)).toBeTruthy();
    type('Adresse', 'http://ha.test:8123/');
    expect(screen.getByText(/unverschlüsselt/)).toBeTruthy();
    expect(onChange.mock.calls.at(-1)?.[1]).toBe(false);
    type('Zugangstoken', ' token-0123456789-0123456789 ');
    expect(onChange.mock.calls.at(-1)).toEqual([
      { url: 'http://ha.test:8123', token: 'token-0123456789-0123456789', entities: [] },
      true,
    ]);
  });

  it('chooses from the list, keeps a stored entity that is gone, and takes ids', async () => {
    const onChange = vi.fn();
    const chosen = () => onChange.mock.calls.at(-1)?.[0].entities;
    render(
      <HomeAssistantConfigForm value={stored} onChange={onChange} locale="de" loadOptions={async () => options} />,
    );
    expect(screen.queryByLabelText(/Schreibtisch/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Liste aus Home Assistant/ }));
    fireEvent.click(await screen.findByLabelText(/Schreibtisch/));
    expect(chosen()).toEqual(['light.gone', 'light.desk']);
    fireEvent.click(screen.getByLabelText('light.gone'));
    expect(chosen()).toEqual(['light.desk']);
    type(/Suchen/, 'WOHN');
    expect(screen.queryByLabelText(/Schreibtisch/)).toBeNull();
    type(/Suchen/, 'sensor.hidden');
    fireEvent.click(screen.getByRole('button', { name: 'sensor.hidden hinzufügen' }));
    expect(chosen()).toEqual(['light.desk', 'sensor.hidden']);
    type(/Suchen/, '');
    fireEvent.click(screen.getByLabelText('Nur ausgewählte'));
    expect(screen.queryByLabelText(/Wohnzimmer/)).toBeNull();
    expect(screen.getByText('2 von höchstens 200 ausgewählt')).toBeTruthy();
    type(/Suchen/, 'nichts');
    expect(screen.getByText('Nichts gefunden.')).toBeTruthy();
  });

  it('still takes ids when the list fails, and stops at the limit', async () => {
    const onChange = vi.fn();
    const failing = async () => {
      throw new Error('no');
    };
    const entities = Array.from({ length: 199 }, (_, i) => `light.l${i}`);
    render(
      <HomeAssistantConfigForm value={{ ...stored, entities }} onChange={onChange} locale="de" loadOptions={failing} />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Liste aus Home Assistant/ }));
    expect(await screen.findByText(/Die Liste konnte nicht geladen werden/)).toBeTruthy();
    expect(screen.getByText('99 weitere. Grenze die Suche ein.')).toBeTruthy();
    type(/Suchen/, 'sensor.a');
    fireEvent.click(screen.getByRole('button', { name: 'sensor.a hinzufügen' }));
    type(/Suchen/, 'sensor.b_');
    expect(screen.queryByRole('button', { name: /hinzufügen/ })).toBeNull();
    type(/Suchen/, 'sensor.b');
    expect(screen.queryByRole('button', { name: /hinzufügen/ })).toBeNull();
  });
});
