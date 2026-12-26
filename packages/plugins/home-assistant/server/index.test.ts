import { type HttpClient, type HttpResponse, type PluginContext, PluginHttpError, type TlsInfo } from '@rxf/sdk';
import { describe, expect, it } from 'vitest';
import type { HaConfig } from './config.ts';
import plugin from './index.ts';

const TOKEN = 'token-0123456789-0123456789';
const URL_HTTP = 'http://ha.test:8123';
const certificate = { origin: 'https://ha.test:8123', leafSha256: 'ab' } as TlsInfo;

type Answer = Error | (Partial<HttpResponse> & { json?: unknown });
const config = { json: { version: '2026.12.3', recovery_mode: false } };
const states = (...ids: string[]) => ({
  json: ids.map((entity_id) => ({ entity_id, state: 'on', attributes: { friendly_name: `Name of ${entity_id}` } })),
});

function ctx(answers: Record<string, Answer>, entities = ['light.desk'], url = URL_HTTP) {
  const calls: string[] = [];
  const http: Pick<HttpClient, 'request' | 'inspectTls'> = {
    async request(method, target, init) {
      const { origin, pathname } = new URL(target);
      expect(origin).toBe(new URL(url).origin);
      expect(init?.headers).toEqual({ authorization: `Bearer ${TOKEN}` });
      calls.push(`${method} ${pathname}`);
      const answer = answers[pathname];
      if (!answer) throw new Error(`no answer for ${pathname}`);
      if (answer instanceof Error) throw answer;
      const { json, ...rest } = answer;
      return { status: 200, headers: {}, body: JSON.stringify(json), durationMs: 1, ...rest };
    },
    inspectTls: async () => certificate,
  };
  const context = {
    config: { url, token: '', entities },
    secrets: { token: TOKEN },
    http,
    signal: new AbortController().signal,
  } as unknown as PluginContext<HaConfig>;
  return { context, calls };
}

const test = async (answers: Record<string, Answer>, entities?: string[], url?: string) => {
  const { ok, capabilities, tls } = await plugin.test(ctx(answers, entities, url).context);
  return { ok, tls, codes: capabilities.map(({ id, status, code }) => `${id} ${code ?? status}`) };
};

describe('config', () => {
  const valid = { url: URL_HTTP, token: TOKEN, entities: ['light.desk'] };
  const accepts = (more: Record<string, unknown>) => plugin.config.schema.safeParse({ ...valid, ...more }).success;

  it('takes an origin, a token and up to 200 different entity ids', () => {
    expect(accepts({})).toBe(true);
    expect(accepts({ url: 'https://home.example.net', entities: [] })).toBe(true);
    for (const url of ['ha.test:8123', `${URL_HTTP}/api`, `${URL_HTTP}?a=1`, 'http://a:b@ha.test', 'ws://ha.test']) {
      expect(accepts({ url })).toBe(false);
    }
    expect(accepts({ token: `${TOKEN}\r\nx: y` })).toBe(false);
    expect(accepts({ entities: ['light.desk', 'light.desk'] })).toBe(false);
    // One of these would make Home Assistant refuse the whole subscription.
    for (const id of ['all', 'light.desk_', 'light._desk', 'li__ght.desk', '_light.desk', 'light_.desk']) {
      expect(accepts({ entities: [id] })).toBe(false);
    }
    expect(accepts({ entities: ['input_boolean.a__b'] })).toBe(true);
    expect(accepts({ entities: Array.from({ length: 201 }, (_, i) => `light.l${i}`) })).toBe(false);
  });

  it('reaches one origin only, pinned with https', () => {
    expect(plugin.targets({ ...valid, url: `${URL_HTTP}/` })).toEqual([{ origin: URL_HTTP, tls: { mode: 'system' } }]);
    expect(plugin.targets({ ...valid, url: 'HTTPS://ha.test' })[0]).toMatchObject({ tls: { mode: 'tofu' } });
    expect(plugin.stream?.url({ ...valid, url: `${URL_HTTP}/` })).toBe(`${URL_HTTP}/api/websocket`);
  });
});

describe('test()', () => {
  it('names the version and the entities that are gone', async () => {
    const answers = { '/api/config': config, '/api/states': states('light.desk') };
    expect(await test(answers)).toMatchObject({ ok: true, codes: ['api ok', 'entities ok'] });
    expect(await test(answers, ['light.desk', 'light.gone'])).toMatchObject({
      ok: true,
      codes: ['api ok', 'entities ENTITY_NOT_FOUND'],
    });
    expect(await test(answers, ['light.gone'])).toMatchObject({ ok: false });
  });

  it('asks for a choice before the first activation', async () => {
    expect(await test({ '/api/config': config }, [])).toMatchObject({
      ok: false,
      codes: ['api ok', 'entities NO_ENTITIES'],
    });
  });

  it.each([
    ['TOKEN_INVALID', { status: 401 }],
    ['ADDRESS_BANNED', { status: 403 }],
    ['HTTP_STATUS', { status: 502 }],
    ['NOT_HOME_ASSISTANT', { body: '<html>' }],
    ['NOT_HOME_ASSISTANT', { json: { hello: 1 } }],
    ['CONNECTION_REFUSED', new PluginHttpError('CONNECTION_REFUSED', 'x')],
  ])('tells %s and asks nothing more', async (code, answer) => {
    const { context, calls } = ctx({ '/api/config': answer });
    const result = await plugin.test(context);
    expect(result).toMatchObject({ ok: false, capabilities: [{ id: 'api', code }] });
    expect(calls).toEqual(['GET /api/config']);
  });

  it('offers a self-signed certificate for confirmation', async () => {
    const answers = { '/api/config': new PluginHttpError('TLS_SELF_SIGNED', 'x') };
    expect((await test(answers, undefined, 'https://ha.test:8123')).tls).toEqual([certificate]);
  });

  it('can be used although the list is too long, but not when it fails', async () => {
    const truncated = { ...states('light.desk'), truncated: true };
    expect(await test({ '/api/config': config, '/api/states': truncated })).toMatchObject({
      ok: true,
      codes: ['api ok', 'entities LIST_TOO_LONG'],
    });
    expect(await test({ '/api/config': config, '/api/states': { status: 500 } })).toMatchObject({ ok: false });
  });
});

describe('choices', () => {
  it('lists what has a state, by name', async () => {
    const answer = states('switch.b', 'light.a', 'scene.evening', 'button.push', 'zone.home', 'Not.Valid');
    const { context } = ctx({ '/api/states': answer });
    expect(await plugin.options?.entities?.(context)).toEqual([
      { value: 'light.a', label: 'Name of light.a' },
      { value: 'switch.b', label: 'Name of switch.b' },
    ]);
  });

  it('stays within the limit of the core', async () => {
    const { context } = ctx({ '/api/states': states(...Array.from({ length: 700 }, (_, i) => `light.l${i}`)) });
    expect(await plugin.options?.entities?.(context)).toHaveLength(500);
  });
});
