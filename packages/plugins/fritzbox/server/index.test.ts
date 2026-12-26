import {
  createTokenCache,
  type HttpClient,
  type HttpResponse,
  matchesRule,
  type NetClient,
  type PluginContext,
  PluginHttpError,
  type RequestRule,
} from '@rxf/sdk';
import { describe, expect, it } from 'vitest';
import { FritzError, openSession, parseElements } from './api.ts';
import { parseCalls } from './calls.ts';
import type { FritzConfig } from './config.ts';
import { authorization, parseChallenge } from './digest.ts';
import plugin, { rightsOf } from './index.ts';

const NOW = Date.UTC(2026, 11, 26, 12);
const PASSWORD = 'a long & random password';
const PUBLIC_IP = '203.0.113.7';
const SID = '0123456789abcdef';

type Values = Record<string, string>;
type Answer = Values | { status: number; fault?: number } | Error;

/** Values of a FRITZ!Box 7590, named as in its service descriptions. */
const answers: Record<string, Answer> = {
  'DeviceInfo#GetInfo': {
    NewManufacturerName: 'AVM',
    NewModelName: 'FRITZ!Box 7590',
    NewSerialNumber: '989BCB2B93B0',
    NewSoftwareVersion: '154.08.20',
    NewUpTime: '2518179',
    NewDeviceLog: `26.12.26 10:00:00 Internetverbindung hergestellt. IP-Adresse: ${PUBLIC_IP}`,
  },
  'UserInterface#GetInfo': { 'NewX_AVM-DE_Version': '', NewUpgradeAvailable: '0' },
  'LANConfigSecurity#X_AVM-DE_GetCurrentUser': {
    'NewX_AVM-DE_CurrentUsername': 'rxf-admin',
    'NewX_AVM-DE_CurrentUserRights':
      '<rights><path>BoxAdmin</path><access>readwrite</access><path>Phone</path><access>none</access></rights>',
  },
  'Layer3Forwarding#GetDefaultConnectionService': { NewDefaultConnectionService: '1.WANPPPConnection.1' },
  'WANPPPConnection#GetInfo': {
    NewConnectionStatus: 'Connected',
    NewUptime: '57199',
    NewExternalIPAddress: PUBLIC_IP,
    NewUserName: 'account@provider.example',
  },
  'WANIPConnection#GetInfo': { NewConnectionStatus: 'Connected', NewUptime: '10', NewExternalIPAddress: PUBLIC_IP },
  'WANCommonInterfaceConfig#GetCommonLinkProperties': {
    NewWANAccessType: 'DSL',
    NewLayer1UpstreamMaxBitRate: '51805000',
    NewLayer1DownstreamMaxBitRate: '318557000',
    NewPhysicalLinkStatus: 'Up',
  },
  'WANDSLInterfaceConfig#GetInfo': { NewDownstreamNoiseMargin: '80', NewUpstreamNoiseMargin: '65' },
  'X_AVM-DE_OnTel#GetCallList': { NewCallListURL: `http://fritz.box:49000/calllist.lua?sid=${SID}` },
};

