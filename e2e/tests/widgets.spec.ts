import { expect, type Locator, type Page } from '@playwright/test';
import { bringUp, serveBoards } from './serve-boards.ts';
import { expectAccessible, expectToFit, shoot, test } from './support.ts';
import { alerts, boards, manifests } from './widget-data.ts';

test('every widget shows its data, is accessible and fits the screen', async ({ page }, testInfo) => {
  // A new plugin has to come with fixtures; channels have no widgets.
  const withWidgets = manifests.filter(({ category }) => category !== 'channel').map(({ id }) => id);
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

test('a card says how old its data is, and counting moves nothing beside it', async ({ page }) => {
  await serveBoards(page);
  // The data is as old as the clock is behind, so it has just arrived.
  await page.clock.install({ time: Date.now() - 8_000 });
  await page.goto('/');
  const card = await bringUp(page, 'Uptime');
  const age = card.getByRole('time').first();
  const place = async () => (await card.getByRole('button', { name: 'Aktionen' }).boundingBox())?.x;
  await expect(age).toHaveText('gerade eben');
  const start = await place();
  for (const [ms, text] of [
    [12_000, /^vor 1\d s$/],
    [100_000, /^vor 11\d s$/],
    [40 * 60_000, 'vor 41 min'],
    [30 * 3_600_000, 'vor 30 h'],
    [30 * 86_400_000, 'vor 31 Tagen'],
  ] as const) {
    await page.clock.fastForward(ms);
    await expect(age).toHaveText(text);
    expect(await place()).toBe(start);
  }
});

test('a card names the part that is older than the rest', async ({ page }) => {
  await serveBoards(page);
  await page.goto('/');
  const card = await bringUp(page, 'Proxmox Backup Server');
  await expect(card.getByText('Überfällig: Jobs: vor 47 min', { exact: true })).toBeVisible();
});

/** The names of all buttons and links, the way a screen reader hears them. */
async function offers(place: Locator): Promise<string[]> {
  const names = [...(await place.ariaSnapshot()).matchAll(/(?:button|link) "([^"]+)"/g)].map(([, name = '']) => name);
  return [...new Set(names)];
}

for (const { instance, widgets, pages } of boards) {
  test(`the page of ${instance.name} offers all its card does, is accessible and fits the screen`, async ({
    page,
  }, testInfo) => {
    const unknown = await serveBoards(page);
    await page.goto('/');
    const card = await bringUp(page, instance.name);
    await expect(card.getByRole('heading', { level: 3 })).toHaveText(Object.keys(widgets));
    await expect(card.getByText('Wird geladen')).toHaveCount(0);
    const onCard = (await offers(card)).filter((name) => name !== instance.name);

    await card.getByRole('link', { name: instance.name, exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: instance.name, exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { level: 2 })).toHaveText(Object.keys(widgets));
    for (const text of Object.values(widgets).flat()) await expect(page.getByText(text).first()).toBeVisible();
    expect(await offers(page.getByRole('main'))).toEqual(expect.arrayContaining(onCard));
    await expectToFit(page);
    await expectAccessible(page);
    await shoot(page, `page-${instance.pluginId}`, testInfo);

    // A new page has to come with expectations.
    const titles = Object.keys(pages);
    const tabs = page.getByRole('navigation', { name: `Seiten von ${instance.name}` });
    await expect(tabs.getByRole('link')).toHaveText(titles.length > 0 ? ['Status', ...titles] : []);
    for (const [index, [title, texts]] of Object.entries(pages).entries()) {
      const tab = tabs.getByRole('link', { name: title, exact: true });
      await tab.click();
      await expect(tab).toHaveAttribute('aria-current', 'page');
      for (const text of texts) await expect(page.getByText(text).first()).toBeVisible();
      await expectToFit(page);
      await expectAccessible(page);
      await shoot(page, `page-${instance.pluginId}-${index + 1}`, testInfo);
    }
    expect(unknown).toEqual([]);
  });
}

test('the page of an integration starts at the top, and going back leads to its card again', async ({ page }) => {
  await serveBoards(page);
  await page.goto('/');
  // The browser remembers the distance from the top, so the page has to have its full height before one leaves.
  for (const { instance } of boards) await bringUp(page, instance.name);
  await expect(page.getByText('Wird geladen')).toHaveCount(0);
  const link = (await bringUp(page, 'Docker')).getByRole('link', { name: 'Docker', exact: true });
  // Clear of the bars at the top and the bottom, so that the click does not scroll once more.
  await link.evaluate((element) => element.scrollIntoView({ block: 'center' }));
  const place = await link.boundingBox();
  await link.click();
  await expect(page.getByRole('heading', { level: 1, name: 'Docker', exact: true })).toBeInViewport();
  await page.goBack();
  // The cards above have to be as high as before at once, although each of them loads anew.
  await expect.poll(() => link.boundingBox()).toEqual(place);
});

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

for (const { id, name } of manifests) {
  test(`the form of ${name.de} marks what is wrong, is accessible and fits the screen`, async ({ page }, testInfo) => {
    const unknown = await serveBoards(page);
    await page.route('**/api/plugins/catalog', (route) => route.fulfill({ json: { plugins: manifests } }));
    // Nothing is set up yet, so every plugin can be chosen.
    await page.route('**/api/instances', (route) => route.fulfill({ json: { instances: [] } }));
    await page.goto('/onboarding');
    await page.getByRole('button', { name: `${name.de} auswählen`, exact: true }).click();
    const form = page.locator('form');
    await expect(form.getByText('Wird geladen')).toHaveCount(0);
    // Fits no field that has rules. Number fields do not take it.
    for (const field of await form.locator('textarea, input:not([type=number], [type=checkbox])').all()) {
      await field.fill('!');
      await field.blur();
    }
    await expect(form.locator('[aria-invalid=true]').first()).toBeVisible();
    await expectToFit(page);
    await expectAccessible(page);
    await shoot(page, `form-${id}`, testInfo);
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
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expectAccessible(page);
  await shoot(page, 'security-en', testInfo);

  // Another device: nothing stored there, but the account knows the language.
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();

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
  // One looks for the name first, so it does not give way to all that stands beside it.
  for (const [card, name] of [
    ['Proxmox VE', 'pve1'],
    ['Docker', 'immich'],
    ['Uptime', 'Dashboard'],
  ] as const) {
    const box = await page
      .getByRole('region', { name: card, exact: true })
      .getByText(name, { exact: true })
      .boundingBox();
    expect(box?.width, name).toBeGreaterThan(150);
  }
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
