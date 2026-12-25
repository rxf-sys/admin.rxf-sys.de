import type { CollectResult, EntityInput, PluginContext } from '@rxf/sdk';
import { type Job, jobs, PbsError, pbsGet, permissions, tasks } from './api.ts';
import type { PbsConfig } from './config.ts';

type Ctx = PluginContext<PbsConfig>;
type JobKind = 'verify' | 'prune' | 'gc';

const DAY_S = 86_400;
/** How far back the page looks for failed tasks, and how many it keeps: attributes hold 16 KB at most. */
const TASK_DAYS = 7;
const MAX_TASKS = 25;
/** Running tasks come along with the failed ones and are dropped here, so ask for some more. */
const TASK_LIMIT = 50;

/** One line of a message written by the server, short enough for a row. */
const line = (text: string, max = 160) =>
  text
    .replace(/[\p{C}\p{Zl}\p{Zp}]+/gu, ' ')
    .trim()
    .slice(0, max);
const ms = (seconds: number | null | undefined) => (seconds ? seconds * 1000 : null);

/** PBS writes `OK`, `WARNINGS: n`, `unknown` (the task died) or the error message itself. */
function resultOf(status: string): 'ok' | 'warning' | 'unknown' | 'failed' {
  if (status === 'OK') return 'ok';
  if (/^WARNINGS: \d+$/.test(status)) return 'warning';
  return status === 'unknown' ? 'unknown' : 'failed';
}

function stateOf(job: Job) {
  if (job.disable) return 'disabled';
  if (job['last-run-state']) return resultOf(job['last-run-state']);
  return job['last-run-upid'] || job.upid ? 'running' : 'never';
}

/** A failed verification can mean damaged backups; the other jobs only cost space. */
function judge(kind: JobKind, state: ReturnType<typeof stateOf>): Pick<EntityInput, 'status' | 'statusReason'> {
  if (state === 'failed') return { status: kind === 'verify' ? 'crit' : 'warn', statusReason: 'JOB_FAILED' };
  if (state === 'warning') return { status: 'warn', statusReason: 'JOB_WARNINGS' };
  if (state === 'unknown') return { status: 'warn', statusReason: 'JOB_NO_RESULT' };
  // "unknown" leaves an alert of the last run as it is until this one has finished.
  if (state === 'running') return { status: 'unknown', statusReason: 'JOB_RUNNING' };
  return { status: 'ok' };
}

const LABEL: Record<JobKind, string> = { verify: 'Verify', prune: 'Prune', gc: 'GC' };

async function listJobs(ctx: Ctx, kind: JobKind): Promise<EntityInput[]> {
  let raw: unknown;
  try {
    raw = await pbsGet(ctx, `/admin/${kind}`);
  } catch (error) {
    // Older servers do not have every list, `/admin/gc` for example came with 3.2.
    if (error instanceof PbsError && error.code === 'NOT_FOUND') return [];
    throw error;
  }
  const parsed = jobs.safeParse(raw);
  if (!parsed.success) throw new PbsError('INVALID_RESPONSE', `/admin/${kind} returned an unexpected shape`);
  return parsed.data.map((job): EntityInput => {
    const state = stateOf(job);
    const comment = job.comment ? line(job.comment) : null;
    const disk = job['disk-bytes'];
    const referenced = job['index-data-bytes'];
    return {
      kind: 'Backup',
      externalId: `job/${kind}/${job.id ?? job.store}`,
      name: `${LABEL[kind]} ${job.store}${comment ? ` (${comment})` : ''}`.slice(0, 200),
      ...judge(kind, state),
      attrs: {
        job: kind,
        store: job.store,
        comment,
        state,
        message: state === 'failed' ? line(job['last-run-state'] ?? '') : null,
        schedule: job.schedule ?? null,
        nextRun: job.disable ? null : ms(job['next-run']),
        lastRun: ms(job['last-run-endtime']),
        removedBytes: job['removed-bytes'] ?? null,
        pendingBytes: job['pending-bytes'] ?? null,
        dedupFactor: disk && referenced ? Math.round((referenced / disk) * 10) / 10 : null,
      },
    };
  });
}

/** Verify and prune jobs, and the garbage collection of every datastore. `Datastore.Audit` is enough. */
export async function collectJobs(ctx: Ctx): Promise<CollectResult> {
  const lists = [];
  for (const kind of ['verify', 'prune', 'gc'] as const) lists.push(await listJobs(ctx, kind));
  return { entities: lists.flat(), metrics: [] };
}

/** Without `Sys.Audit` on `/system/tasks` the server leaves out the tasks of others and says nothing about it. */
export async function seesAllTasks(ctx: Ctx): Promise<boolean> {
  const answer = permissions.safeParse(await pbsGet(ctx, '/access/permissions?path=/system/tasks'));
  // The value only says whether the right also applies further down.
  return answer.success && 'Sys.Audit' in (answer.data['/system/tasks'] ?? {});
}

/** Tasks that did not end well, newest first, in one entity: they are events, not things with a state. */
export async function collectTasks(ctx: Ctx): Promise<CollectResult> {
  const complete = await seesAllTasks(ctx);
  const since = Math.floor(ctx.now() / 1000) - TASK_DAYS * DAY_S;
  const parsed = tasks.safeParse(
    await pbsGet(ctx, `/nodes/localhost/tasks?errors=true&since=${since}&limit=${TASK_LIMIT}`),
  );
  if (!parsed.success) throw new PbsError('INVALID_RESPONSE', 'tasks returned an unexpected shape');
  const failed = parsed.data
    .flatMap(({ endtime, status, ...task }) => (endtime && status ? [{ ...task, endtime, status }] : []))
    .filter((task) => resultOf(task.status) !== 'ok')
    .sort((a, b) => b.endtime - a.endtime);
  return {
    entities: [
      {
        kind: 'Service',
        externalId: 'tasks',
        name: 'Tasks',
        status: 'ok',
        attrs: {
          days: TASK_DAYS,
          complete,
          more: failed.length > MAX_TASKS,
          failed: failed.slice(0, MAX_TASKS).map((task) => {
            const result = resultOf(task.status);
            return {
              type: line(task.worker_type, 40),
              id: task.worker_id ? line(task.worker_id, 80) : null,
              endedAt: task.endtime * 1000,
              result,
              message: result === 'failed' ? line(task.status) : null,
            };
          }),
        },
      },
    ],
    metrics: [],
  };
}