const xmlOf = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** A box that checks every sign-in like the real one: it hashes on its own and refuses reused counts. */
function box(
  changes: Record<string, Answer> = {},
  options: {
    password?: string;
    reply401?: string;
    list?: { status?: number; body: string };
    rules?: RequestRule[];
  } = {},
) {
  const all = { ...answers, ...changes };
  const seen: { key: string; signedIn: boolean }[] = [];
  let nonces = 0;
  let count = 0;
  const http: HttpClient = {
    async request(method, url, init) {
      const { origin, pathname } = new URL(url);
      expect(origin).toBe('https://192.168.178.1:49443');
      expect(
        (options.rules ?? plugin.requests.collect).some((rule) => matchesRule(rule, method, pathname, init?.headers)),
        pathname,
      ).toBe(true);
      if (method === 'GET') {
        seen.push({ key: url.slice(origin.length), signedIn: init?.headers?.authorization !== undefined });
        return { status: options.list?.status ?? 200, headers: {}, body: options.list?.body ?? '', durationMs: 1 };
      }
      const soapaction = init?.headers?.soapaction ?? '';
      const key = soapaction.replace('urn:dslforum-org:service:', '').replace(':1#', '#');
      const [service, action] = key.split('#');
      // Writing actions share these paths, e.g. ForceTermination.
      expect(action).toMatch(/^(?:X_AVM-DE_)?Get/);
      expect(init?.body).toContain(`<u:${action} xmlns:u="urn:dslforum-org:service:${service}:1"></u:${action}>`);
      const reply = (status: number, body = '', headers = {}): HttpResponse => ({
        status,
        headers,
        body,
        durationMs: 1,
      });

      const header = init?.headers?.authorization;
      const challenge = parseChallenge(`Digest realm="F!Box SOAP-Auth", nonce="N${nonces}", algorithm=MD5, qop="auth"`);
      if (!challenge) throw new Error('no challenge');
      count += 1;
      const right =
        header &&
        authorization(challenge, {
          method,
          uri: pathname,
          username: 'rxf-admin',
          password: options.password ?? PASSWORD,
          count,
          cnonce: /cnonce="([^"]+)"/.exec(header)?.[1] ?? '',
        });
      seen.push({ key, signedIn: header !== undefined });
      if (!header || header !== right) {
        nonces += 1;
        count = 0;
        const fresh = `Digest realm="F!Box SOAP-Auth", nonce="N${nonces}", algorithm=MD5, qop="auth"`;
        return reply(401, '', { 'www-authenticate': (header && options.reply401) || fresh });
      }
      const answer = all[key];
      if (!answer) throw new Error(`no answer for ${key}`);
      if (answer instanceof Error) throw answer;
      if ('status' in answer && typeof answer.status === 'number') {
        const { fault } = answer as { fault?: number };
        return reply(
          answer.status,
          fault ? `<detail><UPnPError><errorCode>${fault}</errorCode></UPnPError></detail>` : '',
        );
      }
      const values = Object.entries(answer as Values).map(([name, value]) => `<${name}>${xmlOf(value)}</${name}>`);
      return reply(200, `<s:Body><u:${action}Response>\n${values.join('\n')}\n</u:${action}Response></s:Body>`);
    },
    inspectTls: async (origin) =>
      ({ origin, fingerprint256: 'AA', spkiSha256: 'BB' }) as unknown as Awaited<ReturnType<HttpClient['inspectTls']>>,
    close: async () => {},
  };
  return { http, seen };
}

function ctx({ http }: { http: HttpClient }): PluginContext<FritzConfig> {
  const unexpected = async (): Promise<never> => {
    throw new Error('unexpected');
  };
  const net: NetClient = { tcp: unexpected, connect: unexpected, tls: unexpected, dns: unexpected, ping: unexpected };
  return {
    config: { host: '192.168.178.1', username: 'rxf-admin', password: '', tlsMode: 'tofu' },
    secrets: { password: PASSWORD },
    http,
    net,
    tokens: createTokenCache(() => NOW),
    log: { info() {}, warn() {}, error() {} },
    now: () => NOW,
    signal: new AbortController().signal,
  };
}

const run = async (id: 'internet' | 'box', device: { http: HttpClient }) => {
  const collector = Array.isArray(plugin.collectors) ? plugin.collectors.find((c) => c.id === id) : undefined;
  if (!collector) throw new Error(id);
  return collector.run(ctx(device));
};

describe('config', () => {
  const parse = (more: object) =>
    plugin.config.schema.safeParse({
      host: '192.168.178.1',
      username: 'rxf-admin',
      password: PASSWORD,
      tlsMode: 'tofu',
      ...more,
    }).success;

  it('takes an address, as fritz.box may lead to the internet, and users the digest can carry', () => {
    expect(['192.168.178.1', 'fd00::1'].map((host) => parse({ host }))).toEqual([true, true]);
    for (const host of ['', 'fritz.box', 'http://192.168.178.1', '192.168.178.1:49000', 'fe80::1%eth0']) {
      expect(parse({ host }), host).toBe(false);
    }
    for (const username of ['', 'a:b', 'a"b', 'a\\b', 'a\nb', 'jörg'])
      expect(parse({ username }), username).toBe(false);
    expect(parse({ username: 'rxf admin-1!#~[]' })).toBe(true);
    expect(parse({ tlsMode: 'insecure' })).toBe(false);
  });

  it('talks to the two ports of TR-064 only', () => {
    const cfg = { host: 'fd00::1', username: 'u', password: '', tlsMode: 'tofu' } as const;
    expect(plugin.targets(cfg)).toEqual([{ origin: 'https://[fd00::1]:49443', tls: { mode: 'tofu' } }]);
    expect(plugin.targets({ ...cfg, tlsMode: 'off' })).toEqual([
      { origin: 'http://[fd00::1]:49000', tls: { mode: 'system' } },
    ]);
  });
});

