import type { EntityLink, EntityResponse } from '@rxf/contracts';
import type { StatusColor } from '@rxf/ui';
import type { translator } from './i18n.ts';

type Translate = ReturnType<typeof translator>;

const STATES = ['running', 'stopped', 'paused'] as const;

export const isRunning = ({ attrs, statusReason }: EntityResponse): boolean =>
  attrs.state === 'running' && statusReason !== 'NODE_OFFLINE';

export function stateText({ attrs, statusReason }: EntityResponse, t: Translate): string {
  const state = STATES.find((known) => known === attrs.state);
  return t(state && statusReason !== 'NODE_OFFLINE' ? `state.${state}` : 'state.unknown');
}

/** A stopped guest is no problem, but it does not run either. */
export const stateColor = ({ attrs, status }: EntityResponse): StatusColor =>
  attrs.state === 'stopped' ? 'unknown' : status;

/** "CT 101" or "VM 200", as Proxmox VE calls it. */
export const guestId = ({ attrs }: EntityResponse, t: Translate): string =>
  t(attrs.type === 'lxc' ? 'type.lxc' : 'type.qemu', { vmid: String(attrs.vmid ?? '') });

/** Which of several backups counts: an overdue one first, one nobody knows about only if there is no other. */
const BACKUP_ORDER = ['crit', 'warn', 'ok', 'unknown', 'paused'] as const;

/** How the backups of a guest are, going by its links; undefined when nothing backs it up. */
export function backupStatus(links: readonly EntityLink[]): EntityResponse['status'] | undefined {
  const backups = links.filter((link) => link.relation === 'backed-up-by').map((link) => link.target.status);
  return BACKUP_ORDER.find((status) => backups.includes(status));
}
