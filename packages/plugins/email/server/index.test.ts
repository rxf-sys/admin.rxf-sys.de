import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { type AddressInfo, createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSecureContext, getCACertificates, setDefaultCACertificates, TLSSocket } from 'node:tls';
import { createNetClient, createTokenCache, type HttpClient, type PluginContext } from '@rxf/sdk';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EmailConfig } from './config.ts';
import plugin from './index.ts';

const PASSWORD = 'smtp-secret';
let dir: string;
let key: Buffer;
let cert: Buffer;
const systemCas = getCACertificates('default');

/** What the fake server saw and how it behaves. */
let seen: { login: string | null; secure: boolean; recipients: string[]; data: string };
let mode: { starttls: boolean; auth: boolean; reject: RegExp | null; silent: boolean };
const servers: Server[] = [];
const ports = { starttls: 0, tls: 0 };

/** A small SMTP server: STARTTLS or TLS from the start, AUTH PLAIN, one message per connection. */
function session(socket: Socket, secure: boolean) {
  let buffer = '';
  let inData = false;
  const say = (line: string) => socket.write(`${line}\r\n`);
  const command = (line: string) => {
    const verb = line.slice(0, 4).toUpperCase();
    if (verb === 'EHLO') {
      say('250-fake');
      if (!secure && mode.starttls) say('250-STARTTLS');
      if (mode.auth) say('250-AUTH PLAIN');
      say('250 8BITMIME');
    } else if (verb === 'STAR') {
      if (!mode.starttls) return say('502 not supported');
      say('220 go');
      socket.removeAllListeners('data');
      session(new TLSSocket(socket, { isServer: true, secureContext: createSecureContext({ key, cert }) }), true);
    } else if (verb === 'AUTH') {
      if (!mode.auth) return say('502 not supported');
      const [, user, pass] = Buffer.from(line.split(' ')[2] ?? '', 'base64')
        .toString()
        .split('\u0000');
      seen.login = user ?? null;
      seen.secure = secure;
      say(pass === PASSWORD ? '235 ok' : `535 wrong password for ${user}`);
    } else if (verb === 'RCPT') {
      if (mode.reject?.test(line)) return say('550 unknown user');
      seen.recipients.push(line);
      say('250 ok');
    } else if (verb === 'DATA') {
      inData = true;
      say('354 go');
    } else say(verb === 'QUIT' ? '221 bye' : '250 ok');
  };
  socket.on('error', () => {});
  socket.on('data', (chunk) => {
    buffer += chunk.toString();
    for (let end = buffer.indexOf('\r\n'); end >= 0; end = buffer.indexOf('\r\n')) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      if (!inData) command(line);
      else if (line === '.') {
        inData = false;
        say('250 queued');
      } else seen.data += `${line}\n`;
    }
  });
  return say;
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'rxf-smtp-'));
  const files = ['-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem')];
  const subject = ['-subj', '/CN=mail.example', '-addext', 'subjectAltName=DNS:mail.example'];
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', ...files, ...subject], {
    stdio: 'ignore',
  });
  key = readFileSync(join(dir, 'key.pem'));
  cert = readFileSync(join(dir, 'cert.pem'));
  for (const kind of ['starttls', 'tls'] as const) {
    const server = createServer((socket) => {
      socket.on('error', () => {});
      if (mode.silent) return;
      const secure = kind === 'tls';
      const stream = secure
        ? new TLSSocket(socket, { isServer: true, secureContext: createSecureContext({ key, cert }) })
        : socket;
      session(stream, secure)('220 fake');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    ports[kind] = (server.address() as AddressInfo).port;
    servers.push(server);
  }
});

afterAll(() => {
  for (const server of servers) server.close();
  setDefaultCACertificates(systemCas);
  rmSync(dir, { recursive: true });
});

beforeEach(() => {
  seen = { login: null, secure: false, recipients: [], data: '' };
  mode = { starttls: true, auth: true, reject: null, silent: false };
  setDefaultCACertificates([...systemCas, cert.toString()]);
});

function ctx(over: Partial<EmailConfig> = {}, password = PASSWORD, signal = new AbortController().signal) {
  const config: EmailConfig = {
    host: 'mail.example',
    port: ports[over.security ?? 'starttls'],
    security: 'starttls',
    username: 'robin',
    from: 'admin@mail.example',
    to: ['a@mail.example', 'b@mail.example'],
    ...over,
  };
  expect(plugin.config.schema.safeParse(config).success).toBe(true);
  const context: PluginContext<EmailConfig> = {
    config,
    secrets: password ? { password } : {},
    http: {} as HttpClient,
    net: createNetClient({
      targets: plugin.targets(config),
      timeoutMs: 1000,
      allowBlockedAddresses: true,
      lookup: (_host, options, callback) =>
        options.all ? callback(null, [{ address: '127.0.0.1', family: 4 }] as never) : callback(null, '127.0.0.1', 4),
    }),
    log: { info() {}, warn() {}, error() {} },
    now: () => 0,
    tokens: createTokenCache(() => 0),
    signal,
  };
  return { context };
}
const send = (context: PluginContext<EmailConfig>, title = 'Alarm für Küche', text = 'Erste Zeile\nÄ\n') =>
  plugin.channel?.send(context, { title, text });