describe('session', () => {
  it('signs in once and uses the nonce for all further requests', async () => {
    const device = box();
    await run('internet', device);
    expect(device.seen.map((call) => call.signedIn)).toEqual([false, true, true, true, true]);
  });

  it('tries a rejected password exactly once, whatever comes after it', async () => {
    const device = box({}, { password: 'another password' });
    await expect(run('internet', device)).rejects.toMatchObject({
      name: 'CredentialsRejectedError',
      code: 'AUTH_INVALID',
    });
    expect(device.seen).toHaveLength(2);
  });

  it('does not take a nonce that ran out for a wrong password', async () => {
    const reply401 = 'Digest realm="F!Box SOAP-Auth", nonce="X", algorithm=MD5, qop="auth", stale=true';
    const device = box({}, { password: 'another password', reply401 });
    const error = await run('internet', device).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(FritzError);
    expect(error).toMatchObject({ code: 'AUTH_STALE' });
    expect(device.seen).toHaveLength(2);
  });

  it('sends no password when the box asks for something else than digest', async () => {
    const device = box();
    const { request } = device.http;
    const seen: (string | undefined)[] = [];
    device.http.request = async (method, url, init) => {
      seen.push(init?.headers?.authorization);
      const answer = await request(method, url, init);
      return { ...answer, headers: { 'www-authenticate': 'Basic realm="x"' } };
    };
    await expect(run('box', device)).rejects.toMatchObject({ code: 'AUTH_UNSUPPORTED' });
    expect(seen).toEqual([undefined]);
  });

  it('names failures by code and never repeats what the box or the user said', async () => {
    const read = (answer: Answer) => openSession(ctx(box({ 'DeviceInfo#GetInfo': answer })))('box');
    for (const [answer, code] of [
      [{ status: 500, fault: 606 }, 'RIGHT_MISSING'],
      [{ status: 500, fault: 401 }, 'NOT_SUPPORTED'],
      [{ status: 404 }, 'NOT_SUPPORTED'],
      [{ status: 500, fault: 820 }, 'SOAP_FAULT'],
      [{ status: 503 }, 'HTTP_STATUS'],
    ] as const) {
      const error = await read(answer).catch((e: unknown) => e);
      expect(error).toMatchObject({ code });
      expect((error as Error).message).not.toMatch(/rxf-admin|password/);
    }
  });
});

