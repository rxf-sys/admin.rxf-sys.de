import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Locator, type Page } from '@playwright/test';
import { expectAccessible, shoot, test } from './support.ts';
import { alerts, boards, linksOf } from './widget-data.ts';

const PLUGINS = join(import.meta.dirname, '../../packages/plugins');

/**
 * Answers the whole API from fixtures. The server cannot stand in here: its SSRF guard rightly refuses fake
 * devices on loopback (ADR 0008). Unknown requests are collected, so a widget cannot fail silently.
 */
async function serveBoards(page: Page): Promise<string[]> {
  const unknown: string[] = [];
  let locale: string | null = null;
  let layout: unknown = null;
  // A mocked answer ends at once, which counts as a lost connection. This one greets and then has nothing to say.
  await page.addInitScript(() => {
    class QuietEventSource extends EventTarget {
      constructor() {
        super();
        const hello = new MessageEvent('hello', { data: JSON.stringify({ connectionId: 'e'.repeat(22) }) });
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
      const kind = searchParams.get('kind');
      const board = boards.find((b) => b.instance.id === searchParams.get('instanceId'));
      return answer({ entities: board?.entities.filter((e) => kind === null || e.kind === kind) ?? [] });
    }
    if (pathname === '/api/entity-links') return answer({ links: linksOf(searchParams.get('instanceId')) });
    const actionsOf = /^\/api\/instances\/([^/]+)\/actions$/.exec(pathname)?.[1];
    if (actionsOf) return answer({ actions: boards.find((b) => b.instance.id === actionsOf)?.actions ?? [] });
    if (pathname === '/api/metrics/series') {
      const entityId = Number(searchParams.get('entityId'));
      const entity = boards.flatMap((b) => b.entities).find((e) => e.id === entityId);
      const measured = typeof entity?.attrs.responseMs === 'number';
      return answer({ series: measured ? [{ id: entityId, entityId, name: 'uptime.response_ms', unit: 'ms' }] : [] });
    }
    const seriesId = /^\/api\/metrics\/series\/(\d+)\/points$/.exec(pathname)?.[1];
    if (seriesId) {
      const from = Number(searchParams.get('from'));
      const stepMs = (Number(searchParams.get('to')) - from) / 48;
      const points = Array.from({ length: 48 }, (_, i) => {
        const value = 40 + 15 * Math.sin(i / 4) + (i % 7);
        return { ts: from + i * stepMs, avg: value, min: value, max: value };
      });
      return answer({ seriesId: Number(seriesId), resolution: '5m', stepMs, points });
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
async function bringUp(page: Page, name: string): Promise<Locator> {
  const card = page.getByRole('region', { name, exact: true });
  await expect(async () => {
    await card.scrollIntoViewIfNeeded();
    await expect(card.locator(':scope > :not(header)')).not.toHaveCount(0, { timeout: 500 });
  }).toPass({ timeout: 10_000 });
  return card;
}

/** Nothing may stick out sideways (WCAG 1.4.10). */
async function expectToFit(page: Page) {
  const width = page.viewportSize()?.width ?? 0;
  expect(await page.evaluate<number>('document.documentElement.scrollWidth')).toBeLessThanOrEqual(width);
}

test('every widget shows its data, is accessible and fits the screen', async ({ page }, testInfo) => {
  // A new plugin has to come with fixtures; channels have no widgets.
  const withWidgets = readdirSync(PLUGINS).filter(
    (id) => JSON.parse(readFileSync(join(PLUGINS, id, 'manifest.json'), 'utf8')).category !== 'channel',
  );
  expect(boards.map((b) => b.instance.pluginId).sort()).toEqual(withWidgets.sort());

  const unknown = await serveBoards(page);
  await page.goto('/');
  await expect(page.getByRole('region', { name: 'Alarme' }).getByRole('listitem')).toHaveCount(alerts.length);

  for (const { instance, widgets } of boards) {
    const frame = await bringUp(page, instance.name);
    // A new widget has to come with expectations as well.
    await expect(frame.getByRole('heading', { level: 3 })).toHaveText(Object.keys(widgets));
    for (const [title, texts] of Object.entries(widgets)) {
      const widget = frame.locator('div', { has: page.getByRole('heading', { level: 3, name: title, exact: true }) });
      for (const text of texts) await expect(widget.getByText(text).first()).toBeVisible();
    }
    await expect(frame.getByText(/Wird geladen|konnten? nicht geladen werden/)).toHaveCount(0);
  }

  await expectToFit(page);
  await expectAccessible(page);
  await shoot(page, 'widgets', testInfo);
  expect(unknown).toEqual([]);
});

for (const { instance, pages } of boards) {
  const titles = Object.keys(pages);
  if (titles.length === 0) continue;
  test(`the pages of ${instance.name} show their data, are accessible and fit the screen`, async ({
    page,
  }, testInfo) => {
    const unknown = await serveBoards(page);
    await page.goto(`/`);
    await bringUp(page, instance.name);
    // A new page has to come with expectations.
    const nav = page.getByRole('navigation', { name: `Seiten von ${instance.name}` });
    await expect(nav.getByRole('link')).toHaveText(titles);
    for (const [index, [title, texts]] of Object.entries(pages).entries()) {
      await nav.getByRole('link', { name: title, exact: true }).click();
      await expect(page.getByRole('heading', { level: 1, name: title, exact: true })).toBeVisible();
      for (const text of texts) await expect(page.getByText(text).first()).toBeVisible();
      await expectToFit(page);
      await expectAccessible(page);
      await shoot(page, `page-${instance.pluginId}-${index + 1}`, testInfo);
    }
    expect(unknown).toEqual([]);
  });
}

for (const { instance, detail } of boards) {
  if (!detail) continue;
  test(`the detail page of ${instance.name} shows its data, is accessible and fits the screen`, async ({
    page,
  }, testInfo) => {
    const unknown = await serveBoards(page);
    await page.goto('/');
    const frame = await bringUp(page, instance.name);
    await frame.getByRole('link', { name: detail.link, exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: detail.link, exact: true })).toBeVisible();
    for (const name of detail.press) await page.getByRole('button', { name, exact: true }).click();
    for (const text of detail.texts) await expect(page.getByText(text).first()).toBeVisible();
    await expectToFit(page);
    await expectAccessible(page);
    await shoot(page, `page-${instance.pluginId}-detail`, testInfo);
    expect(unknown).toEqual([]);
  });
}

test('the overview works in English after choosing the language', async ({ page }, testInfo) => {
  const unknown = await serveBoards(page);
  await page.route('**/api/auth/sessions', (route) => route.fulfill({ json: { sessions: [] } }));
  await page.route('**/api/auth/passkeys', (route) => route.fulfill({ json: { passkeys: [] } }));
  await page.goto('/settings/security');
  await expectAccessible(page);
  await page.getByLabel('Sprache der Oberfläche').selectOption('English');
  await page.getByRole('button', { name: 'Sprache übernehmen' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Security' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expectAccessible(page);
  await shoot(page, 'security-en', testInfo);

  // Another device: nothing stored there, but the account knows the language.
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: 'Security' })).toBeVisible();

  await page.getByRole('link', { name: 'Overview' }).click();
  for (const { instance } of boards) await bringUp(page, instance.name);
  await expect(page.getByText('Loading …')).toHaveCount(0);
  // Words of the German catalogs that fixtures do not contain.
  await expect(page.getByText(/Wird geladen|Neu starten|Übersicht|Läuft seit|Verbunden|nicht erreichbar/)).toHaveCount(
    0,
  );
  await expectToFit(page);
  await expectAccessible(page);
  await shoot(page, 'widgets-en', testInfo);
  expect(unknown).toEqual([]);
});

test('the overview can be arranged, with half-width cards side by side on wide screens', async ({ page }, testInfo) => {
  const unknown = await serveBoards(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Anordnen' }).click();
  await expect(page.getByRole('heading', { name: 'Übersicht anordnen' })).toBeFocused();
  await expectToFit(page);
  await expectAccessible(page);
  await shoot(page, 'board-editor', testInfo);

  // Everything narrow is the hardest case for the widgets.
  for (const box of await page.getByLabel(/mit halber Breite$/).all()) await box.check();
  await page.getByLabel('Tailscale anzeigen').uncheck();
  await page.getByRole('button', { name: 'Uptime nach oben' }).press('Enter');
  await page.getByRole('button', { name: 'Anordnung speichern' }).click();

  const first = page.getByRole('region', { name: 'Alarme', exact: true });
  const second = page.getByRole('region', { name: boards[0]?.instance.name ?? '', exact: true });
  await expect(first).toBeVisible();
  await expect(page.getByRole('region', { name: 'Tailscale', exact: true })).toHaveCount(0);
  for (const { instance } of boards.filter((b) => b.instance.name !== 'Tailscale')) await bringUp(page, instance.name);
  await expect(page.getByText('Wird geladen')).toHaveCount(0);
  const [a, b] = [await first.boundingBox(), await second.boundingBox()];
  const wide = (page.viewportSize()?.width ?? 0) >= 1280;
  expect(a?.y === b?.y).toBe(wide);
  await expectToFit(page);
  await expectAccessible(page);
  await shoot(page, 'board-arranged', testInfo);
  expect(unknown).toEqual([]);
});

/**
 * A deploy while the page is open: its address serves a new version, and files the tab has not loaded yet are
 * gone. Loading the page again leads to the new version, for which the same build stands in.
 */
async function deploy(page: Page): Promise<void> {
  let current = false;
  await page.route('**/*', async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    current ||= request.isNavigationRequest();
    if (current) return route.fallback();
    if (pathname.startsWith('/assets/')) return route.fulfill({ status: 404 });
    if (pathname !== '/') return route.fallback();
    const response = await route.fetch();
    return route.fulfill({ response, body: (await response.text()).replace('/assets/index-', '/assets/index-new-') });
  });
}

test('after a deploy, a card without its files says so, and shows its data once the page is loaded again', async ({
  page,
}, testInfo) => {
  const unknown = await serveBoards(page);
  const last = boards.at(-1) as (typeof boards)[number];
  await page.goto('/');
  await expect(page.getByText('Knoten und Speicher')).toBeVisible();
  await deploy(page);

  const card = await bringUp(page, last.instance.name);
  await expect(card.getByText('Neue Version, bitte neu laden.')).toBeVisible();
  await expectToFit(page);
  await expectAccessible(page);
  await shoot(page, 'new-version', testInfo);

  const loaded = page.waitForEvent('load');
  await card.getByRole('button', { name: 'Neu laden' }).click();
  await loaded;
  await bringUp(page, last.instance.name);
  await expect(card.getByRole('heading', { level: 3 })).toHaveText(Object.keys(last.widgets));
  expect(unknown).toEqual([]);
});

test('after a deploy, a page without its files loads the new version by itself', async ({ page }) => {
  const unknown = await serveBoards(page);
  await page.goto('/');
  await bringUp(page, 'Proxmox Backup Server');
  const link = page.getByRole('link', { name: 'Jobs und Aufgaben', exact: true });
  await expect(link).toBeVisible();
  await deploy(page);

  const loaded = page.waitForEvent('load');
  await link.click();
  await loaded;
  await expect(page.getByText('Deduplizierung 8,4-fach')).toBeVisible();
  expect(unknown).toEqual([]);
});
