import { type MetricHistoryResponse, queryKeys, streamEventData } from '@rxf/contracts';
import { type Query, type QueryClient, useQueryClient } from '@tanstack/react-query';
import {
  createContext,
  createElement,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import { ApiError, isUnreachable, okResponse, sendJson } from './api.ts';
import { type LiveChange, openLiveConnection, readEvent } from './live-connection.ts';
import { setServerTime } from './server-clock.ts';
import { sessionKey } from './session.ts';

/** After this long in a hidden tab, the tab reports that nothing is visible (ADR 0007). */
const HIDDEN_GRACE_MS = 30_000;
/** Several widgets mount at once; one watch request covers them all. */
const WATCH_DEBOUNCE_MS = 250;
/** After this long, a report that got lost is made again. */
const WATCH_RETRY_MS = 5_000;
/** Interruptions shorter than this are not worth a message. */
const DOWN_GRACE_MS = 3_000;

/** New values change a history only once a whole step has passed since it was loaded. */
function hasNewStep({ state }: Query): boolean {
  const history = state.data as Partial<MetricHistoryResponse> | undefined;
  return Date.now() - state.dataUpdatedAt >= (history?.stepMs ?? 0);
}

/** Has the cache load what an event says has changed (ADR 0007). Only when a query succeeded stands in the event. */
function applyChange(queryClient: QueryClient, type: LiveChange, raw: string): void {
  switch (type) {
    case 'entities': {
      const event = readEvent(streamEventData.entities, raw);
      if (event) void queryClient.invalidateQueries({ queryKey: ['entities', event.instanceId] });
      if (event?.problems) void queryClient.invalidateQueries({ queryKey: queryKeys.problems });
      return;
    }
    case 'metrics': {
      const event = readEvent(streamEventData.metrics, raw);
      const queryKey = ['metrics', event?.instanceId];
      if (event) void queryClient.invalidateQueries({ queryKey, predicate: hasNewStep });
      return;
    }
    case 'collected': {
      const event = readEvent(streamEventData.collected, raw);
      if (event) queryClient.setQueryData(queryKeys.collectedAt(event.instanceId), event.at);
      return;
    }
    case 'instance':
      if (readEvent(streamEventData.instance, raw)) {
        void queryClient.invalidateQueries({ queryKey: ['instances'] });
        // Alerts and problems go away with their instance.
        void queryClient.invalidateQueries({ queryKey: ['alerts'] });
        void queryClient.invalidateQueries({ queryKey: queryKeys.problems });
      }
      return;
    case 'alerts':
      void queryClient.invalidateQueries({ queryKey: ['alerts'] });
      return;
    case 'action': {
      const event = readEvent(streamEventData.action, raw);
      if (event) void queryClient.invalidateQueries({ queryKey: ['action-runs', event.runId] });
      return;
    }
    case 'session':
      // The server ended the session: loading it again sends the tab to the sign-in screen, unless the person has
      // signed in again in another tab.
      void queryClient.invalidateQueries({ queryKey: sessionKey });
  }
}

type Register = (instanceId: string, visible: boolean) => void;
const WatchContext = createContext<Register>(() => {});

/** Null until the first connection stands; `since` is the last sign of life of the server. */
type LiveState = { live: true } | { live: false; since: number } | null;
const LiveContext = createContext<LiveState>(null);

/**
 * One live connection per tab while signed in, plus the "who is watching" report: widgets register while they
 * are on screen, and the tab sends their instances to `/api/stream/watch` so those collectors poll at the
 * active interval.
 */
export function LiveProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [connectionId, setConnectionId] = useState<string | null>(null);
  const [state, setState] = useState<LiveState>(null);
  const [hidden, setHidden] = useState(false);
  const [watched, setWatched] = useState<ReadonlyMap<string, number>>(new Map());
  const sent = useRef<string | null>(null);
  /** A new object for each loss, so that a report that gets lost twice is made a third time. */
  const [lost, setLost] = useState<{ key: string } | null>(null);

  useEffect(() => {
    let grace: ReturnType<typeof setTimeout> | undefined;
    const close = openLiveConnection({
      onOpen({ connectionId, now }, missed) {
        clearTimeout(grace);
        grace = undefined;
        setServerTime(now);
        setConnectionId(connectionId);
        setState({ live: true });
        // Plugin queries ask the device and are audited; only a person repeats them.
        if (missed) void queryClient.invalidateQueries({ predicate: ({ queryKey }) => queryKey[0] !== 'plugin-query' });
      },
      onEvent: (type, raw) => applyChange(queryClient, type, raw),
      onDown(lastSeen, refused) {
        setConnectionId(null);
        grace ??= setTimeout(() => setState({ live: false, since: lastSeen }), DOWN_GRACE_MS);
        // Each attempt renders the message anew: once the outage lasts past midnight, it has to name the day.
        setState((current) => (current?.live === false ? { ...current } : current));
        // A refusal may mean that the session has ended, and the answer to a stream does not say so.
        if (refused) void queryClient.invalidateQueries({ queryKey: sessionKey });
      },
    });
    return () => {
      clearTimeout(grace);
      close();
    };
  }, [queryClient]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onChange = () => {
      clearTimeout(timer);
      if (document.visibilityState === 'hidden') timer = setTimeout(() => setHidden(true), HIDDEN_GRACE_MS);
      else setHidden(false);
    };
    document.addEventListener('visibilitychange', onChange);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onChange);
    };
  }, []);

  useEffect(() => {
    if (!connectionId) return;
    const instanceIds = hidden ? [] : [...watched.keys()].sort();
    const key = `${connectionId}|${instanceIds.join(',')}`;
    if (sent.current === key) return;
    const report = () => {
      sent.current = key;
      sendJson('POST', '/api/stream/watch', okResponse, { connectionId, instanceIds }).catch((error: unknown) => {
        // The connection has gone in between. The next one has a new id, and its greeting repeats the report.
        if (error instanceof ApiError && error.code === 'STREAM_NOT_FOUND') return;
        if (!isUnreachable(error)) throw error;
        // Something newer may be on its way already.
        if (sent.current !== key) return;
        sent.current = null;
        setLost({ key });
      });
    };
    const timer = setTimeout(report, lost?.key === key ? WATCH_RETRY_MS : WATCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [connectionId, hidden, watched, lost]);

  const register = useCallback<Register>((instanceId, visible) => {
    setWatched((current) => {
      const next = new Map(current);
      const count = (next.get(instanceId) ?? 0) + (visible ? 1 : -1);
      if (count > 0) next.set(instanceId, count);
      else next.delete(instanceId);
      return next;
    });
  }, []);

  return createElement(
    LiveContext.Provider,
    { value: state },
    createElement(WatchContext.Provider, { value: register }, children),
  );
}

export const useLive = (): LiveState => useContext(LiveContext);

/** Reports an instance as watched while `visible` is true. */
export function useWatch(instanceId: string, visible: boolean): void {
  const register = useContext(WatchContext);
  useEffect(() => {
    if (!visible) return;
    register(instanceId, true);
    return () => register(instanceId, false);
  }, [instanceId, visible, register]);
}
