/** Stands in for the browser's EventSource in tests: jsdom has none, and tests decide what the server says. */
export class FakeEventSource extends EventTarget {
  static opened: FakeEventSource[] = [];
  readonly url: string;
  closed = false;

  constructor(url: string) {
    super();
    this.url = url;
    FakeEventSource.opened.push(this);
  }

  close(): void {
    this.closed = true;
  }

  emit(type: string, data: unknown = {}): void {
    this.emitRaw(type, JSON.stringify(data));
  }

  emitRaw(type: string, data: string): void {
    if (!this.closed) this.dispatchEvent(new MessageEvent(type, { data }));
  }

  /** The connection broke, or the answer was no stream (502, 401): a real one never tries again after those. */
  fail(): void {
    if (!this.closed) this.dispatchEvent(new Event('error'));
  }
}
