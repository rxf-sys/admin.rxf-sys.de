import { type ActionTarget, createTokenCache, type HttpClient, type PluginContext, PluginHttpError } from '@rxf/sdk';
import { describe, expect, it } from 'vitest';
import type { DockerConfig } from './config.ts';
import { parseLog } from './details.ts';
import plugin from './index.ts';

const ID = 'ab'.repeat(32);
const T = '2026-12-24T10:00:00.123456789Z';
const AT = Date.UTC(2026, 11, 24, 10, 0, 0, 123);

const target = (attrs: Record<string, unknown> = {}): ActionTarget => ({
  kind: 'Guest',
  externalId: 'compose/shop/web',
  name: 'web',
  attrs: { type: 'container', containerId: ID, ...attrs },
});

const frame = (type: number, payload: string | Buffer) => {
  const body = Buffer.from(payload);
  const header = Buffer.alloc(8);
  header[0] = type;
  header.writeUInt32BE(body.length, 4);
  return Buffer.concat([header, body]);
};

interface Reply {
  status: number;
  body: string | Buffer;
  type?: string;
  truncated?: boolean;
}

/** Decodes like the real client, so a query that forgets `latin1` fails here as well. */
function run(id: 'container.logs' | 'container.health', replies: Reply[], entity = target()) {
  const urls: string[] = [];
  const http: Pick<HttpClient, 'request'> = {
    async request(_method, url, init = {}) {
      const { pathname, search } = new URL(url);
      if (pathname === '/_ping') {
        return { status: 200, body: 'OK', headers: { 'api-version': '1.51' } as Record<string, string>, durationMs: 1 };
      }
      urls.push(`${pathname}${search}`);
      const reply = replies.shift();
      if (!reply) throw new PluginHttpError('HTTP_TIMEOUT', 'no answer');
      return {
        status: reply.status,
        body: Buffer.from(reply.body).toString(init.encoding ?? 'utf8'),
        headers: { 'content-type': reply.type ?? 'application/json' },
        ...(reply.truncated ? { truncated: true } : {}),
        durationMs: 1,
      };
    },
  };
  const context = {
    config: { host: '192.168.2.213' },
    secrets: {},
    http,
    tokens: createTokenCache(() => AT),
    now: () => AT,
    signal: new AbortController().signal,
  } as unknown as PluginContext<DockerConfig>;
  const query = plugin.queries?.[id];
  if (!query) throw new Error(`missing query ${id}`);
  return { urls, result: query.run(context, entity).then((answer) => query.result.parse(answer)) };
}

describe('parseLog', () => {
  it('reads frames of both streams, lines across frames and several lines in one', () => {
    // 200 bytes: the length byte 0xc8 would not survive UTF-8.
    const long = 'x'.repeat(200 - T.length - 2);
    const bytes = Buffer.concat([
      frame(1, `${T} ${long}\n`),
      frame(2, `${T} err`),
      frame(1, `${T} one\n${T} two\n`),
      frame(2, 'or\n'),
      frame(1, '\n'),
      frame(1, `${T} open end`),
    ]);
    expect(bytes[7]).toBe(200);
    expect(parseLog(bytes)).toEqual([
      { time: AT, stream: 'stdout', text: long },
      { time: AT, stream: 'stdout', text: 'one' },
      { time: AT, stream: 'stdout', text: 'two' },
      { time: AT, stream: 'stderr', text: 'error' },
      { time: null, stream: 'stdout', text: '' },
      { time: AT, stream: 'stdout', text: 'open end' },
    ]);
  });

  it('puts characters together that a frame boundary splits', () => {
    const [head, tail] = [Buffer.from('ä').subarray(0, 1), Buffer.from('ä\n').subarray(1)];
    expect(parseLog(Buffer.concat([frame(1, head), frame(1, tail)]))).toEqual([
      { time: null, stream: 'stdout', text: 'ä' },
    ]);
  });

  it('reads plain text of a TTY without a stream', () => {
    expect(parseLog(Buffer.from(`${T} a\r\n${T} b\r\n`))).toEqual([
      { time: AT, stream: null, text: 'a' },
      { time: AT, stream: null, text: 'b' },
    ]);
    expect(parseLog(Buffer.alloc(0))).toEqual([]);
  });

  it('ends at a cut or broken frame instead of running on', () => {
    const cut = frame(1, `${T} whole\n`);
    const lying = frame(1, 'abc');
    lying.writeUInt32BE(0xffffffff, 4);
    expect(parseLog(Buffer.concat([cut, lying])).map((line) => line.text)).toEqual(['whole', 'abc']);
    expect(parseLog(Buffer.concat([cut, Buffer.from('garbage without a header')]))).toHaveLength(1);
    expect(parseLog(Buffer.concat([cut, Buffer.from([1, 0, 0])]))).toHaveLength(1);
  });

  it('drops colours, titles, control and direction characters, and shortens long lines', () => {
    const text = '\u001b[31mred\u001b[0m \u001b]0;title\u0007a\u0000\u0008b\tc\u202e\u200b\u2028d';
    expect(parseLog(Buffer.from(text))[0]?.text).toBe('red ab\tcd');
    // A title without an end hides nothing.
    expect(parseLog(Buffer.from('\u001b]0;rest'))[0]?.text).toBe(']0;rest');
    expect(parseLog(Buffer.from('y'.repeat(5000)))[0]?.text).toBe(`${'y'.repeat(1000)}…`);
  });
});

