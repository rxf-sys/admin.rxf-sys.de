/**
 * Identifiers for `EntityInput.identifiers`. Plugins that mean the same thing must spell it the same way, so
 * they build them here instead of by hand. Each returns a list, empty when the value cannot identify anything.
 */

/** Names many machines carry at once. */
const COMMON = new Set(['localhost', 'debian', 'ubuntu', 'alpine', 'docker', 'server', 'host']);

/** A machine by its host name; domain and case do not matter. */
export function hostIdentifier(name: string | null | undefined): string[] {
  const label = name?.trim().toLowerCase().split('.')[0] ?? '';
  return /^[a-z0-9][a-z0-9-]{0,62}$/.test(label) && !/^\d+$/.test(label) && !COMMON.has(label) ? [`host:${label}`] : [];
}

/** A guest of Proxmox VE by its VMID, which is unique within a cluster. */
export function guestIdentifier(vmid: number | string | null | undefined): string[] {
  return /^[1-9]\d{2,8}$/.test(String(vmid ?? '')) ? [`pve-guest:${vmid}`] : [];
}
