import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeEventSource } from './fake-event-source.ts';
import { openLiveConnection } from './live-connection.ts';

const SECOND = 1_000;

const onOpen = vi.fn();
const onEvent = vi.fn();
const onDown = vi.fn();
let close: () => void;

const latest = () => FakeEventSource.opened.at(-1) as FakeEventSource;
const attempts = () => FakeEventSource.opened.length;
const NOW = Date.UTC(2026, 11, 31, 12);
const hello = (connectionId: string) => ({ connectionId, now: NOW });
const greet = (connectionId = 'first') => latest().emit('hello', hello(connectionId));

function setVisibility(state: 'visible' | 'hidden') {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
  document.dispatchEvent(new Event('visibilitychange'));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('EventSource', FakeEventSource);
  FakeEventSource.opened = [];
  close = openLiveConnection({ onOpen, onEvent, onDown });
});

afterEach(() => {
  close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('live connection', () => {
  it('keeps trying after a refusal, with growing pauses of up to 8 s', () => {
    greet();
    for (const pause of [1, 2, 4, 8, 8]) {
      const before = attempts();
      latest().fail();
      expect(latest().closed).toBe(true);
      vi.advanceTimersByTime(pause * SECOND - 1);
      expect(attempts()).toBe(before);
      vi.advanceTimersByTime(1);
      expect(attempts()).toBe(before + 1);
    }
  });

  it('says after every reconnect that changes may have been missed, but not on the first connection', () => {
    greet('first');
    expect(onOpen).toHaveBeenLastCalledWith(hello('first'), false);
    latest().fail();
    vi.advanceTimersByTime(SECOND);
    greet('second');
    expect(onOpen).toHaveBeenLastCalledWith(hello('second'), true);
  });

  it('counts a first attempt that failed as missed changes too', () => {
    latest().fail();
    vi.advanceTimersByTime(SECOND);
    greet();
    expect(onOpen).toHaveBeenLastCalledWith(hello('first'), true);
  });

  it('passes events on', () => {
    greet();
    latest().emit('metrics', { seriesIds: [1], until: 2 });
    expect(onEvent).toHaveBeenCalledExactlyOnceWith('metrics', '{"seriesIds":[1],"until":2}');
  });

  it('starts again at 1 s only once a connection has held for a heartbeat', () => {
    const reconnect = (pause: number) => {
      const before = attempts();
      latest().fail();
      vi.advanceTimersByTime(pause * SECOND);
      expect(attempts()).toBe(before + 1);
      greet();
    };
    greet();
    reconnect(1);
    // Greeted, but gone again at once: a proxy that cuts streams must not cause a storm of refreshes.
    latest().fail();
    vi.advanceTimersByTime(SECOND);
    expect(latest().closed).toBe(true);
    vi.advanceTimersByTime(SECOND);
    greet();
    latest().emit('ping');
    reconnect(1);
  });

  it('gives up a connection that has gone silent', () => {
    greet();
    const start = Date.now();
    vi.advanceTimersByTime(25 * SECOND);
    latest().emit('ping');
    vi.advanceTimersByTime(35 * SECOND - 1);
    expect(onDown).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onDown).toHaveBeenCalledExactlyOnceWith(start + 25 * SECOND, false);
    vi.advanceTimersByTime(SECOND);
    expect(attempts()).toBe(2);
  });

  it('gives up an attempt that nobody answers', () => {
    const start = Date.now();
    vi.advanceTimersByTime(10 * SECOND);
    expect(onDown).toHaveBeenCalledExactlyOnceWith(start, true);
    vi.advanceTimersByTime(SECOND);
    expect(attempts()).toBe(2);
  });

  it('does not take a garbled greeting for a connection', () => {
    latest().emitRaw('hello', '{broken');
    latest().emit('hello', { connectionId: 7, now: NOW });
    expect(onOpen).not.toHaveBeenCalled();
    vi.advanceTimersByTime(10 * SECOND);
    expect(onDown).toHaveBeenCalledOnce();
  });

  it('tries at once when someone comes back to the tab', () => {
    greet();
    for (let i = 0; i < 4; i++) {
      latest().fail();
      vi.advanceTimersByTime(8 * SECOND);
    }
    latest().fail();
    const before = attempts();
    setVisibility('hidden');
    expect(attempts()).toBe(before);
    setVisibility('visible');
    expect(attempts()).toBe(before + 1);
    // And the pauses start small again.
    latest().fail();
    vi.advanceTimersByTime(SECOND);
    expect(attempts()).toBe(before + 2);
  });

  it('leaves a healthy connection alone when someone comes back, but not one that slept through its heartbeats', () => {
    greet();
    vi.advanceTimersByTime(20 * SECOND);
    setVisibility('visible');
    expect(attempts()).toBe(1);

    // While a computer sleeps the clock moves on, but no timer runs.
    const start = Date.now() - 20 * SECOND;
    vi.setSystemTime(start + 3_600 * SECOND);
    setVisibility('visible');
    expect(attempts()).toBe(2);
    // The loss counts from now on: the attempt may hang while the network is still waking up.
    expect(onDown).toHaveBeenCalledExactlyOnceWith(start, false);
    expect(FakeEventSource.opened[0]?.closed).toBe(true);
    greet('after sleep');
    expect(onOpen).toHaveBeenLastCalledWith(hello('after sleep'), true);
  });

  it('connects anew when the network returns: the old connection belongs to the old network', () => {
    greet();
    window.dispatchEvent(new Event('online'));
    expect(attempts()).toBe(2);
    expect(FakeEventSource.opened[0]?.closed).toBe(true);
    greet('new network');
    expect(onOpen).toHaveBeenLastCalledWith(hello('new network'), true);
  });

  it('stops for good when closed', () => {
    greet();
    latest().fail();
    close();
    vi.advanceTimersByTime(60 * SECOND);
    window.dispatchEvent(new Event('online'));
    setVisibility('visible');
    expect(attempts()).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
