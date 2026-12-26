import type { EntityResponse } from '@rxf/contracts';
import type { Locale } from '@rxf/web-sdk';
import { formatNumber, formatTime, reasonText, stateText, type T, translator } from './i18n.ts';

const text = (value: unknown) => (typeof value === 'string' ? value : '');

/** What `on` and `off` mean depends on the class of the sensor. */
function binaryText(t: T, deviceClass: string, on: boolean): string {
  switch (deviceClass) {
    case 'door':
    case 'garage_door':
    case 'opening':
    case 'window':
      return t(on ? 'state.open' : 'state.closed');
    case 'lock':
      return t(on ? 'state.unlocked' : 'state.locked');
    case 'connectivity':
      return t(on ? 'binary.connected' : 'binary.disconnected');
    case 'battery':
      return t(on ? 'binary.batteryLow' : 'binary.fine');
    case 'problem':
    case 'safety':
    case 'tamper':
      return t(on ? 'binary.problem' : 'binary.fine');
    case 'carbon_monoxide':
    case 'gas':
    case 'heat':
    case 'moisture':
    case 'motion':
    case 'moving':
    case 'occupancy':
    case 'presence':
    case 'smoke':
    case 'sound':
    case 'vibration':
      return t(on ? 'binary.detected' : 'binary.clear');
    default:
      return t(on ? 'state.on' : 'state.off');
  }
}

export function stateOf(entity: EntityResponse, locale: Locale): string {
  const t = translator(locale);
  const { domain, value } = entity.attrs;
  const state = text(entity.attrs.state);
  const deviceClass = text(entity.attrs.deviceClass);
  const unit = text(entity.attrs.unit);
  const reason = reasonText(t, entity.statusReason);
  if (reason) return reason;
  if (entity.status === 'paused') return stateText(t, state) ?? state;
  if (domain === 'climate' && typeof value === 'number') {
    return t('climate.current', { value: formatNumber(value, locale), unit });
  }
  if (typeof value === 'number') return `${formatNumber(value, locale)} ${unit}`.trim();
  if (domain === 'binary_sensor' && (state === 'on' || state === 'off')) {
    return binaryText(t, deviceClass, state === 'on');
  }
  if (domain === 'update' && (state === 'on' || state === 'off')) {
    return t(state === 'on' ? 'update.available' : 'update.current');
  }
  if (deviceClass === 'timestamp' && !Number.isNaN(Date.parse(state))) return formatTime(Date.parse(state), locale);
  // Free text of a sensor stays as it is: "home" may be a word there and not a place.
  return (domain === 'sensor' ? null : stateText(t, state)) ?? `${state} ${unit}`.trim();
}

/** The second line: what the heating is set to, and since when something is as it is. */
export function detailOf(entity: EntityResponse, locale: Locale): string {
  const t = translator(locale);
  const { domain, state, since, target } = entity.attrs;
  const parts: (string | null)[] = [];
  if (entity.statusReason === 'ENTITY_NOT_FOUND') return '';
  if (domain === 'climate') {
    parts.push(stateText(t, text(state)));
    if (typeof target === 'number') {
      parts.push(t('climate.target', { value: formatNumber(target, locale), unit: text(entity.attrs.unit) }));
    }
  } else if (entity.statusReason === 'BATTERY_LOW') {
    parts.push(t('entity.batteryLow'));
  } else if (typeof since === 'number' && typeof entity.attrs.value !== 'number') {
    parts.push(t('entity.since', { time: formatTime(since, locale) }));
  }
  return parts.filter(Boolean).join(' · ');
}

const GROUPS = {
  climate: ['climate', 'fan', 'humidifier', 'water_heater', 'weather'],
  access: ['alarm_control_panel', 'cover', 'lock', 'valve', 'siren'],
  switches: ['light', 'switch', 'input_boolean'],
  sensors: ['sensor', 'binary_sensor', 'number', 'input_number', 'counter'],
} as const;
export const groups = ['climate', 'access', 'switches', 'sensors', 'other'] as const;

const ACCESS_CLASSES = [
  'door',
  'garage_door',
  'lock',
  'opening',
  'window',
  'safety',
  'smoke',
  'gas',
  'carbon_monoxide',
  'heat',
  'moisture',
];

export function groupOf({ attrs }: EntityResponse): (typeof groups)[number] {
  const domain = text(attrs.domain);
  if (domain === 'binary_sensor' && ACCESS_CLASSES.includes(text(attrs.deviceClass))) return 'access';
  const entry = Object.entries(GROUPS).find(([, domains]) => (domains as readonly string[]).includes(domain));
  return (entry?.[0] as keyof typeof GROUPS | undefined) ?? 'other';
}

const RANK = { crit: 0, warn: 1, unknown: 2, ok: 3, paused: 3 } as const;
export const byName = (a: EntityResponse, b: EntityResponse) =>
  a.name.localeCompare(b.name, undefined, { numeric: true });
/** What needs a look comes first. */
export const byUrgency = (a: EntityResponse, b: EntityResponse) => RANK[a.status] - RANK[b.status] || byName(a, b);
