import { type CollectResult, type EntityInput, hostIdentifier } from '@rxf/sdk';
import { KEY_WARN_DAYS } from '../shared/key.ts';
import { type Ctx, type Device, listDevices } from './api.ts';

const DAY = 86_400_000;

/** `nas` of `nas.tail1234.ts.net`: unique in the tailnet, unlike the host name. */
const machineName = (device: Device) => device.name.split('.')[0] || device.hostname || device.nodeId;

function matches(device: Device, ref: string): boolean {
  const wanted = ref.toLowerCase();
  const names = [machineName(device), device.name, ...(device.tags ?? [])];
  return names.some((name) => name.toLowerCase() === wanted);
}

/** Devices shared from another tailnet are the business of their owner. */
const isWatched = (device: Device, watched: readonly string[]) =>
  !device.isExternal && watched.some((ref) => matches(device, ref));

/** Entries that match no device: a typo, or a device that was renamed or removed. */
export const unmatched = (devices: readonly Device[], watched: readonly string[]) =>
  [...new Map(watched.map((ref) => [ref.toLowerCase(), ref])).values()].filter(
    (ref) => !devices.some((device) => isWatched(device, [ref])),
  );

/** Unix ms, or null for missing times; Go sends the year 1 for "none". */
function timeOf(value: string | null | undefined): number | null {
  const time = value ? Date.parse(value) : Number.NaN;
  return time > 0 ? time : null;
}

/** Days until the key runs out; null when it does not. `expires` stays filled even then. */
function keyDaysLeft(device: Device, now: number): number | null {
  const expires = device.keyExpiryDisabled || device.isExternal ? null : timeOf(device.expires);
  return expires === null ? null : Math.floor((expires - now) / DAY);
}

/**
 * Laptops and phones are offline all the time, so only important devices make that a problem. The reasons for
 * keys avoid `_EXPIRING`: the core's expiry rule reads a metric instead, and that would keep its last value,
 * and so the alert, after someone switched the expiry off.
 */
function judge(
  device: Device,
  watched: boolean,
  daysLeft: number | null,
): Pick<EntityInput, 'status'> & { reason?: string } {
  if (device.isExternal) return { status: 'ok' };
  const severe = watched ? 'crit' : 'warn';
  if (device.tailnetLockError) return { status: severe, reason: 'TAILNET_LOCK' };
  if (watched && device.connectedToControl === false) return { status: 'crit', reason: 'DEVICE_OFFLINE' };
  if (device.authorized === false) return { status: 'warn', reason: 'NOT_AUTHORIZED' };
  if (daysLeft !== null && daysLeft < 0) {
    // An old device nobody uses any more must not keep an alert alive forever.
    return watched || device.connectedToControl ? { status: severe, reason: 'KEY_ENDED' } : { status: 'ok' };
  }
  if (daysLeft !== null && daysLeft < KEY_WARN_DAYS) return { status: 'warn', reason: 'KEY_ENDING' };
  // "unknown" never raises an alert, so an important device whose state is missing is a warning.
  if (device.connectedToControl === undefined) return { status: watched ? 'warn' : 'unknown', reason: 'STATE_UNKNOWN' };
  return { status: 'ok' };
}

export async function collectDevices(ctx: Ctx): Promise<CollectResult> {
  const watchedRefs = ctx.config.watched ?? [];
  const now = ctx.now();
  const devices = await listDevices(ctx);
  const entities = devices.map((device): EntityInput => {
    const watched = isWatched(device, watchedRefs);
    const daysLeft = keyDaysLeft(device, now);
    const { status, reason } = judge(device, watched, daysLeft);
    return {
      kind: 'Client',
      externalId: device.nodeId,
      name: machineName(device).slice(0, 200),
      // A device shared from another tailnet can carry any name, also one of the own machines.
      identifiers: device.isExternal ? [] : hostIdentifier(machineName(device)),
      status,
      ...(reason ? { statusReason: reason } : {}),
      attrs: {
        os: device.os?.slice(0, 40) || null,
        online: device.connectedToControl ?? null,
        // When someone in another tailnet was last online is not ours to keep.
        lastSeenAt: device.isExternal ? null : timeOf(device.lastSeen),
        version: device.clientVersion?.split('-')[0]?.slice(0, 40) || null,
        updateAvailable: device.updateAvailable ?? false,
        keyDaysLeft: daysLeft,
        external: device.isExternal ?? false,
        watched,
      },
    };
  });
  // Without these a renamed or removed device would silently leave the monitoring, and its alert would end.
  for (const ref of unmatched(devices, watchedRefs)) {
    entities.push({
      kind: 'Client',
      externalId: `watched/${ref.toLowerCase()}`.slice(0, 200),
      name: ref.slice(0, 200),
      status: 'crit',
      statusReason: 'WATCHED_MISSING',
      attrs: { missing: true, watched: true },
    });
  }
  return { entities, metrics: [] };
}
