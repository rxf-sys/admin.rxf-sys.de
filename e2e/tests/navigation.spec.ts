import { expect } from '@playwright/test';
import { serveBoards } from './serve-boards.ts';
import { expectAccessible, expectToFit, openAccount, openMenu, shoot, test } from './support.ts';
import { alerts, boards } from './widget-data.ts';

test('every integration is one step away, with a sign where something is wrong', async ({ page }, testInfo) => {
  await serveBoards(page);
  await page.goto('/');
  await expect(page).toHaveTitle(`(${alerts.length}) rxf-sys Control`);
  await openMenu(page);
  const list = page.getByRole('list', { name: 'Integrationen' });
  await expect(list.getByRole('link')).toHaveCount(boards.length);
  await expect(list.getByRole('link', { name: 'FRITZ!Box', exact: true })).toBeVisible();
  await expectToFit(page);
  await expectAccessible(page);
  await shoot(page, 'navigation', testInfo);
  await list.getByRole('link', { name: 'Docker Kritisch', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Docker', exact: true })).toBeVisible();
});

test('in a narrow window, the menu takes the focus and gives it back', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await serveBoards(page);
  await page.goto('/');
  const button = page.getByRole('button', { name: 'Menü', exact: true });
  const menu = page.getByRole('dialog', { name: 'Menü' });
  await button.press('Enter');
  await expect(menu.getByRole('button', { name: 'Menü schließen' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(button).toBeFocused();

  await button.press('Enter');
  await menu.getByRole('link', { name: 'Alarme' }).press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Alarme' })).toBeVisible();
  await expect(menu).toBeHidden();
  await expect(button).toBeFocused();

  await button.click();
  await expect(menu).toBeVisible();
  await page.mouse.click(380, 400);
  await expect(menu).toBeHidden();
});

test('in a narrow window, the bars do not cover what has the focus', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await serveBoards(page);
  await page.goto('/');
  await expect(page.getByRole('region')).toHaveCount(boards.length + 1);
  const covered = await page
    .getByRole('main')
    .locator('a, button')
    .evaluateAll((places) => {
      const [top, bottom] = ['header', 'main + nav'].map((bar) =>
        places[0].ownerDocument.querySelector(bar).getBoundingClientRect(),
      );
      // Down the whole page, and up again.
      return [...places, ...places.toReversed()].flatMap((place) => {
        place.focus();
        const box = place.getBoundingClientRect();
        return box.top >= top.bottom && box.bottom <= bottom.top ? [] : [`${place.textContent} at ${box.top}`];
      });
    });
  expect(covered).toEqual([]);
});

test('in a low window, the sidebar scrolls between the name and the account', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 400 });
  await serveBoards(page);
  await page.goto('/');
  const navigation = page.getByRole('navigation', { name: 'Hauptnavigation' });
  await expect(navigation.getByRole('list', { name: 'Integrationen' })).toBeVisible();
  await navigation.getByRole('link', { name: 'Einstellungen' }).focus();
  await expect(navigation.getByRole('link', { name: 'Einstellungen' })).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('banner').getByText('rxf-sys Control')).toBeInViewport({ ratio: 1 });
  await openAccount(page);
  await expect(page.getByRole('button', { name: 'Abmelden' })).toBeInViewport({ ratio: 1 });
});

test('a sign-out that fails says so, however far down the page is', async ({ page }) => {
  await serveBoards(page);
  await page.route('**/api/auth/logout', (route) => route.abort());
  await page.goto('/');
  await page.getByRole('region', { name: boards.at(-1)?.instance.name ?? '', exact: true }).scrollIntoViewIfNeeded();
  await openAccount(page);
  await page.getByRole('button', { name: 'Abmelden' }).click();
  await expect(page.getByRole('alert')).toBeInViewport({ ratio: 1 });
});
