import { expect, type Locator, type Page } from '@playwright/test';
import { alerts, boards, linksOf } from './widget-data.ts';

/**
 * Answers the whole API from fixtures. The server cannot stand in here: its SSRF guard rightly refuses fake
 * devices on loopback (ADR 0008). Unknown requests are collected, so a widget cannot fail silently.
 */
export async function serveBoards(page: Page): Promise<string[]> {
  const unknown: string[] = [];
  let locale: string | null = null;
  let layout: unknown = null;
  // A mocked answer ends at once, which counts as a lost connection. This one greets and then has nothing to say.
  await page.addInitScript(() => {
    class QuietEventSource extends EventTarget {
      constructor() {
        super();
        const hello = new MessageEvent('hello', {
          data: JSON.stringify({ connectionId: 'e'.repeat(22), now: Date.now() }),
        });
        setTimeout(() => this.dispatchEvent(hello));
      }
      close() {}
    }
    Object.assign(globalThis, { EventSource: QuietEventSource });
  });
  await page.route('**/api/**', async (route) => {
    const { pathname, searchParams } = new URL(route.request().url());
    const answer = (json: unknown) => route.fulfill({ json });
    if (pathname === '/api/auth/session') {
      return answer({
        authenticated: true,
        user: { id: 1, username: 'admin', role: 'admin', locale },
        mfa: 'done',
        csrfToken: 'e2e',
        elevatedUntil: null,
        instance: { name: 'rxf-sys Control', timeZone: 'Europe/Berlin' },
      });
    }
    if (pathname === '/api/auth/locale') {
      locale = route.request().postDataJSON().locale;
      return answer({ ok: true });
    }
    if (pathname === '/api/board') {
      if (route.request().method() !== 'GET') layout = route.request().postDataJSON();
      return answer({ layout });
    }
    if (pathname === '/api/stream/watch') return answer({ ok: true });
    if (pathname === '/api/instances') return answer({ instances: boards.map((b) => b.instance) });
    if (pathname === '/api/alerts') return answer({ alerts });
    if (pathname === '/api/entities') {
      const [instanceId, kind, status] = ['instanceId', 'kind', 'status'].map((name) => searchParams.get(name));
      const entities = boards.flatMap((b) => (instanceId && b.instance.id !== instanceId ? [] : b.entities));
      const fits = (e: (typeof entities)[number]) =>
        (!kind || e.kind === kind) && (!status || status.split(',').includes(e.status));
      return answer({ entities: entities.filter(fits) });
    }
    if (pathname === '/api/entity-links') return answer({ links: linksOf(searchParams.get('instanceId')) });
    const actionsOf = /^\/api\/instances\/([^/]+)\/actions$/.exec(pathname)?.[1];
    if (actionsOf) return answer({ actions: boards.find((b) => b.instance.id === actionsOf)?.actions ?? [] });
    if (pathname === '/api/metrics/history') {
      const board = boards.find((b) => b.instance.id === searchParams.get('instanceId'));
      const measured = board?.entities.filter((e) => typeof e.attrs.responseMs === 'number') ?? [];
      const values = Array.from({ length: 48 }, (_, i) => 40 + 15 * Math.sin(i / 4) + (i % 7));
      const series = measured.map(({ id }) => ({ entityId: id, unit: 'ms', values }));
      return answer({ from: 0, stepMs: 1_800_000, series });
    }
    const [, askedOf, queryId = ''] = /^\/api\/instances\/([^/]+)\/queries\/([^/]+)$/.exec(pathname) ?? [];
    const asked = boards.find((b) => b.instance.id === askedOf);
    const result = (asked?.detail?.queries ?? asked?.queries)?.[queryId];
    if (result) return answer({ result });
    unknown.push(`${route.request().method()} ${pathname}`);
    return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: 'not in the fixtures' } } });
  });
  return unknown;
}

/**
 * The card of an instance, once its code has loaded. That happens when it is on screen, but the cards above it grow
 * while they load and can push it out again before the app has noticed it.
 */
export async function bringUp(page: Page, name: string): Promise<Locator> {
  const card = page.getByRole('region', { name, exact: true });
  await expect(async () => {
    await card.scrollIntoViewIfNeeded();
    await expect(card.locator(':scope > :not(header)')).not.toHaveCount(0, { timeout: 500 });
  }).toPass({ timeout: 10_000 });
  return card;
}
