import type { ActionTarget, PluginContext, QueryDefinition, RequestRule } from '@rxf/sdk';
import * as z from 'zod/mini';
import { type Answer, CONTAINER_ID, DockerError, deniedByProxy, dockerRequest, negotiate } from './api.ts';
import type { DockerConfig } from './config.ts';

type Ctx = PluginContext<DockerConfig>;
type Query = QueryDefinition<DockerConfig>;

/** Lines asked for; the second try fits into 1 MiB for sure, as Docker splits entries at 16 KiB. */
const TAILS = [200, 40] as const;
const MAX_LINE = 1000;
const MAX_OUTPUT = 500;
/** Docker keeps the last five checks. */
const MAX_CHECKS = 10;
const HEADER = 8;

// biome-ignore lint/suspicious/noControlCharactersInRegex: terminal colours and titles start with ESC
const ANSI = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\^_])/g;
// Also what reorders or hides text: direction marks, zero-width space, line separators, byte order mark.
// biome-ignore lint/suspicious/noControlCharactersInRegex: everything but tab and line feed is dropped
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g;
const STAMP = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)) ?/;

const clean = (text: string) => text.replace(ANSI, '').replace(CONTROL, '');
const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

function timeOf(value: string | undefined): number | null {
  const ms = Date.parse(value ?? '');
  // Docker writes year 1 for "never".
  return Number.isNaN(ms) || ms <= 0 ? null : ms;
}

export interface LogLine {
  time: number | null;
  /** Null with a TTY, where Docker does not tell the two apart. */
  stream: 'stdout' | 'stderr' | null;
  text: string;
}

function lineOf(raw: string, stream: LogLine['stream']): LogLine {
  const stamp = STAMP.exec(raw);
  return {
    time: timeOf(stamp?.[1]),
    stream,
    text: cut(clean(stamp ? raw.slice(stamp[0].length) : raw), MAX_LINE),
  };
}

/**
 * Lines of a log answer. Without a TTY Docker sends frames: stream type, three zero bytes, length (big endian),
 * payload. With one it sends plain text, which starts with the time stamp and never looks like a header.
 * Before API 1.42 the content type does not tell them apart, so the first bytes decide.
 */
export function parseLog(bytes: Buffer): LogLine[] {
  const isFrame = (at: number) => (bytes[at] ?? 9) <= 2 && bytes.readUIntBE(at + 1, 3) === 0;
  if (bytes.length < HEADER || !isFrame(0)) {
    const lines = bytes.toString('utf8').split('\n');
    if (lines.at(-1) === '') lines.pop();
    return lines.map((line) => lineOf(line, null));
  }
  const lines: LogLine[] = [];
  const open: Record<'stdout' | 'stderr', Buffer[]> = { stdout: [], stderr: [] };
  const flush = (stream: 'stdout' | 'stderr') => {
    if (open[stream].length > 0) lines.push(lineOf(Buffer.concat(open[stream]).toString('utf8'), stream));
    open[stream] = [];
  };
  for (let at = 0; at + HEADER <= bytes.length && isFrame(at); ) {
    const stream = bytes[at] === 2 ? 'stderr' : 'stdout';
    const end = Math.min(at + HEADER + bytes.readUInt32BE(at + 4), bytes.length);
    // Searched frame by frame: looking to the end of the answer each time would be quadratic.
    const payload = bytes.subarray(at + HEADER, end);
    // A line may span frames, and a frame may hold several lines.
    for (let from = 0; from < payload.length; ) {
      const feed = payload.indexOf(0x0a, from);
      const until = feed === -1 ? payload.length : feed;
      open[stream].push(payload.subarray(from, until));
      if (feed !== -1) flush(stream);
      from = until + 1;
    }
    at = end;
  }
  flush('stdout');
  flush('stderr');
  return lines;
}

function containerId(target: ActionTarget): string {
  const { containerId: id, type } = target.attrs;
  if (type !== 'container' || typeof id !== 'string' || !CONTAINER_ID.test(id)) {
    throw new DockerError('TARGET_UNKNOWN', 'the container is not known yet');
  }
  return id;
}

