import { execFileSync } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer as createHttpServer, type IncomingMessage, type Server } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PluginHttpError, StreamError } from './errors.ts';
import { type DeviceSocket, type DeviceSocketOptions, openDeviceSocket } from './stream.ts';

/** One frame as a server sends it: unmasked, final. */
function frame(payload: Buffer | string, opcode = 1): Buffer {
  const data = Buffer.from(payload);
  const head = Buffer.alloc(data.length < 126 ? 2 : 10);
  head[0] = 0x80 | opcode;
  if (data.length < 126) head[1] = data.length;
  else {
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(data.length), 2);
  }
  return Buffer.concat([head, data]);
}

/** Text of a short, masked client frame. */
function unmask(data: Buffer): string {
  const length = (data[1] as number) & 0x7f;
  const mask = data.subarray(2, 6);
  return Buffer.from(data.subarray(6, 6 + length).map((byte, i) => byte ^ (mask[i % 4] as number))).toString();
}

let servers: Server[];
let httpUrl: string;
let httpsUrl: string;
let pins: { leaf: string; other: string };
/** Connections the server holds, and what it received on them. */
let peers: Duplex[];
let received: string[];
let handshakes: string[];

beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rxf-ws-'));
  const args =
    'req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 1 -subj /CN=localhost -addext subjectAltName=IP:127.0.0.1';
  execFileSync('openssl', [...args.split(' '), '-keyout', join(dir, 'key'), '-out', join(dir, 'cert')], {
    stdio: 'ignore',
  });
  const cert = readFileSync(join(dir, 'cert'));
  pins = { leaf: createHash('sha256').update(new X509Certificate(cert).raw).digest('hex'), other: '0'.repeat(64) };
  servers = [createHttpServer(), createHttpsServer({ key: readFileSync(join(dir, 'key')), cert })];
  const ports = [];
  for (const server of servers) {
    server.on('request', (_req, res) => res.writeHead(404).end());
    server.on('upgrade', (req: IncomingMessage, socket: Duplex) => {
      handshakes.push(req.url ?? '');
      socket.on('error', () => {});
      if (req.url === '/redirect') {
        return socket.end('HTTP/1.1 302 Found\r\nLocation: http://169.254.169.254/\r\nContent-Length: 0\r\n\r\n');
      }
      const accept = createHash('sha1')
        .update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest('base64');
      socket.write(
        `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
      );
      socket.on('data', (data: Buffer) => {
        if (((data[0] as number) & 0xf) === 1) received.push(unmask(data));
      });
      peers.push(socket);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    ports.push((server.address() as AddressInfo).port);
  }
  httpUrl = `http://127.0.0.1:${ports[0]}`;
  httpsUrl = `https://127.0.0.1:${ports[1]}`;
});

afterAll(() => {
  for (const server of servers) server.close();
});

let sockets: DeviceSocket[];
beforeEach(() => {
  peers = [];
  received = [];
  handshakes = [];
  sockets = [];
});
afterEach(() => {
  for (const socket of sockets) socket.close();
  for (const peer of peers) peer.destroy();
});

function open(url = `${httpUrl}/live`, extra: Partial<DeviceSocketOptions> = {}) {
  const events = { opened: 0, messages: [] as unknown[], closed: [] as (PluginHttpError | StreamError)[] };
  const socket = openDeviceSocket({
    url,
    targets: [{ origin: httpUrl, tls: { mode: 'system' } }],
    rules: [
      { path: '/live', messages: ['auth', 'ping'] },
      { path: '/redirect', messages: [] },
    ],
    timeoutMs: 1000,
    allowBlockedAddresses: true,
    onOpen: () => {
      events.opened += 1;
    },
    onMessage: (data) => events.messages.push(data),
    onClose: (error) => events.closed.push(error as StreamError),
    ...extra,
  });
  sockets.push(socket);
  return { socket, events };
}

const opened = (events: { opened: number }) => vi.waitFor(() => expect(events.opened).toBe(1));
const codes = (events: { closed: { code: string }[] }) => events.closed.map((error) => error.code);
const closedWith = (events: { closed: { code: string }[] }, code: string) =>
  vi.waitFor(() => expect(codes(events)).toEqual([code]));

describe('openDeviceSocket', () => {
  it('exchanges JSON with an allowed target', async () => {
    const { socket, events } = open();
    await opened(events);
    socket.send({ type: 'auth', access_token: 'x' });
    peers[0]?.write(frame('{"type":"auth_ok"}'));
    await vi.waitFor(() => expect(events.messages).toEqual([{ type: 'auth_ok' }]));
    await vi.waitFor(() => expect(received).toEqual(['{"type":"auth","access_token":"x"}']));
    expect(events.closed).toEqual([]);
  });

  it('refuses other targets, paths, schemes and blocked addresses before connecting', () => {
    const code = (run: () => unknown) => {
      try {
        run();
      } catch (error) {
        return (error as PluginHttpError).code;
      }
      return null;
    };
    expect(code(() => open('http://127.0.0.1:1/live'))).toBe('TARGET_NOT_ALLOWED');
    expect(code(() => open(httpUrl.replace('http:', 'ws:')))).toBe('TARGET_NOT_ALLOWED');
    expect(code(() => open(`${httpUrl}/live/more`))).toBe('REQUEST_NOT_ALLOWED');
    expect(code(() => open(`${httpUrl}/live?access_token=x`))).toBe('REQUEST_NOT_ALLOWED');
    expect(code(() => open(`${httpUrl.replace('//', '//user:pass@')}/live`))).toBe('REQUEST_NOT_ALLOWED');
    expect(code(() => open(`${httpUrl}/live`, { allowBlockedAddresses: false }))).toBe('TARGET_BLOCKED');
    expect(handshakes).toEqual([]);
  });

  it('checks the resolved address of a host name', async () => {
    const origin = httpUrl.replace('127.0.0.1', 'device.test');
    const { events } = open(`${origin}/live`, {
      targets: [{ origin, tls: { mode: 'system' } }],
      allowBlockedAddresses: false,
      lookup: (_host, _options, callback) => callback(null, [{ address: '127.0.0.1', family: 4 }]),
    });
    await closedWith(events, 'TARGET_BLOCKED');
    expect(handshakes).toEqual([]);
  });

  it('sends only messages whose type is allowed, whatever the object pretends to be', async () => {
    const { socket, events } = open();
    await opened(events);
    const disguised = { type: 'ping', toJSON: () => ({ type: 'call_service' }) };
    for (const message of [{ type: 'call_service' }, {}, [{ type: 'ping' }], 'ping', null, undefined, disguised]) {
      expect(() => socket.send(message as never)).toThrow('not allowed');
    }
    expect(() => socket.send({ type: 'ping', text: 'x'.repeat(70_000) })).toThrow('too long');
    socket.send({ type: 'ping' });
    await vi.waitFor(() => expect(received).toEqual(['{"type":"ping"}']));
  });

  it('does not follow redirects', async () => {
    const { events } = open(`${httpUrl}/redirect`);
    await closedWith(events, 'STREAM_REFUSED');
    expect(events.opened).toBe(0);
  });

  it('says why a connection failed', async () => {
    const closed = createHttpServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const dead = `http://127.0.0.1:${(closed.address() as AddressInfo).port}`;
    await new Promise((resolve) => closed.close(resolve));
    const { events } = open(`${dead}/live`, { targets: [{ origin: dead, tls: { mode: 'system' } }] });
    await closedWith(events, 'CONNECTION_REFUSED');
  });

  it('accepts a pinned certificate and tells a changed one from an outage', async () => {
    const pinned = (pinSha256: string) => ({ targets: [{ origin: httpsUrl, tls: { mode: 'pin-leaf', pinSha256 } }] });
    const good = open(`${httpsUrl}/live`, pinned(pins.leaf) as never);
    await opened(good.events);
    const changed = open(`${httpsUrl}/live`, pinned(pins.other) as never);
    await closedWith(changed.events, 'TLS_PIN_MISMATCH');
    const untrusted = open(`${httpsUrl}/live`, { targets: [{ origin: httpsUrl, tls: { mode: 'system' } }] });
    await closedWith(untrusted.events, 'TLS_SELF_SIGNED');
    // Neither of the two got as far as the handshake.
    expect(handshakes).toHaveLength(1);
  });

  it('ends on anything but JSON text, on messages that are too large and when the device goes away', async () => {
    const cases: [Buffer | null, string][] = [
      [frame('no json'), 'STREAM_BAD_MESSAGE'],
      [frame('{}', 2), 'STREAM_BAD_MESSAGE'],
      [frame(JSON.stringify('x'.repeat(2000))), 'STREAM_CLOSED'],
      [null, 'STREAM_CLOSED'],
    ];
    for (const [i, [data, code]] of cases.entries()) {
      const { events } = open(undefined, { maxMessageBytes: 1000 });
      await opened(events);
      if (data) peers[i]?.write(data);
      else peers[i]?.destroy();
      await closedWith(events, code);
      expect(events.messages).toEqual([]);
    }
  });

  it('gives up on a device that sends without end or no longer reads', async () => {
    const loud = open();
    await opened(loud.events);
    peers[0]?.write(Buffer.concat(Array.from({ length: 2100 }, () => frame('{}'))));
    await closedWith(loud.events, 'STREAM_FLOOD');
    expect(loud.events.messages).toHaveLength(2000);

    const deaf = open();
    await opened(deaf.events);
    peers[1]?.pause();
    const text = 'x'.repeat(60_000);
    for (let i = 0; i < 1000 && deaf.events.closed.length === 0; i++) {
      deaf.socket.send({ type: 'ping', text });
      if (i % 20 === 0) await new Promise((resolve) => setImmediate(resolve));
    }
    expect(codes(deaf.events)).toEqual(['STREAM_FLOOD']);
  });

  it('cuts the connection at once on close, without waiting for the device and without a callback', async () => {
    const { socket, events } = open();
    await opened(events);
    const gone = new Promise((resolve) => peers[0]?.once('end', resolve));
    socket.close();
    socket.send({ type: 'ping' });
    peers[0]?.write(frame('{"late":true}'));
    await gone;
    const early = open();
    early.socket.close();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(early.events).toEqual({ opened: 0, messages: [], closed: [] });
    expect(events).toMatchObject({ messages: [], closed: [] });
    expect(received).toEqual([]);
  });
});
