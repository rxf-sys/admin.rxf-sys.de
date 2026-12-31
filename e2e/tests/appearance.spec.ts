import { expect } from '@playwright/test';
import { bringUp, serveBoards } from './serve-boards.ts';
import { expectAccessible, expectToFit, openAccount, shoot, test } from './support.ts';
import { boards } from './widget-data.ts';

const GROUND = { dark: 'rgb(18, 21, 23)', light: 'rgb(244, 245, 242)' };
const NAME = { dark: 'Dunkel', light: 'Hell' };
const opposite = (scheme: string | null | undefined) => (scheme === 'dark' ? 'light' : 'dark');

test('the page never shows the wrong colours, not even before the app has started', async ({ page, colorScheme }) => {
  const chosen = opposite(colorScheme);
  await page.addInitScript(`
    localStorage.setItem('rxf.theme', '${chosen}');
    new MutationObserver((_, observer) => {
      if (!document.body) return;
      observer.disconnect();
      window.themeOfTheBody = document.documentElement.dataset.theme;
    }).observe(document, { childList: true, subtree: true });
  `);
  // The app never arrives, so this is what one sees while it loads.
  await page.route('**/assets/index-*.js', () => undefined);
  await page.goto('/', { waitUntil: 'commit' });
  await expect(page.locator('#root')).toBeAttached();
  await expect(page.locator('body')).toHaveCSS('background-color', GROUND[chosen]);
  // Without a body nothing is painted, so the colours were right from the first frame on.
  expect(await page.evaluate('themeOfTheBody')).toBe(chosen);
  await expect(page.locator('#root')).toBeEmpty();
});

test('one chooses colours and density at the account, and both stay', async ({ page, colorScheme }, testInfo) => {
  const system = colorScheme === 'dark' ? 'dark' : 'light';
  const chosen = opposite(system);
  const heightOf = async (name: string) =>
    (await page.getByRole('region', { name, exact: true }).boundingBox())?.height ?? 0;
  const loadAll = async () => {
    for (const { instance } of boards) {
      const card = await bringUp(page, instance.name);
      await expect(card.getByText('Wird geladen')).toHaveCount(0);
    }
  };
  const choose = (name: string) => page.getByRole('radio', { name, exact: true }).click();
  await serveBoards(page);
  await page.goto('/');
  await loadAll();
  const calm = await heightOf('Docker');

  await openAccount(page);
  await expect(page.getByRole('button', { name: 'Abmelden' })).toBeInViewport({ ratio: 1 });
  await choose(NAME[chosen]);
  await expect(page.locator('body')).toHaveCSS('background-color', GROUND[chosen]);
  await choose('Dicht');
  await expect.poll(() => heightOf('Docker')).toBeLessThan(calm);
  await expectToFit(page);
  await expectAccessible(page);
  await shoot(page, 'appearance', testInfo);

  await page.reload();
  await loadAll();
  await expect(page.locator('body')).toHaveCSS('background-color', GROUND[chosen]);
  expect(await heightOf('Docker')).toBeLessThan(calm);
  await expectToFit(page);
  await expectAccessible(page);
  await shoot(page, 'dense', testInfo);

  await openAccount(page);
  await choose('System');
  await choose('Ruhig');
  await expect(page.locator('body')).toHaveCSS('background-color', GROUND[system]);
  await expect.poll(() => heightOf('Docker')).toBe(calm);
});