function check(answer: Answer, deniedCode: string): void {
  if (deniedByProxy(answer)) throw new DockerError(deniedCode, 'the socket proxy blocks this');
  if (answer.status === 404) throw new DockerError('CONTAINER_NOT_FOUND', 'the container no longer exists');
  if (answer.status === 501) throw new DockerError('LOGS_UNSUPPORTED', 'the log driver cannot be read');
  if (answer.status !== 200) throw new DockerError('DOCKER_ERROR', `HTTP ${answer.status}`);
}

const PING: RequestRule & { method: 'GET' } = { method: 'GET', path: '/_ping' };

/** The last lines of the log. Logs can hold personal data and secrets, hence the role (owner decision 24.12.2026). */
const logs: Query = {
  role: 'operator',
  target: 'Guest',
  requests: [PING, { method: 'GET', path: '/*/containers/*/logs' }],
  result: z.object({
    lines: z.array(
      z.object({
        time: z.nullable(z.number()),
        stream: z.nullable(z.enum(['stdout', 'stderr'])),
        text: z.string(),
      }),
    ),
    /** The lines asked for; fewer in `lines` means that this is the whole log. */
    tail: z.number(),
  }),
  async run(ctx: Ctx, target) {
    const id = containerId(target);
    const { version } = await negotiate(ctx);
    for (const tail of TAILS) {
      const answer = await dockerRequest(ctx, 'GET', `/containers/${id}/logs`, {
        version,
        query: { stdout: 'true', stderr: 'true', timestamps: 'true', tail: String(tail) },
        encoding: 'latin1',
      });
      check(answer, 'PROXY_DENIED_LOGS');
      // A cut answer holds the oldest of the lines, not the newest.
      if (answer.truncated) continue;
      return { lines: parseLog(Buffer.from(answer.body, 'latin1')).slice(-tail), tail };
    }
    throw new DockerError('LOGS_TOO_LARGE', 'the log lines are too long');
  },
};

/** What is read of `/containers/{id}/json`. The rest of that answer, above all `Config.Env`, never leaves here. */
const inspect = z.object({
  State: z.object({
    Health: z.nullish(
      z.object({
        Status: z.optional(z.string()),
        FailingStreak: z.optional(z.number()),
        Log: z.nullish(
          z.array(
            z.object({
              Start: z.optional(z.string()),
              End: z.optional(z.string()),
              ExitCode: z.optional(z.number()),
              Output: z.optional(z.string()),
            }),
          ),
        ),
      }),
    ),
  }),
});

/** The last health checks with their output, which can quote the service like a log does. */
const health: Query = {
  role: 'operator',
  target: 'Guest',
  requests: [PING, { method: 'GET', path: '/*/containers/*/json' }],
  result: z.object({
    /** False when the container defines no health check. */
    defined: z.boolean(),
    failingStreak: z.number(),
    checks: z.array(
      z.object({
        startedAt: z.nullable(z.number()),
        durationMs: z.nullable(z.number()),
        exitCode: z.nullable(z.number()),
        output: z.string(),
      }),
    ),
  }),
  async run(ctx: Ctx, target) {
    const id = containerId(target);
    const { version } = await negotiate(ctx);
    const answer = await dockerRequest(ctx, 'GET', `/containers/${id}/json`, { version });
    check(answer, 'PROXY_DENIED_CONTAINERS');
    let body: unknown;
    try {
      body = JSON.parse(answer.body);
    } catch {
      throw new DockerError('INVALID_RESPONSE', 'the container details are not JSON');
    }
    const parsed = inspect.safeParse(body);
    if (!parsed.success) throw new DockerError('INVALID_RESPONSE', 'unexpected container details');
    const { Health } = parsed.data.State;
    const checks = (Health?.Log ?? []).slice(-MAX_CHECKS).map((entry) => {
      const startedAt = timeOf(entry.Start);
      const endedAt = timeOf(entry.End);
      return {
        startedAt,
        durationMs: startedAt !== null && endedAt !== null ? Math.max(0, endedAt - startedAt) : null,
        exitCode: entry.ExitCode ?? null,
        output: cut(clean(entry.Output ?? '').trim(), MAX_OUTPUT),
      };
    });
    return {
      defined: Boolean(Health) && Health?.Status !== 'none',
      failingStreak: Health?.FailingStreak ?? 0,
      checks: checks.reverse(),
    };
  },
};

export const queries = { 'container.logs': logs, 'container.health': health };
