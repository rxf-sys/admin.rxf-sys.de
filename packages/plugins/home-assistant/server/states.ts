import type { CollectResult, EntityInput, MetricInput } from '@rxf/sdk';
import * as z from 'zod/mini';
import { type HaInfo, nameOf, oneLine } from './api.ts';

/**
 * What is kept of an entity's attributes. The others may hold anything, down to positions and access tokens of
 * cameras, and every role can read what the plugin passes on.
 */
const KEPT = [
  'friendly_name',
  'unit_of_measurement',
  'device_class',
  'state_class',
  'current_temperature',
  'temperature',
  'temperature_unit',
] as const;

/** `s` state, `a` attributes, `lc` last change in seconds; a difference names only what is new. */
const compressed = z.object({
  s: z.optional(z.string()),
  a: z.optional(z.record(z.string(), z.unknown())),
  lc: z.optional(z.number()),
});

/** Event of `subscribe_entities`: added, changed and removed entities. */
export const statesEvent = z.object({
  a: z.optional(z.record(z.string(), compressed)),
  c: z.optional(
    z.record(
      z.string(),
      z.object({
        '+': z.optional(compressed),
        '-': z.optional(z.object({ a: z.optional(z.array(z.string())) })),
      }),
    ),
  ),
  r: z.optional(z.array(z.string())),
});

export interface HaState {
  state: string;
  attributes: Partial<Record<(typeof KEPT)[number], unknown>>;
  /** Unix ms. */
  since: number | null;
}

/** The last date there is; beyond it no browser can format one. */
const MAX_TIME = 8.64e15;

/** Texts are cut on arrival, so that nothing long stays in memory. */
function kept(value: unknown): unknown {
  if (typeof value === 'string') return oneLine(value, 200);
  return typeof value === 'number' ? value : null;
}

function timeOf(seconds: number): number | null {
  const ms = Math.round(seconds * 1000);
  return ms >= 0 && ms <= MAX_TIME ? ms : null;
}

function merged(old: HaState | undefined, news: z.infer<typeof compressed>, removed: readonly string[] = []): HaState {
  const attributes: HaState['attributes'] = {};
  for (const key of KEPT) {
    if (news.a && Object.hasOwn(news.a, key)) attributes[key] = kept(news.a[key]);
    else if (old && key in old.attributes && !removed.includes(key)) attributes[key] = old.attributes[key];
  }
  return {
    state: news.s !== undefined ? oneLine(news.s, 100) : (old?.state ?? 'unknown'),
    attributes,
    since: news.lc !== undefined ? timeOf(news.lc) : (old?.since ?? null),
  };
}

/** Entities nobody chose are dropped, whatever arrives. */
export function apply(
  states: Map<string, HaState>,
  chosen: ReadonlySet<string>,
  event: z.infer<typeof statesEvent>,
): void {
  for (const [id, state] of Object.entries(event.a ?? {})) {
    if (chosen.has(id)) states.set(id, merged(undefined, state));
  }
  for (const [id, change] of Object.entries(event.c ?? {})) {
    if (!chosen.has(id)) continue;
    states.set(id, merged(states.get(id), change['+'] ?? {}, change['-']?.a));
  }
  for (const id of event.r ?? []) states.delete(id);
}

/** Classes of `binary_sensor` where `on` means danger, and those where it means that something needs a look. */
const DANGER = new Set(['carbon_monoxide', 'gas', 'heat', 'moisture', 'safety', 'smoke']);
const PROBLEM = new Set(['battery', 'problem', 'tamper']);
const LOW_BATTERY_PCT = 20;
const NUMBERS = new Set(['sensor', 'number', 'input_number', 'counter']);

type Judged = Pick<EntityInput, 'status' | 'statusReason'>;

