// @vitest-environment jsdom
import type { EntityResponse } from '@rxf/contracts';
import type { ActionAccess, DataAccess, PluginConfig } from '@rxf/web-sdk';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import CloudflareConfigForm from './config-form.tsx';
import EdgeWidget from './widgets/edge.tsx';

afterEach(cleanup);

const ZONE = 'b'.repeat(32);
const entity = (
  id: number,
  kind: EntityResponse['kind'],
  externalId: string,
  name: string,
  status: EntityResponse['status'],
  statusReason: string | null,
  attrs: Record<string, unknown>,
): EntityResponse => ({
  id,
  instanceId: 'i',
  pluginId: 'cloudflare',
  kind,
  externalId,
  name,
  status,
  statusReason,
  lastSeen: 1,
  attrs,
  updatedAt: 1,
});

describe('CloudflareConfigForm', () => {
  it('requires a valid account id and the read token for new instances', () => {
    const onChange = vi.fn();
    render(<CloudflareConfigForm value={null} onChange={onChange} locale="de" />);
    const last = () => onChange.mock.calls.at(-1) as [PluginConfig, boolean];
    fireEvent.change(screen.getByLabelText('Account-ID'), { target: { value: 'nope' } });
    expect(screen.getByText('Die Account-ID hat 32 Zeichen (0–9, a–f).')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Account-ID'), { target: { value: 'A'.repeat(32) } });
    expect(last()[1]).toBe(false);
    fireEvent.change(screen.getByLabelText('API-Token (nur lesen)'), { target: { value: 'x'.repeat(40) } });
    fireEvent.change(screen.getByLabelText('Token für „Cache leeren“ (optional)'), {
      target: { value: 'p'.repeat(40) },
    });
    fireEvent.change(screen.getByLabelText('Zertifikate: warnen ab (Tage)'), { target: { value: '200' } });
    expect(screen.getByText('Zwischen 1 und 90 Tagen.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Zertifikate: warnen ab (Tage)'), { target: { value: '21' } });
    expect(last()).toEqual([
      { accountId: 'a'.repeat(32), apiToken: 'x'.repeat(40), actionToken: 'p'.repeat(40), certWarnDays: 21 },
      true,
    ]);
  });

  it('keeps stored tokens when editing', () => {
    const onChange = vi.fn();
    render(<CloudflareConfigForm value={{ accountId: 'a'.repeat(32) }} onChange={onChange} locale="de" />);
    expect(onChange.mock.calls.at(-1)).toEqual([{ accountId: 'a'.repeat(32) }, true]);
    expect(screen.getAllByText('Leer lassen, um das gespeicherte Token zu behalten.')).toHaveLength(1);
  });
});

describe('EdgeWidget', () => {
  it('shows tunnels, zone traffic, certificate state and the purge button', async () => {
    const runs: unknown[] = [];
    const actions: ActionAccess = {
      available: async () => [
        {
          id: 'zone.purge-everything',
          label: { de: 'Cache der Zone leeren', en: 'Purge' },
          description: null,
          risk: 'medium',
          role: 'operator',
          cutsAccess: false,
          target: 'Service',
          enabled: true,
        },
      ],
      run: async (instanceId, action, target) => {
        runs.push([action.id, target]);
        return {
          id: 'r',
          instanceId,
          actionId: action.id,
          entityId: target?.entityId ?? null,
          targetName: null,
          status: 'succeeded',
          progress: 100,
          errorCode: null,
          message: 'purge accepted',
          startedAt: 1,
          finishedAt: 2,
        };
      },
    };
    const data: DataAccess = {
      entities: async (_id, kind) =>
        kind === 'Certificate'
          ? [entity(3, 'Certificate', `cert/${ZONE}`, 'rxf-sys.de', 'warn', 'CERT_EXPIRING', { daysLeft: 10 })]
          : [
              entity(1, 'Service', 'tunnel/t', 'rxf-sys', 'ok', null, {
                kind: 'tunnel',
                state: 'healthy',
                connectors: 2,
                connections: 4,
              }),
              entity(2, 'Service', `zone/${ZONE}`, 'rxf-sys.de', 'ok', null, {
                kind: 'zone',
                state: 'active',
                requests: 12345,
                cacheHitPct: 61.5,
              }),
            ],
      links: async () => [],
      series: async () => [],
      query: async () => ({}),
      points: async () => ({ seriesId: 0, resolution: 'raw', stepMs: 1000, points: [] }),
    };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <EdgeWidget instanceId="i" size="L" data={data} actions={actions} locale="de" PageLink={() => null} />
      </QueryClientProvider>,
    );
    expect(await screen.findByText('Verbunden')).toBeTruthy();
    expect(screen.getByText('2 Connectors, 4 Verbindungen')).toBeTruthy();
    expect(
      await screen.findByText(/12\.345 Anfragen\/h, 61,5 % aus dem Cache · Zertifikat läuft in 10 Tagen ab/),
    ).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Cache der Zone leeren: rxf-sys.de' }));
    expect(await screen.findByText('Auftrag angenommen')).toBeTruthy();
    expect(runs).toEqual([['zone.purge-everything', { entityId: 2, name: 'rxf-sys.de' }]]);
  });
});
