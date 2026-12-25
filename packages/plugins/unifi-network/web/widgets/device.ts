import type { EntityResponse } from '@rxf/contracts';
import type { translator } from '../i18n.ts';

const ROLES = ['gateway', 'switch', 'ap', 'other'] as const;
const ORDER: Record<string, number> = { gateway: 0, switch: 1, ap: 2, other: 3 };

export function roleOf(entity: EntityResponse): (typeof ROLES)[number] {
  const role = entity.attrs.role;
  return ROLES.includes(role as (typeof ROLES)[number]) ? (role as (typeof ROLES)[number]) : 'other';
}

export function stateText(entity: EntityResponse, t: ReturnType<typeof translator>): string {
  if (entity.status === 'ok') return t('state.online');
  if (entity.statusReason === 'DEVICE_OFFLINE') return t('state.offline');
  if (entity.statusReason === 'DEVICE_INTERRUPTED') return t('state.interrupted');
  if (entity.statusReason === 'DEVICE_BUSY') return t('state.busy');
  return t('state.unknown');
}

/** Gateway, switches, access points, then the rest; by name within a role. */
export const byRole = (a: EntityResponse, b: EntityResponse) =>
  (ORDER[roleOf(a)] ?? 3) - (ORDER[roleOf(b)] ?? 3) || a.name.localeCompare(b.name);
