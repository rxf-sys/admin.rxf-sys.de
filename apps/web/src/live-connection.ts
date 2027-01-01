import { STREAM_HEARTBEAT_MS, type StreamEventData, type StreamEventType, streamEventData } from '@rxf/contracts';
import type * as z from 'zod/mini';

/** Pauses before the next attempt; the last one repeats, so values are right within 10 s of the server's return. */
const RETRY_MS = [1_000, 2_000, 4_000, 8_000];
/** An attempt without a greeting by then is given up. */
const GREETING_MS = 10_000;
/** A heartbeat and a margin: after this much silence the connection is dead, even if the browser has not noticed. */
const SILENCE_MS = STREAM_HEARTBEAT_MS + 10_000;

const CHANGES = [
  'entities',
  'metrics',
  'collected',
  'instance',
  'action',
  'alerts',
  'session',
] as const satisfies readonly StreamEventType[];
export type LiveChange = (typeof CHANGES)[number];

export interface LiveHandlers {
  /** The server greeted. `missed`: there may have been changes that this tab was not told about. */
  onOpen: (hello: StreamEventData<'hello'>, missed: boolean) => void;
  onEvent: (type: LiveChange, raw: string) => void;
  /**
   * There is no connection: it broke, or an attempt failed (`refused`). The next attempt follows by itself.
   * `lastSeen` is the last sign of life, or the start of the page.
   */
  onDown: (lastSeen: number, refused: boolean) => void;
}

/** Null for anything but the JSON the schema describes. */
export function readEvent<S extends z.ZodMiniType>(schema: S, raw: string): z.infer<S> | null {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = schema.safeParse(data);
  return parsed.success ? parsed.data : null;
}

/**
 * Holds one connection to `/api/stream` until the returned function is called (ADR 0007). The reconnect is not
 * left to the browser: an EventSource gives up for good once the answer is no stream, and that is what the proxy
 * sends while the server restarts.
 */
export function openLiveConnection({ onOpen, onEvent, onDown }: LiveHandlers): () => void {
  let source: EventSource | null = null;
  let greeted = false;
  let missed = false;
  let failures = 0;
  let lastSeen = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** When the timer should run. Timers stand still while a computer sleeps, the clock does not. */
  let due = 0;

  const after = (ms: number, run: () => void) => {
    clearTimeout(timer);
    due = Date.now() + ms;
    timer = setTimeout(run, ms);
  };

  const hear = () => {
    lastSeen = Date.now();
    after(SILENCE_MS, lose);
  };

  const end = () => {
    clearTimeout(timer);
    source?.close();
    source = null;
  };

  function lose() {
    const refused = !greeted;
    end();
    missed = true;
    after(RETRY_MS[Math.min(failures, RETRY_MS.length - 1)] as number, connect);
    failures += 1;
    onDown(lastSeen, refused);
  }

  function connect() {
    end();
    greeted = false;
    source = new EventSource('/api/stream');
    source.addEventListener('error', lose);
    source.addEventListener('hello', (event: MessageEvent<string>) => {
      const hello = readEvent(streamEventData.hello, event.data);
      if (!hello) return;
      greeted = true;
      hear();
      onOpen(hello, missed);
      missed = false;
    });
    source.addEventListener('ping', () => {
      // Only now: a connection that breaks right after the greeting must not start a storm of refreshes.
      failures = 0;
      hear();
    });
    for (const type of CHANGES) {
      source.addEventListener(type, (event: MessageEvent<string>) => {
        hear();
        onEvent(type, event.data);
      });
    }
    after(GREETING_MS, lose);
  }

  const reconnect = () => {
    missed = true;
    failures = 0;
    connect();
    onDown(lastSeen, false);
  };
  /** Back in the tab: no waiting for the next attempt, nor for a timer that slept. */
  const onVisible = () => {
    if (document.visibilityState === 'visible' && (source === null || Date.now() >= due)) reconnect();
  };

  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('online', reconnect);
  connect();

  return () => {
    end();
    document.removeEventListener('visibilitychange', onVisible);
    window.removeEventListener('online', reconnect);
  };
}