describe('parseElements', () => {
  it('reads flat arguments with entities and ignores everything else', () => {
    expect(
      parseElements(
        '<u:X><NewA>1 &amp; &lt;2&gt; &#228;&#xE4;</NewA><NewX_AVM-DE_Version></NewX_AVM-DE_Version><other>x</other><NewB>open',
      ),
    ).toEqual({ NewA: '1 & <2> ää', 'NewX_AVM-DE_Version': '' });
    expect(parseElements('<NewA>&amp;lt;</NewA>').NewA).toBe('&lt;');
    expect(parseElements('<NewA>&#x110000;&unknown;</NewA>').NewA).toBe('&unknown;');
  });

  it('stays fast on a large broken answer', () => {
    const started = performance.now();
    parseElements('<NewA>'.repeat(170_000));
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

describe('internet', () => {
  it('reports the connection and the line, without the public address or the account', async () => {
    const result = await run('internet', box());
    expect(result.entities).toEqual([
      {
        kind: 'Service',
        externalId: 'wan',
        name: 'Internet',
        status: 'ok',
        attrs: {
          connectedS: 57_199,
          access: 'dsl',
          linkUp: true,
          downMbps: 318.557,
          upMbps: 51.805,
          marginDownDb: 8,
          marginUpDb: 6.5,
        },
      },
    ]);
    expect(result.metrics.map((m) => [m.name, m.unit, m.value])).toEqual([
      ['fritzbox.line_down_mbps', 'Mbit/s', 318.557],
      ['fritzbox.line_up_mbps', 'Mbit/s', 51.805],
      ['fritzbox.noise_margin_down_db', 'dB', 8],
      ['fritzbox.noise_margin_up_db', 'dB', 6.5],
    ]);
    expect(JSON.stringify(result)).not.toMatch(new RegExp(`${PUBLIC_IP}|provider`));
  });

  it('knows cable, where the box has neither PPPoE nor DSL', async () => {
    const device = box({
      'Layer3Forwarding#GetDefaultConnectionService': { NewDefaultConnectionService: '1.WANIPConnection.1' },
      'WANCommonInterfaceConfig#GetCommonLinkProperties': { NewWANAccessType: 'X_AVM-DE_Cable' },
    });
    const { entities, metrics } = await run('internet', device);
    expect(entities[0]).toMatchObject({
      status: 'ok',
      attrs: { access: 'cable', connectedS: 10, downMbps: null, marginDownDb: null, linkUp: null },
    });
    expect(metrics).toEqual([]);
    expect(device.seen.map((call) => call.key)).not.toContain('WANDSLInterfaceConfig#GetInfo');
  });

  it('turns every state of the connection into a status', async () => {
    const status = async (state: string) => {
      const wan = { NewConnectionStatus: state, NewUptime: '5' };
      const [entity] = (await run('internet', box({ 'WANPPPConnection#GetInfo': wan }))).entities;
      return [entity?.status, entity?.statusReason, entity?.attrs?.connectedS];
    };
    expect(await status('Connected')).toEqual(['ok', undefined, 5]);
    expect(await status('Connecting')).toEqual(['warn', 'WAN_CONNECTING', null]);
    expect(await status('Disconnected')).toEqual(['crit', 'WAN_DOWN', null]);
    expect(await status('Unconfigured')).toEqual(['unknown', 'WAN_UNCONFIGURED', null]);
    expect(await status('constructor')).toEqual(['unknown', 'WAN_UNKNOWN', null]);
  });

  it('does without the line when the box does not tell, but not without an answering box', async () => {
    const link = 'WANCommonInterfaceConfig#GetCommonLinkProperties';
    const [entity] = (await run('internet', box({ [link]: { status: 500, fault: 401 } }))).entities;
    expect(entity).toMatchObject({ status: 'ok', attrs: { access: null, downMbps: null, linkUp: null } });
    const gone = new PluginHttpError('HTTP_TIMEOUT', 'no answer');
    await expect(run('internet', box({ [link]: gone }))).rejects.toMatchObject({ code: 'HTTP_TIMEOUT' });
    const right = box({ 'WANPPPConnection#GetInfo': { status: 500, fault: 606 } });
    await expect(run('internet', right)).rejects.toMatchObject({ code: 'RIGHT_MISSING' });
  });

  it('ignores numbers that make no sense', async () => {
    const [entity] = (
      await run(
        'internet',
        box({
          'WANPPPConnection#GetInfo': { NewConnectionStatus: 'Connected', NewUptime: '999999999999999' },
          'WANDSLInterfaceConfig#GetInfo': { NewDownstreamNoiseMargin: '-15', NewUpstreamNoiseMargin: '1e3' },
        }),
      )
    ).entities;
    expect(entity?.attrs).toMatchObject({ connectedS: null, marginDownDb: -1.5, marginUpDb: null });
  });
});

describe('box', () => {
  it('reports model, firmware and update, without serial number and event log', async () => {
    const result = await run('box', box());
    expect(result.entities).toEqual([
      {
        kind: 'Host',
        externalId: 'box',
        name: 'FRITZ!Box 7590',
        status: 'ok',
        attrs: { model: 'FRITZ!Box 7590', firmware: '154.08.20', uptimeS: 2_518_179, update: null },
      },
    ]);
    expect(JSON.stringify(result)).not.toMatch(new RegExp(`989BCB|${PUBLIC_IP}`));
    const update = { 'UserInterface#GetInfo': { 'NewX_AVM-DE_Version': '8.21' } };
    expect((await run('box', box(update))).entities[0]?.attrs?.update).toBe('8.21');
    const bare = { 'UserInterface#GetInfo': { status: 404 }, 'DeviceInfo#GetInfo': {} };
    expect((await run('box', box(bare))).entities[0]).toMatchObject({ name: 'FRITZ!Box', attrs: { uptimeS: null } });
  });
});

describe('requests', () => {
  it('allows no writing action, though it goes to the same path', () => {
    const allowed = (soapaction: string) =>
      plugin.requests.collect.some((rule) =>
        matchesRule(rule, 'POST', '/upnp/control/wanpppconn1', {
          soapaction: `urn:dslforum-org:service:${soapaction}`,
        }),
      );
    expect(allowed('WANPPPConnection:1#GetInfo')).toBe(true);
    expect(allowed('WANPPPConnection:1#ForceTermination')).toBe(false);
    // The call list is no business of the collectors.
    expect(plugin.requests.collect.some((rule) => /OnTel|calllist/.test(JSON.stringify(rule)))).toBe(false);
  });
});

describe('calls', () => {
  const query = plugin.queries?.['box.calls'];
  if (!query) throw new Error('no query');
  const target = { kind: 'Host' as const, externalId: 'box', name: 'FRITZ!Box 7590', attrs: {} };
  const ask = async (device: { http: HttpClient }) => query.result.parse(await query.run(ctx(device), target));
  const call = (values: Values) =>
    `<Call>\n${Object.entries(values)
      .map(([name, value]) => `<${name}>${xmlOf(value)}</${name}>`)
      .join('\n')}\n</Call>`;
  const list = (...calls: string[]) =>
    `<?xml version="1.0" encoding="UTF-8"?>\n<root><timestamp>1</timestamp>${calls.join('')}</root>`;
  const incoming = {
    Id: '7',
    Type: '1',
    Caller: '03023125001',
    Called: 'SIP: 03023125003',
    CalledNumber: '03023125003',
    Name: 'Müller & Söhne',
    Numbertype: 'sip',
    Device: 'Wohnzimmer',
    Port: '10',
    Date: '26.12.26 10:15',
    Duration: '1:05',
    Count: '',
    Path: '/download.lua?path=/data/tam/rec/rec.0.000',
  };

  it('reads the list with the session of the box, from its configured address only', async () => {
    const device = box({}, { rules: query.requests, list: { body: list(call(incoming)) } });
    expect(await ask(device)).toEqual({
      calls: [
        {
          type: 'incoming',
          name: 'Müller & Söhne',
          number: '03023125001',
          device: 'Wohnzimmer',
          at: '2026-12-26T10:15',
          minutes: 65,
        },
      ],
    });
    expect(device.seen.map((request) => request.key)).toEqual([
      'DeviceInfo#GetInfo',
      'DeviceInfo#GetInfo',
      'X_AVM-DE_OnTel#GetCallList',
      `/calllist.lua?sid=${SID}&max=100`,
    ]);
  });

  it('passes on neither own numbers nor the path of a voice message', async () => {
    const outgoing = {
      ...incoming,
      Type: '3',
      Caller: 'SIP: 03023125003',
      CallerNumber: '03023125003',
      Called: '03023125002',
    };
    const answer = await ask(box({}, { rules: query.requests, list: { body: list(call(incoming), call(outgoing)) } }));
    expect(answer.calls).toMatchObject([{ number: '03023125001' }, { type: 'outgoing', number: '03023125002' }]);
    expect(JSON.stringify(answer)).not.toMatch(/03023125003|download/);
  });

  it('copes with hidden numbers, missed calls and values that make no sense', () => {
    const read = (values: Values) => parseCalls(list(call(values)))[0];
    expect(read({ Type: '2', Caller: '', Name: '', Date: '31.02.26 10:15', Duration: '0:01' })).toEqual({
      type: 'missed',
      name: null,
      number: null,
      device: null,
      at: null,
      minutes: null,
    });
    expect(read({ Type: '77', Caller: '1\u202e2', Date: '26.12.26 24:00' })).toMatchObject({
      type: 'other',
      number: null,
      at: null,
    });
    expect(read({ Type: '2', Caller: '1\u202e2' })?.number).toBe('12');
    expect(['9', '10', '11'].map((Type) => read({ Type })?.type)).toEqual([
      'incomingActive',
      'rejected',
      'outgoingActive',
    ]);
    expect(read({ Type: '1', Duration: '0:61' })?.minutes).toBeNull();
  });

  it('takes an empty list, at most 100 calls, and no half ones', () => {
    expect(parseCalls(list())).toEqual([]);
    expect(parseCalls(list(...Array.from({ length: 120 }, () => call(incoming))))).toHaveLength(100);
    expect(parseCalls(`<root>${call(incoming)}<Call><Type>2</Type>`)).toHaveLength(1);
    const started = performance.now();
    parseCalls(`<root>${'<Call>'.repeat(170_000)}`);
    parseCalls(`<root>${'<Call><Name>'.repeat(80_000)}</Call>`);
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it('does not take a refused call list for a wrong password, but a wrong password for one', async () => {
    const device = box({}, { rules: query.requests });
    const { request } = device.http;
    device.http.request = async (method, url, init) =>
      init?.headers?.soapaction?.endsWith('#GetCallList')
        ? { status: 401, headers: { 'www-authenticate': 'Digest realm="r", nonce="n"' }, body: '', durationMs: 1 }
        : request(method, url, init);
    await expect(ask(device)).rejects.toMatchObject({ name: 'FritzError', code: 'RIGHT_MISSING' });
    const wrong = box({}, { rules: query.requests, password: 'another password' });
    await expect(ask(wrong)).rejects.toMatchObject({ name: 'CredentialsRejectedError', code: 'AUTH_INVALID' });
    expect(wrong.seen).toHaveLength(2);
  });

  it('names what is wrong without the session id', async () => {
    const key = 'X_AVM-DE_OnTel#GetCallList';
    const failure = (changes: Record<string, Answer>, body = list(), status = 200) =>
      ask(box(changes, { rules: query.requests, list: { body, status } })).catch((e: unknown) => e);
    expect(await failure({ [key]: { status: 500, fault: 606 } })).toMatchObject({ code: 'RIGHT_MISSING' });
    for (const NewCallListURL of [
      '',
      'http://x/calllist.lua',
      `http://x/?sid=${'0'.repeat(16)}`,
      `http://x/?sid=${SID}/..`,
    ]) {
      expect(await failure({ [key]: { NewCallListURL } }), NewCallListURL).toMatchObject({ code: 'UNEXPECTED_ANSWER' });
    }
    expect(await failure({}, '<html>login</html>')).toMatchObject({ code: 'UNEXPECTED_ANSWER' });
    const error = await failure({}, '', 403);
    expect(error).toMatchObject({ code: 'HTTP_STATUS' });
    expect((error as Error).message).not.toContain(SID);
  });
});

describe('test', () => {
  const test = (device: { http: HttpClient }) => plugin.test(ctx(device));

  it('names the box and the state of the connection', async () => {
    expect(await test(box())).toEqual({
      ok: true,
      capabilities: [
        { id: 'box', status: 'ok', message: 'FRITZ!Box 7590 154.08.20' },
        { id: 'internet', status: 'ok', message: 'Connected' },
      ],
    });
  });

  it('points out rights the plugin does not need, and works without knowing them', async () => {
    const key = 'LANConfigSecurity#X_AVM-DE_GetCurrentUser';
    const rights =
      '<rights><path>BoxAdmin</path><access>readwrite</access><path>NAS</path><access>readonly</access></rights>';
    const more = await test(box({ [key]: { 'NewX_AVM-DE_CurrentUserRights': rights } }));
    expect(more.ok).toBe(true);
    expect(more.capabilities.at(-1)).toEqual({
      id: 'rights',
      status: 'excessive',
      code: 'RIGHTS_UNUSED',
      message: 'NAS',
    });
    for (const answer of [{ status: 404 }, new PluginHttpError('HTTP_TIMEOUT', 'no answer')]) {
      expect(await test(box({ [key]: answer }))).toMatchObject({ ok: true, capabilities: [{}, {}] });
    }
    expect(rightsOf(rights).get('BoxAdmin')).toBe('readwrite');
    const phone = '<rights><path>Phone</path><access>readwrite</access></rights>';
    const calls = await test(box({ [key]: { 'NewX_AVM-DE_CurrentUserRights': phone } }));
    expect(calls.capabilities.at(-1)).toEqual({ id: 'calls', status: 'ok' });
  });

  it('stops at the first problem', async () => {
    const wrong = box({}, { password: 'another password' });
    expect(await test(wrong)).toMatchObject({ ok: false, capabilities: [{ id: 'box', code: 'AUTH_INVALID' }] });
    expect(wrong.seen).toHaveLength(2);
    const right = await test(box({ 'WANPPPConnection#GetInfo': { status: 500, fault: 606 } }));
    expect(right).toMatchObject({ ok: false });
    expect(right.capabilities.at(-1)).toMatchObject({ id: 'internet', status: 'missing', code: 'RIGHT_MISSING' });
  });

  it('shows the certificate to trust before any sign-in', async () => {
    const device = box();
    device.http.request = async () => {
      throw new PluginHttpError('TLS_SELF_SIGNED', 'self-signed');
    };
    expect(await test(device)).toMatchObject({
      ok: false,
      capabilities: [{ id: 'box', status: 'failed', code: 'TLS_SELF_SIGNED' }],
      tls: [{ origin: 'https://192.168.178.1:49443' }],
    });
  });
});