function judge(domain: string, deviceClass: string | null, { state }: HaState, value: number | null): Judged {
  if (state === 'unavailable') return { status: 'warn', statusReason: 'UNAVAILABLE' };
  if (state === 'unknown') return { status: 'unknown', statusReason: 'STATE_UNKNOWN' };
  if (domain === 'binary_sensor' && state === 'on' && deviceClass !== null) {
    if (DANGER.has(deviceClass)) return { status: 'crit', statusReason: 'DANGER' };
    if (PROBLEM.has(deviceClass)) return { status: 'warn', statusReason: 'PROBLEM' };
  }
  if (domain === 'alarm_control_panel' && state === 'triggered') return { status: 'crit', statusReason: 'DANGER' };
  if (domain === 'lock' && state === 'jammed') return { status: 'warn', statusReason: 'PROBLEM' };
  if (domain === 'sensor' && deviceClass === 'battery' && value !== null && value < LOW_BATTERY_PCT) {
    return { status: 'warn', statusReason: 'BATTERY_LOW' };
  }
  return { status: 'ok' };
}

const finite = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
/** A class becomes the name of a metric; the core reads `…days_left` as an expiry date. */
const word = (value: unknown) =>
  typeof value === 'string' && /^[a-z0-9_]{1,50}$/.test(value) && !value.endsWith('days_left') ? value : null;

function numberOf(domain: string, { state, attributes }: HaState): number | null {
  if (!NUMBERS.has(domain) || !/^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(state)) return null;
  // A sensor without a unit may be a serial number.
  if (domain === 'sensor' && !attributes.unit_of_measurement && !attributes.state_class) return null;
  return finite(Number(state));
}

function describe(id: string, state: HaState): { entity: EntityInput; metric: MetricInput | null } {
  const domain = id.slice(0, id.indexOf('.'));
  const { attributes } = state;
  const deviceClass = word(attributes.device_class);
  const own = numberOf(domain, state);
  const measured = domain === 'climate' ? finite(attributes.current_temperature) : null;
  const target = domain === 'climate' ? finite(attributes.temperature) : null;
  const unit = domain === 'climate' ? attributes.temperature_unit : attributes.unit_of_measurement;
  const unitText = typeof unit === 'string' ? unit.slice(0, 16) : '';
  const value = own ?? measured;
  return {
    entity: {
      kind: 'Service',
      externalId: id,
      name: nameOf(attributes.friendly_name, id),
      ...judge(domain, deviceClass, state, value),
      attrs: {
        domain,
        state: state.state,
        since: state.since,
        ...(deviceClass ? { deviceClass } : {}),
        ...(unitText ? { unit: unitText } : {}),
        ...(value !== null ? { value } : {}),
        ...(target !== null ? { target } : {}),
      },
    },
    // By class, so that a rule for temperatures does not look at power.
    metric:
      value === null
        ? null
        : {
            entity: { kind: 'Service', externalId: id },
            name: `ha.${measured !== null ? 'temperature' : (deviceClass ?? 'value')}`,
            unit: unitText,
            value,
          },
  };
}

const missing = (id: string): EntityInput => ({
  kind: 'Service',
  externalId: id,
  name: id,
  status: 'warn',
  statusReason: 'ENTITY_NOT_FOUND',
  attrs: { domain: id.slice(0, id.indexOf('.')) },
});

function describeHome({ version, recovery_mode, safe_mode }: HaInfo): EntityInput {
  const judged: Judged = recovery_mode
    ? { status: 'crit', statusReason: 'RECOVERY_MODE' }
    : safe_mode
      ? { status: 'warn', statusReason: 'SAFE_MODE' }
      : { status: 'ok' };
  return {
    kind: 'Host',
    externalId: 'home-assistant',
    name: 'Home Assistant',
    ...judged,
    attrs: { version: version.slice(0, 40) },
  };
}

/** Every chosen entity, also the ones Home Assistant does not know: an id someone renamed must not just vanish. */
export function snapshot(info: HaInfo, chosen: readonly string[], states: ReadonlyMap<string, HaState>): CollectResult {
  const entities = [describeHome(info)];
  const metrics: MetricInput[] = [];
  for (const id of chosen) {
    const state = states.get(id);
    const known = state ? describe(id, state) : null;
    entities.push(known?.entity ?? missing(id));
    if (known?.metric) metrics.push(known.metric);
  }
  return { entities, metrics };
}
