import type { ActionContext, ActionDefinition, ActionTarget, RequestRule } from '@rxf/sdk';
import * as z from 'zod/mini';
import { PveError, pveRequest } from './api.ts';
import type { PveConfig } from './config.ts';

type Ctx = ActionContext<PveConfig>;
type Command = 'start' | 'shutdown' | 'reboot' | 'stop';

const POLL_MS = 2_000;
const taskStatus = z.object({ status: z.string(), exitstatus: z.optional(z.string()) });

/** `UPID:node:pid:pstart:starttime:type:id:user:` (docs/integrations/proxmox-ve.md). */
const UPID = /^UPID:[A-Za-z0-9.-]+:[0-9A-F]+:[0-9A-F]+:[0-9A-F]+:[a-z0-9]+:[^:/]*:[^:/]+:$/;

const rules = (command: Command): RequestRule[] => [
  { method: 'POST', path: `/api2/json/nodes/*/qemu/*/status/${command}` },
  { method: 'POST', path: `/api2/json/nodes/*/lxc/*/status/${command}` },
  { method: 'GET', path: '/api2/json/nodes/*/tasks/*/status' },
];

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });

/** The guest as the collector stored it; node, type and id come from PVE, never from the browser. */
function guestOf(target: ActionTarget | null): { node: string; type: 'qemu' | 'lxc'; vmid: number } {
  const node = target?.attrs.node;
  const type = target?.attrs.type;
  const vmid = target?.attrs.vmid;
  if (
    typeof node !== 'string' ||
    !/^[A-Za-z0-9.-]{1,64}$/.test(node) ||
    (type !== 'qemu' && type !== 'lxc') ||
    typeof vmid !== 'number' ||
    !Number.isInteger(vmid)
  ) {
    throw new PveError('TARGET_UNKNOWN', 'the guest is not known yet');
  }
  if (target?.attrs.state === 'unknown') throw new PveError('NODE_OFFLINE', 'the node of this guest is offline');
  return { node, type, vmid };
}

/**
 * POST the power command, then follow the task until PVE reports it stopped; success only with
 * `exitstatus` OK (docs/integrations/proxmox-ve.md). The node in the poll comes from the UPID.
 */
async function power(ctx: Ctx, target: ActionTarget | null, command: Command) {
  const { node, type, vmid } = guestOf(target);
  const upid = await pveRequest(ctx, 'POST', `/nodes/${node}/${type}/${vmid}/status/${command}`);
  if (typeof upid !== 'string' || !UPID.test(upid)) throw new PveError('INVALID_RESPONSE', 'no task id');
  ctx.progress(20);
  const taskNode = upid.split(':')[1] as string;
  for (let round = 1; ; round++) {
    await sleep(POLL_MS, ctx.signal);
    const parsed = taskStatus.safeParse(
      await pveRequest(ctx, 'GET', `/nodes/${taskNode}/tasks/${encodeURIComponent(upid)}/status`),
    );
    if (!parsed.success) throw new PveError('INVALID_RESPONSE', 'unexpected task status');
    if (parsed.data.status === 'stopped') {
      if (parsed.data.exitstatus !== 'OK') throw new PveError('TASK_FAILED', 'the Proxmox task failed');
      ctx.refresh();
      return { message: `${command} OK` };
    }
    ctx.progress(Math.min(90, 20 + round * 5));
  }
}

const guest = (
  id: string,
  command: Command,
  label: { de: string; en: string },
  risk: 'low' | 'medium' | 'high',
  timeoutMs: number,
): ActionDefinition<PveConfig> => ({
  id,
  label,
  risk,
  role: risk === 'high' ? 'admin' : 'operator',
  target: 'Guest',
  requests: rules(command),
  timeoutMs,
  run: (ctx, target) => power(ctx, target, command),
});

/**
 * Power actions (owner decisions 16.12.2026): no snapshot action, hard stop only for admins as `high`.
 * The token needs `VM.PowerMgmt` for them (role `RxfGuestPower`, docs/integrations/proxmox-ve.md).
 */
export const actions: ActionDefinition<PveConfig>[] = [
  guest('guest.start', 'start', { de: 'Starten', en: 'Start' }, 'low', 120_000),
  guest('guest.shutdown', 'shutdown', { de: 'Herunterfahren', en: 'Shut down' }, 'medium', 300_000),
  guest('guest.reboot', 'reboot', { de: 'Neu starten', en: 'Reboot' }, 'medium', 300_000),
  guest('guest.stop', 'stop', { de: 'Hart stoppen', en: 'Hard stop' }, 'high', 60_000),
];
