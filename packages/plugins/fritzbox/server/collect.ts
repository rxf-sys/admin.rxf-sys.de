import type { CollectResult, EntityInput, MetricInput } from '@rxf/sdk';
import { type Ctx, FritzError, openSession, type Read } from './api.ts';

type Session = ReturnType<typeof openSession>;

/** Text of the box for people: no control or invisible characters, and short; null when nothing is left. */
const clean = (value: string | undefined, max: number) => value?.replace(/\p{C}/gu, '').trim().slice(0, max) || null;

/** A century in seconds; more is nonsense. */
const MAX_UPTIME_S = 100 * 365 * 86_400;

/** A whole number from an answer, or null. */
function numberOf(value: string | undefined, max: number, min = 0): number | null {
  if (!value || !/^-?\d{1,15}$/.test(value)) return null;
  const parsed = Number(value);
  return parsed >= min && parsed <= max ? parsed : null;
}

/** An answer not every box has; null when this one does not, or keeps it to itself. */
async function optional(read: Session, what: Read): Promise<Record<string, string> | null> {
  try {
    return await read(what);
  } catch (error) {
    if (error instanceof FritzError && !error.code.startsWith('AUTH_')) return null;
    throw error;
  }
}

/** PPPoE lines are served by `WANPPPConnection`, all others by `WANIPConnection`. */
export async function readConnection(read: Session): Promise<Record<string, string>> {
  const route = (await read('route')).NewDefaultConnectionService ?? '';
  return read(/(?:^|\.)WANPPPConnection(?:\.|$)/.test(route) ? 'wanPpp' : 'wanIp');
}

const states = new Map<string | undefined, [EntityInput['status'], string | undefined]>(
  Object.entries({
    Connected: ['ok', undefined],
    Connecting: ['warn', 'WAN_CONNECTING'],
    Authenticating: ['warn', 'WAN_CONNECTING'],
    PendingDisconnect: ['warn', 'WAN_CONNECTING'],
    Disconnecting: ['warn', 'WAN_CONNECTING'],
    Disconnected: ['crit', 'WAN_DOWN'],
    // The box does not make the connection itself, e.g. as a client or behind another router.
    Unconfigured: ['unknown', 'WAN_UNCONFIGURED'],
  }),
);

const ACCESS = new Map<string | undefined, string>(
  Object.entries({
    DSL: 'dsl',
    Ethernet: 'ethernet',
    'X_AVM-DE_Fiber': 'fiber',
    'X_AVM-DE_Cable': 'cable',
    'X_AVM-DE_LTE': 'mobile',
    'X_AVM-DE_UMTS': 'mobile',
    X_AVMDE_UMTS: 'mobile',
  }),
);

const MAX_BITS = 1_000_000_000_000;
const MBIT = 1_000_000;

/** State of the connection and speed of the line. The public address stays out: every role may read entities. */
export async function collectInternet(ctx: Ctx): Promise<CollectResult> {
  const read = openSession(ctx);
  const wan = await readConnection(read);
  const link = await optional(read, 'link');
  const access = ACCESS.get(link?.NewWANAccessType) ?? null;
  const dsl = access === 'dsl' ? await optional(read, 'dsl') : null;

  const [status, reason] = states.get(wan.NewConnectionStatus) ?? ['unknown', 'WAN_UNKNOWN'];
  const connected = status === 'ok';
  const down = numberOf(link?.NewLayer1DownstreamMaxBitRate, MAX_BITS);
  const up = numberOf(link?.NewLayer1UpstreamMaxBitRate, MAX_BITS);
  // Tenths of a decibel.
  const marginDown = numberOf(dsl?.NewDownstreamNoiseMargin, 1_000, -1_000);
  const marginUp = numberOf(dsl?.NewUpstreamNoiseMargin, 1_000, -1_000);
  const line = {
    'fritzbox.line_down_mbps': down === null ? null : down / MBIT,
    'fritzbox.line_up_mbps': up === null ? null : up / MBIT,
    'fritzbox.noise_margin_down_db': marginDown === null ? null : marginDown / 10,
    'fritzbox.noise_margin_up_db': marginUp === null ? null : marginUp / 10,
  };

  const ref = { kind: 'Service' as const, externalId: 'wan' };
  const ts = ctx.now();
  const metrics: MetricInput[] = Object.entries(line).flatMap(([name, value]) =>
    value === null ? [] : [{ entity: ref, name, unit: name.endsWith('_db') ? 'dB' : 'Mbit/s', value, ts }],
  );
  const attrs = {
    connectedS: connected ? numberOf(wan.NewUptime, MAX_UPTIME_S) : null,
    access,
    linkUp: link?.NewPhysicalLinkStatus === undefined ? null : link.NewPhysicalLinkStatus === 'Up',
    downMbps: line['fritzbox.line_down_mbps'],
    upMbps: line['fritzbox.line_up_mbps'],
    marginDownDb: line['fritzbox.noise_margin_down_db'],
    marginUpDb: line['fritzbox.noise_margin_up_db'],
  };
  return {
    entities: [{ ...ref, name: 'Internet', status, ...(reason ? { statusReason: reason } : {}), attrs }],
    metrics,
  };
}

/** Model, firmware and uptime. `GetInfo` also carries the event log and the serial number, which go nowhere. */
export async function collectBox(ctx: Ctx): Promise<CollectResult> {
  const read = openSession(ctx);
  const info = await read('box');
  const update = await optional(read, 'update');
  const model = clean(info.NewModelName, 100);
  return {
    entities: [
      {
        kind: 'Host',
        externalId: 'box',
        name: model ?? 'FRITZ!Box',
        status: 'ok',
        attrs: {
          model,
          firmware: clean(info.NewSoftwareVersion, 40),
          uptimeS: numberOf(info.NewUpTime, MAX_UPTIME_S),
          // Empty when the firmware is current; null when the box does not say.
          update: update ? clean(update['NewX_AVM-DE_Version'], 40) : null,
        },
      },
    ],
    metrics: [],
  };
}
