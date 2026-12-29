import { describe, expect, it } from 'vitest';
import { EventBus } from './bus.ts';

describe('EventBus', () => {
  it('delivers events to subscribers until they unsubscribe', () => {
    const bus = new EventBus();
    const seen: string[] = [];
    const off = bus.subscribe((event) => seen.push(event.type));
    bus.publish('alerts', {});
    off();
    bus.publish('alerts', {});
    expect(seen).toEqual(['alerts']);
  });
});
