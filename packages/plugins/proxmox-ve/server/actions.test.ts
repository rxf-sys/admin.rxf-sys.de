import { type ActionContext, type ActionTarget, createTokenCache, type HttpClient, type NetClient } from '@rxf/sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { actions } from './actions.ts';
import type { PveConfig } from './config.ts';

const UPID = 'UPID:pve:000ABCDE:0012F00D:6763A1B2:qmreboot:101:rxf-dashboard@pve!monitor:';

type Reply = { status: number; data: unknown };

function setup(replies: Reply[]) {
  const calls: string[] = [];
  const progress: number[] = [];
  let refreshed = 0;
  const unexpected = async (): Promise<never> => {
    throw new Error('unexpected');
  };
  const http: HttpClient = {
    async request(method, url) {
      calls.push(`${method} ${new URL(url).pathname}`);
      const reply = replies.shift();
      if (!reply) throw new Error('no reply left');
      return { status: reply.status, body: JSON.stringify({ data: reply.data }), headers: {}, durationMs: 1 };
    },
    inspectTls: unexpected,
    close: async () => {},
  };
  const net: NetClient = { tcp: unexpected, connect: unexpected, tls: unexpected, dns: unexpected, ping: unexpected };
  const controller = new AbortController();
  const ctx: ActionContext<PveConfig> = {
    config: { host: 'pve.lan', tokenId: 'a@pve!b', tokenSecret: 's', tlsMode: 'tofu' },
    secrets: { tokenSecret: 's' },
    http,
    net,
    log: { info() {}, warn() {}, error() {} },
    now: () => 0,
    tokens: createTokenCache(() => 0),
    signal: controller.signal,
    progress: (p) => progress.push(p),
    refresh: () => {
      refreshed += 1;
    },
  };
  return { ctx, calls, progress, controller, refreshed: () => refreshed };
}

const guest = (attrs: Record<string, unknown> = {}): ActionTarget => ({
  kind: 'Guest',
  externalId: 'qemu/101',
  name: 'home-assistant',
  attrs: { node: 'pve', type: 'qemu', vmid: 101, state: 'running', ...attrs },
});
const action = (id: string) => {
  const found = actions.find((a) => a.id === id);
  if (!found) throw new Error(id);
  return found;
};

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('proxmox-ve power actions', () => {
  it('declares the owner decisions: no snapshot, hard stop only for admins as high risk', () => {
    expect(actions.map((a) => [a.id, a.risk, a.role, a.target])).toEqual([
      ['guest.start', 'low', 'operator', 'Guest'],
      ['guest.shutdown', 'medium', 'operator', 'Guest'],
      ['guest.reboot', 'medium', 'operator', 'Guest'],
      ['guest.stop', 'high', 'admin', 'Guest'],
    ]);
    expect(action('guest.reboot').requests).toEqual([
      { method: 'POST', path: '/api2/json/nodes/*/qemu/*/status/reboot' },
      { method: 'POST', path: '/api2/json/nodes/*/lxc/*/status/reboot' },
      { method: 'GET', path: '/api2/json/nodes/*/tasks/*/status' },
    ]);
  });

  it('starts the task and follows it until PVE reports OK', async () => {
    const { ctx, calls, progress, refreshed } = setup([
      { status: 200, data: UPID },
      { status: 200, data: { status: 'running' } },
      { status: 200, data: { status: 'stopped', exitstatus: 'OK' } },
    ]);
    const done = action('guest.reboot').run(ctx, guest(), {});
    await vi.advanceTimersByTimeAsync(4_000);
    expect(await done).toEqual({ message: 'reboot OK' });
    expect(calls).toEqual([
      'POST /api2/json/nodes/pve/qemu/101/status/reboot',
      `GET /api2/json/nodes/pve/tasks/${encodeURIComponent(UPID)}/status`,
      `GET /api2/json/nodes/pve/tasks/${encodeURIComponent(UPID)}/status`,
    ]);
    expect(progress).toEqual([20, 25]);
    expect(refreshed()).toBe(1);
  });

  it('reports a failed task, a missing task id and refused requests by code', async () => {
    const failed = setup([
      { status: 200, data: UPID },
      { status: 200, data: { status: 'stopped', exitstatus: 'command failed' } },
    ]);
    const run = action('guest.start').run(failed.ctx, guest({ type: 'lxc', state: 'stopped' }), {});
    const settled = expect(run).rejects.toMatchObject({ code: 'TASK_FAILED' });
    await vi.advanceTimersByTimeAsync(2_000);
    await settled;
    expect(failed.calls[0]).toBe('POST /api2/json/nodes/pve/lxc/101/status/start');

    await expect(
      action('guest.stop').run(setup([{ status: 200, data: 'not-an-upid' }]).ctx, guest(), {}),
    ).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
    await expect(action('guest.stop').run(setup([{ status: 403, data: null }]).ctx, guest(), {})).rejects.toMatchObject(
      { code: 'PERMISSION_DENIED' },
    );
  });

  it('refuses guests it does not know or whose node is offline, without calling PVE', async () => {
    const { ctx, calls } = setup([]);
    await expect(action('guest.start').run(ctx, null, {})).rejects.toMatchObject({ code: 'TARGET_UNKNOWN' });
    await expect(action('guest.start').run(ctx, guest({ node: '../x' }), {})).rejects.toMatchObject({
      code: 'TARGET_UNKNOWN',
    });
    await expect(action('guest.start').run(ctx, guest({ type: 'docker' }), {})).rejects.toMatchObject({
      code: 'TARGET_UNKNOWN',
    });
    await expect(action('guest.start').run(ctx, guest({ state: 'unknown' }), {})).rejects.toMatchObject({
      code: 'NODE_OFFLINE',
    });
    expect(calls).toEqual([]);
  });

  it('stops polling when the run is aborted', async () => {
    const { ctx, controller } = setup([{ status: 200, data: UPID }]);
    const run = action('guest.shutdown').run(ctx, guest(), {});
    const settled = expect(run).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(0);
    controller.abort(new Error('stop'));
    await settled;
  });
});
