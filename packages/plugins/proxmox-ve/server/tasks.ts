import type { CollectResult, PluginContext } from '@rxf/sdk';
import { PveError, pveGet, resources, tasks } from './api.ts';
import type { PveConfig } from './config.ts';

const DAY_S = 86_400;
/** How far back the page looks for failed tasks, and how many it keeps: attributes hold 16 KB at most. */
const TASK_DAYS = 7;
const MAX_TASKS = 25;

/** Node names come from the cluster and end up in paths: only what PVE allows for them. */
const NODE_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

/** One line of a message written by the node, short enough for a row. */
const line = (text: string, max = 160) =>
  text
    .replace(/[\p{C}\p{Zl}\p{Zp}]+/gu, ' ')
    .trim()
    .slice(0, max);

/** PVE writes `OK`, `WARNINGS: n`, `unexpected status` (the task died) or the error message itself. */
function resultOf(status: string | undefined): 'ok' | 'warning' | 'unknown' | 'failed' {
  if (status === 'OK') return 'ok';
  if (status === undefined || status === 'unexpected status') return 'unknown';
  return /^WARNINGS: \d+$/.test(status) ? 'warning' : 'failed';
}

/**
 * Tasks that did not end well, newest first, in one entity: they are events, not things with a state. Read per
 * node, because `/cluster/tasks` only knows the last few. `Sys.Audit` on `/nodes` shows those of all users.
 */
export async function collectTasks(ctx: PluginContext<PveConfig>): Promise<CollectResult> {
  const list = resources.safeParse(await pveGet(ctx, '/cluster/resources?type=node'));
  if (!list.success) throw new PveError('INVALID_RESPONSE', '/cluster/resources returned an unexpected shape');
  const nodes = list.data.filter((r) => r.type === 'node' && NODE_NAME.test(r.node ?? ''));
  const since = Math.floor(ctx.now() / 1000) - TASK_DAYS * DAY_S;
  const failed = [];
  const skipped: string[] = [];
  for (const { node = '', status } of nodes) {
    let raw: unknown;
    try {
      // A request for an offline node would only wait for its timeout.
      if (status !== 'online') throw new PveError('NODE_PROXY_FAILED', 'the node is offline');
      raw = await pveGet(ctx, `/nodes/${node}/tasks?errors=1&since=${since}&limit=${MAX_TASKS + 1}`);
    } catch (error) {
      if (!(error instanceof PveError) || error.code !== 'NODE_PROXY_FAILED') throw error;
      skipped.push(node);
      continue;
    }
    const parsed = tasks.safeParse(raw);
    if (!parsed.success) throw new PveError('INVALID_RESPONSE', 'tasks returned an unexpected shape');
    for (const task of parsed.data) {
      const result = resultOf(task.status);
      if (result === 'ok') continue;
      failed.push({
        node,
        type: line(task.type, 40),
        id: task.id ? line(task.id, 80) : null,
        endedAt: task.endtime ? task.endtime * 1000 : null,
        result,
        message: result === 'failed' ? line(task.status ?? '') : null,
      });
    }
  }
  failed.sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0));
  return {
    entities: [
      {
        kind: 'Service',
        externalId: 'tasks',
        name: 'Tasks',
        status: 'ok',
        attrs: {
          days: TASK_DAYS,
          nodes: nodes.length,
          skipped,
          more: failed.length > MAX_TASKS,
          failed: failed.slice(0, MAX_TASKS),
        },
      },
    ],
    metrics: [],
  };
}
