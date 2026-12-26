import type { LookupFunction, Socket } from 'node:net';
import { Agent, type buildConnector, WebSocket } from 'undici';
import { PluginHttpError, StreamError } from './errors.ts';
import { bareHost, createAddressGuard } from './guard.ts';
import { mapNetworkError, targetConnector } from './http.ts';
import { originOf, type Target } from './targets.ts';

/**
 * A live connection a plugin may open and what it may say there (ADR 0010, T9). Method and path limit nothing
 * on a WebSocket: reading and switching share one connection, so every message is checked by its `type`.
 */
export interface StreamRule {
  /** Exact path, without patterns. */
  path: string;
  /** Allowed values of `type` in outgoing messages. */
  messages: readonly string[];
}

export interface DeviceSocket {
  /** Throws `REQUEST_NOT_ALLOWED` for a message outside the rules; does nothing once the connection is closed. */
  send(message: Readonly<Record<string, unknown>>): void;
  /** Cuts the connection at once; no callback follows. */
  close(): void;
}

export interface DeviceSocketOptions {
  /** `http(s)://…` like the target it belongs to. */
  url: string;
  targets: readonly Target[];
  rules: readonly StreamRule[];
  /** For the connection and the handshake. */
  timeoutMs: number;
  allowBlockedAddresses?: boolean;
  /** Bytes of one incoming message, unpacked. */
  maxMessageBytes?: number;
  /** For tests. */
  lookup?: LookupFunction;
  /** None of the callbacks may throw. */
  onOpen(): void;
  onMessage(data: unknown): void;
  /** Called once when the connection could not be opened or has ended, unless `close()` came first. */
  onClose(error: Error): void;
}

const MAX_SENT_BYTES = 64 * 1024;
const MAX_MESSAGE_BYTES = 1024 * 1024;
/** What a device may send within one window; each message costs parsing even when nothing is written. */
const WINDOW_MS = 10_000;
const WINDOW_MESSAGES = 2000;
const WINDOW_LENGTH = 16 * 1024 * 1024;
/** Sent but not taken by the device. */
const MAX_WAITING_BYTES = 1024 * 1024;

/** The text of an allowed message. Checks what is really sent, not the object: `toJSON` could change it. */
function allowedText(message: unknown, rule: StreamRule): string {
  const text = JSON.stringify(message) ?? '';
  const sent: unknown = text === '' ? null : JSON.parse(text);
  const type = typeof sent === 'object' && sent !== null && !Array.isArray(sent) ? Object(sent).type : undefined;
  if (typeof type !== 'string' || !rule.messages.includes(type)) {
    throw new PluginHttpError('REQUEST_NOT_ALLOWED', 'this message type is not allowed on the live connection');
  }
  if (Buffer.byteLength(text) > MAX_SENT_BYTES) {
    throw new PluginHttpError('REQUEST_NOT_ALLOWED', 'a message on the live connection is too long');
  }
  return text;
}

/**
 * Opens a WebSocket to a target of the instance (ADR 0010) under the same rules as the HTTP client: allowlist
 * of origins and paths, address check of every connection, TLS mode and pins, no redirects. Throws when the
 * rules forbid the connection.
 */
export function openDeviceSocket(options: DeviceSocketOptions): DeviceSocket {
  const url = new URL(options.url);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new PluginHttpError('TARGET_NOT_ALLOWED', `scheme ${url.protocol} is not allowed`);
  }
  const origin = originOf(url);
  // For the plugin there is no way to learn that the handshake was refused, so no credentials belong in the URL.
  if (url.search || url.username || url.password) {
    throw new PluginHttpError('REQUEST_NOT_ALLOWED', 'the address of a live connection takes no query or credentials');
  }
  // Like in the HTTP client, the last target of an origin counts.
  const target = options.targets.findLast((candidate) => originOf(candidate.origin) === origin);
  if (!target) throw new PluginHttpError('TARGET_NOT_ALLOWED', `${origin} is not a target of this instance`);
  const rule = options.rules.find(({ path }) => path === url.pathname);
  if (!rule) throw new PluginHttpError('REQUEST_NOT_ALLOWED', `${url.pathname} is not an allowed live connection`);
  const guard = createAddressGuard({ allowBlocked: options.allowBlockedAddresses ?? false, lookup: options.lookup });
  guard.assertAllowed(bareHost(url.hostname));

  const connect = targetConnector(target, guard, { timeoutMs: options.timeoutMs, allowH2: false });
  /** The WebSocket hides why a connection failed; without the reason a changed certificate looks like an outage. */
  let connectError: Error | null = null;
  let raw: Socket | null = null;
  let done = false;
  let opened = false;
  const agent = new Agent({
    headersTimeout: options.timeoutMs,
    webSocket: { maxPayloadSize: options.maxMessageBytes ?? MAX_MESSAGE_BYTES },
    connect: (connectOptions, callback) => {
      if (done) return callback(new Error('closed'), null);
      raw = connect(connectOptions, (...[error, socket]: Parameters<buildConnector.Callback>) => {
        if (error) connectError = error;
        if (error) callback(error, null);
        else callback(null, socket);
      });
    },
  });
  const cut = () => {
    done = true;
    // The agent lets go of a socket once it became a WebSocket, and `socket.close()` waits for the other side.
    raw?.destroy();
    void agent.destroy().catch(() => {});
  };
  const end = (error: Error) => {
    if (done) return;
    cut();
    options.onClose(error);
  };

  let window = { start: 0, messages: 0, length: 0 };
  const flooded = (length: number) => {
    const now = performance.now();
    if (now - window.start >= WINDOW_MS) window = { start: now, messages: 0, length: 0 };
    window.messages += 1;
    window.length += length;
    return window.messages > WINDOW_MESSAGES || window.length > WINDOW_LENGTH;
  };

  const socket = new WebSocket(url, { dispatcher: agent });
  socket.addEventListener('open', () => {
    if (done) return;
    opened = true;
    options.onOpen();
  });
  socket.addEventListener('message', ({ data }) => {
    if (done) return;
    if (typeof data === 'string' && flooded(data.length)) {
      return end(new StreamError('STREAM_FLOOD', `${origin} sends more than can be processed`));
    }
    let parsed: unknown;
    try {
      if (typeof data !== 'string') throw new TypeError('binary');
      parsed = JSON.parse(data);
    } catch {
      return end(new StreamError('STREAM_BAD_MESSAGE', `${origin} sent something other than JSON`));
    }
    options.onMessage(parsed);
  });
  // An `error` event is always followed by `close`.
  socket.addEventListener('close', () => {
    if (connectError) return end(mapNetworkError(connectError, origin));
    if (opened) return end(new StreamError('STREAM_CLOSED', `the live connection to ${origin} ended`));
    return end(new StreamError('STREAM_REFUSED', `${origin} did not accept the live connection`));
  });

  return {
    send(message) {
      const text = allowedText(message, rule);
      if (done || socket.readyState !== WebSocket.OPEN) return;
      socket.send(text);
      if (socket.bufferedAmount > MAX_WAITING_BYTES) end(new StreamError('STREAM_FLOOD', `${origin} stopped reading`));
    },
    close: cut,
  };
}