const failure = async (over: Partial<EmailConfig> = {}, password = PASSWORD) =>
  (await plugin.test(ctx(over, password).context)).capabilities[0];

describe('email', () => {
  it.each(['starttls', 'tls'] as const)('signs in and sends over %s', async (security) => {
    const { context } = ctx({ security });
    expect(await plugin.test(context)).toEqual({ ok: true, capabilities: [{ id: 'login', status: 'ok' }] });
    await send(context);
    expect(seen).toMatchObject({ login: 'robin', secure: true });
    expect(seen.recipients).toHaveLength(2);
    expect(seen.data).toMatch(/^Subject: =\?UTF-8\?/m);
    expect(seen.data).toMatch(/^Auto-Submitted: auto-generated$/m);
    expect(seen.data).toMatch(/^To: a@mail\.example, b@mail\.example$/m);
  });

  it('never signs in or sends without encryption', async () => {
    mode.starttls = false;
    expect((await failure())?.status).toBe('failed');
    await expect(send(ctx().context)).rejects.toMatchObject({ code: expect.stringMatching(/^(TLS|SMTP)_/) });
    expect(seen).toEqual({ login: null, secure: false, recipients: [], data: '' });
  });

  it('checks the certificate against system trust and host name', async () => {
    setDefaultCACertificates(systemCas);
    expect(await failure()).toMatchObject({ code: 'TLS_SELF_SIGNED' });
    expect(await failure({ security: 'tls' })).toMatchObject({ code: 'TLS_SELF_SIGNED' });
    setDefaultCACertificates([...systemCas, cert.toString()]);
    expect(await failure({ host: 'other.example' })).toMatchObject({ code: 'TLS_HOSTNAME' });
    expect(seen.login).toBeNull();
  });

  it('reports a refused login without the words of the server', async () => {
    expect(await failure({}, 'wrong')).toEqual({ id: 'login', status: 'failed', code: 'SMTP_AUTH_FAILED' });
    const error = await send(ctx({}, 'wrong').context)?.catch((e: Error) => e);
    expect(error).toMatchObject({ code: 'SMTP_AUTH_FAILED' });
    expect(String(error)).not.toContain('robin');
  });

  it('works without a login, but does not skip one that is configured', async () => {
    mode.auth = false;
    const { username: _none, ...anonymous } = ctx().context.config;
    const { context } = ctx();
    await send({ ...context, config: anonymous, secrets: {} });
    expect(seen.data).toContain('Subject:');
    await expect(send(context)).rejects.toMatchObject({ code: 'SMTP_AUTH_FAILED' });
  });

  it('fails when nobody gets the message, and counts who does not', async () => {
    mode.reject = /b@/;
    const { context } = ctx();
    expect(await send(context)).toEqual({ refused: 1 });
    mode.reject = /@/;
    await expect(send(context)).rejects.toMatchObject({ code: 'SMTP_ADDRESS_REJECTED' });
  });

  it('does not let a title add headers', async () => {
    await send(ctx().context, 'x\r\nBcc: evil@mail.example');
    expect(seen.data).not.toMatch(/^Bcc:/m);
    expect(seen.recipients).toHaveLength(2);
  });

  it('gives up on abort, and maps connection problems', async () => {
    mode.silent = true;
    const controller = new AbortController();
    const pending = send(ctx({}, PASSWORD, controller.signal).context);
    setTimeout(() => controller.abort(), 20);
    await expect(pending).rejects.toMatchObject({ code: expect.stringMatching(/^(SMTP|CONNECT)_/) });
    expect(await failure({ port: 1 })).toMatchObject({ code: 'CONNECTION_REFUSED' });
  });

  it('accepts only addresses and host names in the config', () => {
    const { config } = ctx().context;
    const ok = (over: object) => plugin.config.schema.safeParse({ ...config, ...over }).success;
    expect(ok({ from: 'a@x.example\r\nBcc: b@x.example' })).toBe(false);
    expect(ok({ to: [] })).toBe(false);
    expect(ok({ host: 'user@mail.example' })).toBe(false);
    expect(ok({ host: 'mail.example/x' })).toBe(false);
    expect(ok({ security: 'none' })).toBe(false);
  });
});
