import type { StreamEventData, StreamEventType } from '@rxf/contracts';

export interface BusEvent {
  type: StreamEventType;
  data: unknown;
}

type Listener = (event: BusEvent) => void;

/**
 * In-process fan-out for live updates (ADR 0007). Events carry no entity payloads, only what changed, so
 * every subscriber may see every event. Nothing is kept: a tab that was away loads its data afresh.
 */
export class EventBus {
  readonly #listeners = new Set<Listener>();

  publish<T extends StreamEventType>(type: T, data: StreamEventData<T>): void {
    for (const listener of this.#listeners) listener({ type, data });
  }

  subscribe(listener: Listener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
}