describe('container.logs', () => {
  it('asks for the last lines only, never follows, and is for operators', async () => {
    const { urls, result } = run('container.logs', [
      { status: 200, body: frame(1, `${T} hi\n`), type: 'application/vnd.docker.multiplexed-stream' },
    ]);
    expect(await result).toEqual({ lines: [{ time: AT, stream: 'stdout', text: 'hi' }], tail: 200 });
    expect(urls).toEqual([`/v1.51/containers/${ID}/logs?stdout=true&stderr=true&timestamps=true&tail=200`]);
    expect(plugin.queries?.['container.logs']?.role).toBe('operator');
    expect(plugin.queries?.['container.logs']?.requests.map((rule) => rule.path)).toEqual([
      '/_ping',
      '/*/containers/*/logs',
    ]);
  });

  it('asks for fewer lines when the answer was cut, because the newest would be missing', async () => {
    const cut = { status: 200, body: 'old', truncated: true };
    const { urls, result } = run('container.logs', [cut, { status: 200, body: `${T} new\n` }]);
    expect(await result).toMatchObject({ lines: [{ text: 'new' }], tail: 40 });
    expect(urls[1]).toContain('tail=40');
    await expect(run('container.logs', [cut, cut]).result).rejects.toMatchObject({ code: 'LOGS_TOO_LARGE' });
  });

  it('names what went wrong and refuses unknown containers without a request', async () => {
    const html = 'text/html';
    for (const [reply, code] of [
      [{ status: 403, body: '<html>', type: html }, 'PROXY_DENIED_LOGS'],
      [{ status: 404, body: '{}' }, 'CONTAINER_NOT_FOUND'],
      [{ status: 501, body: '{}' }, 'LOGS_UNSUPPORTED'],
      [{ status: 500, body: '{}' }, 'DOCKER_ERROR'],
    ] as const) {
      await expect(run('container.logs', [reply]).result).rejects.toMatchObject({ code });
    }
    for (const attrs of [{ containerId: '../images/json' }, { containerId: undefined }, { type: 'vm' }]) {
      const { urls, result } = run('container.logs', [], target(attrs));
      await expect(result).rejects.toMatchObject({ code: 'TARGET_UNKNOWN' });
      expect(urls).toEqual([]);
    }
  });
});

describe('container.health', () => {
  const inspect = (health: unknown) =>
    JSON.stringify({
      Id: ID,
      State: { Status: 'running', ...(health === undefined ? {} : { Health: health }) },
      Config: { Env: ['DB_PASSWORD=hunter2'], Labels: { secret: 'hunter2' } },
      Args: ['--token', 'hunter2'],
    });
  const check = (second: number, ExitCode: number, Output: string) => ({
    Start: `2026-12-24T10:00:0${second}.000000000Z`,
    End: `2026-12-24T10:00:0${second}.250000000+00:00`,
    ExitCode,
    Output,
  });

  it('gives the checks, newest first, and nothing else of the container', async () => {
    const { urls, result } = run('container.health', [
      {
        status: 200,
        body: inspect({
          Status: 'unhealthy',
          FailingStreak: 1,
          Log: [check(1, 0, 'ok\n'), check(2, 7, `\u001b[31m${'e'.repeat(600)}`)],
        }),
      },
    ]);
    const answer = await result;
    const at = Date.UTC(2026, 11, 24, 10, 0, 0);
    expect(answer).toEqual({
      defined: true,
      failingStreak: 1,
      checks: [
        { startedAt: at + 2000, durationMs: 250, exitCode: 7, output: `${'e'.repeat(500)}…` },
        { startedAt: at + 1000, durationMs: 250, exitCode: 0, output: 'ok' },
      ],
    });
    expect(JSON.stringify(answer)).not.toContain('hunter2');
    expect(urls).toEqual([`/v1.51/containers/${ID}/json`]);
  });

  it('knows containers without a check, without a run, and with incomplete entries', async () => {
    const answer = (health: unknown) => run('container.health', [{ status: 200, body: inspect(health) }]).result;
    expect(await answer(undefined)).toEqual({ defined: false, failingStreak: 0, checks: [] });
    expect(await answer({ Status: 'none', Log: null })).toMatchObject({ defined: false });
    expect(await answer({ Status: 'starting', FailingStreak: 0, Log: null })).toMatchObject({ defined: true });
    expect(await answer({ Status: 'starting', Log: [{ Start: '0001-01-01T00:00:00Z' }] })).toMatchObject({
      checks: [{ startedAt: null, durationMs: null, exitCode: null, output: '' }],
    });
  });

  it('never quotes the answer in an error', async () => {
    for (const body of ['{"Env":["hunter2"', '{"State":"hunter2"}']) {
      const error = await run('container.health', [{ status: 200, body }]).result.catch((e: unknown) => e);
      expect(error).toMatchObject({ code: 'INVALID_RESPONSE' });
      expect(String(error)).not.toContain('hunter2');
    }
  });
});
