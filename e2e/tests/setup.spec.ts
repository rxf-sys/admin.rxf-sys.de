import { readFile } from 'node:fs/promises';
import { expect } from '@playwright/test';
import {
  credentials,
  expectAccessible,
  openAccount,
  saveCredentials,
  serverLog,
  shootAllVariants,
  signIn,
  takeBackupCode,
  test,
  totp,
} from './support.ts';

const API_PORT = 3100;

const USERNAME = 'robin';
const PASSWORD = 'correct horse battery staple';

test('first start: setup code from the log, admin account, second factor, backup codes', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/setup$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Ersteinrichtung');
  await expectAccessible(page);
  await shootAllVariants(page, 'setup');

  // A wrong code is refused with a message instead of a dead end.
  await page.getByLabel('Setup-Code').fill('AAAAA-AAAAA-AAAAA-AAAAA');
  await page.getByLabel('Benutzername für das Admin-Konto').fill(USERNAME);
  await page.getByLabel('Passwort', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Admin-Konto anlegen' }).click();
  await expect(page.getByRole('alert')).toContainText('Setup-Code stimmt nicht');

  const codes = [...serverLog().matchAll(/Setup code \(valid 24 h, replaced on restart\): ([A-Z0-9-]+)/g)];
  const setupCode = codes.at(-1)?.[1];
  expect(setupCode).toBeTruthy();
  await page.getByLabel('Setup-Code').fill(setupCode as string);
  await page.getByRole('button', { name: 'Admin-Konto anlegen' }).click();

  await expect(page).toHaveURL(/\/enrol$/);
  const secretBox = page.locator('code');
  await expect(secretBox).toHaveText(/[A-Z2-7 ]{16,}/);
  await expectAccessible(page);
  await shootAllVariants(page, 'enrol');
  const totpSecret = (await secretBox.innerText()).replaceAll(' ', '');
  await page.getByLabel('Code aus der App').fill(totp(totpSecret));
  await page.getByRole('button', { name: 'Einrichten', exact: true }).click();

  const list = page.getByRole('list', { name: 'Backup-Codes' });
  await expect(list.getByRole('listitem')).toHaveCount(10);
  const backupCodes = await list.getByRole('listitem').allInnerTexts();
  saveCredentials({ username: USERNAME, password: PASSWORD, totpSecret, backupCodes });
  await expectAccessible(page);
  await shootAllVariants(page, 'backup-codes');

  await page.getByRole('button', { name: 'Codes gesichert, weiter' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Übersicht' })).toBeVisible();

  // Setup is closed for good: signing out leads to the login, not back to setup.
  await openAccount(page);
  await page.getByRole('button', { name: 'Abmelden', exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);
});

test('onboarding: uptime check against the server itself; an empty board loads no plugin code', async ({ page }) => {
  const scripts: string[] = [];
  page.on('request', (request) => {
    if (request.resourceType() === 'script') scripts.push(new URL(request.url()).pathname);
  });
  await signIn(page);
  await expect(page.getByText('Lege die erste Integration an')).toBeVisible();
  // An empty board loads no plugin code at all (ADR 0003, runtime half of the isolation proof).
  expect(scripts.filter((path) => path.includes('/plugin-'))).toEqual([]);

  await page.getByRole('link', { name: 'Integration hinzufügen' }).click();
  await expect(page.getByText('Schritt 1 von 3')).toBeVisible();
  await expectAccessible(page);
  await shootAllVariants(page, 'onboarding-catalog');
  await page.getByRole('button', { name: 'Uptime auswählen' }).click();

  await page.getByLabel('Name', { exact: true }).fill('Dashboard-API');
  await page.getByLabel('URL', { exact: true }).fill(`http://127.0.0.1:${API_PORT}/api/healthz`);
  await page.getByLabel(/Prüfungen gegen diesen Host erlauben/).check();
  await expectAccessible(page);
  await shootAllVariants(page, 'onboarding-connect');
  await page.getByRole('button', { name: 'Speichern und prüfen' }).click();

  // Creating an instance brings targets: the re-authentication dialog asks first (ADR 0005).
  const dialog = page.getByRole('dialog', { name: 'Identität bestätigen' });
  await dialog.getByLabel('Passwort', { exact: true }).fill(credentials().password);
  await dialog.getByLabel('Code aus der App oder Backup-Code').fill(takeBackupCode());
  await dialog.getByRole('button', { name: 'Bestätigen', exact: true }).click();

  await expect(page.getByText('Die Verbindung passt.')).toBeVisible();
  await expectAccessible(page);
  await shootAllVariants(page, 'onboarding-test');
  await page.getByRole('button', { name: 'Aktivieren' }).click();

  await expect(page.getByRole('heading', { level: 1, name: 'Übersicht' })).toBeVisible();
  await expect(page.getByText('1 von 1 erreichbar')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText('Dashboard-API')).toBeVisible();
  const pluginScripts = scripts.filter((path) => path.includes('/plugin-'));
  expect(pluginScripts.length).toBeGreaterThan(0);
  expect(pluginScripts.every((path) => path.includes('/plugin-uptime-'))).toBe(true);
});

test('actions, then managing the integration and accounts in one elevated session', async ({ page, browser }) => {
  await signIn(page);
  await expect(page.getByText('1 von 1 erreichbar')).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Aktionen' }).click();
  const manage = page.getByRole('dialog', { name: /Aktionen für/ });
  await manage.getByRole('checkbox', { name: /Jetzt prüfen/ }).check();
  await expectAccessible(page);
  await shootAllVariants(page, 'actions-manage');
  await manage.getByRole('button', { name: 'Speichern' }).click();

  // Enabling actions is a security setting: admin plus a fresh re-authentication (ADR 0003).
  const reauth = page.getByRole('dialog', { name: 'Identität bestätigen' });
  await reauth.getByLabel('Passwort', { exact: true }).fill(credentials().password);
  await reauth.getByLabel('Code aus der App oder Backup-Code').fill(takeBackupCode());
  await reauth.getByRole('button', { name: 'Bestätigen', exact: true }).click();
  await expect(manage).toBeHidden();

  await page.getByRole('button', { name: 'Dashboard-API jetzt prüfen' }).click();
  await expect(page.getByRole('status').filter({ hasText: /HTTP 200, \d+ ms/ })).toBeVisible({ timeout: 15_000 });

  // The same session goes on, because every sign-in and re-authentication uses up one of ten backup codes.
  await page.getByRole('link', { name: 'Einstellungen' }).click();
  await expect(page.getByText('Uptime · Aktiv')).toBeVisible();
  await expectAccessible(page);
  await shootAllVariants(page, 'integrations');

  await page.getByRole('link', { name: 'Uptime bearbeiten' }).click();
  await expect(page.getByLabel('URL', { exact: true })).toHaveValue(`http://127.0.0.1:${API_PORT}/api/healthz`);
  await expectAccessible(page);
  await shootAllVariants(page, 'integration-edit');
  await page.getByLabel('Name der Integration').fill('Dienste');
  await page.getByRole('button', { name: 'Speichern und prüfen' }).click();
  await expect(page.getByText('Die Änderungen gelten bereits.')).toBeVisible();
  await expectAccessible(page);
  await page.getByRole('link', { name: 'Fertig' }).click();

  await page.getByRole('button', { name: 'Dienste pausieren' }).click();
  await expect(page.getByText('Uptime · Pausiert')).toBeVisible();
  await page.getByRole('button', { name: 'Dienste fortsetzen' }).click();
  await expect(page.getByText('Uptime · Aktiv')).toBeVisible();

  await page.getByRole('button', { name: 'Dienste entfernen' }).click();
  const remove = page.getByRole('dialog', { name: 'Dienste entfernen?' });
  await expect(remove.getByRole('button', { name: 'Endgültig entfernen' })).toBeDisabled();
  await remove.getByLabel('Zum Bestätigen „Dienste“ eintippen').fill('Dienste');
  await expectAccessible(page);
  await shootAllVariants(page, 'integration-remove');
  await expect(remove.getByRole('button', { name: 'Endgültig entfernen' })).toBeEnabled();
  // The other projects sign in to a dashboard with this instance, so it stays.
  await remove.getByRole('button', { name: 'Abbrechen' }).click();
  await expect(remove).toBeHidden();
  await expect(page.getByText('Uptime · Aktiv')).toBeVisible();

  // A rule every running check breaks, so an alert fires with the next run.
  await page.getByRole('link', { name: 'Übersicht' }).click();
  await expect(page.getByText('Keine Alarme.')).toBeVisible();
  await page.getByRole('link', { name: 'Verlauf' }).click();
  await expect(page.getByText('Noch keine Alarme.')).toBeVisible();
  await page.getByRole('link', { name: 'Regeln und Kanäle' }).click();
  await page.getByRole('button', { name: 'Regel anlegen' }).click();
  const rule = page.getByRole('dialog', { name: 'Neue Regel' });
  await rule.getByLabel('Name').fill('Antwortet');
  await rule.getByLabel('Messwert').selectOption('uptime.status');
  await rule.getByLabel('Grenzwert').fill('0');
  await rule.getByLabel('Dauer in Minuten').fill('0');
  await expectAccessible(page);
  await shootAllVariants(page, 'alert-rule');
  await rule.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByText('Regel gespeichert.')).toBeVisible();
  await expectAccessible(page);
  await shootAllVariants(page, 'alert-rules');
  await page.getByRole('link', { name: 'Offen und Verlauf' }).click();
  await expect(page.getByRole('list', { name: 'Offen' }).getByText('Dashboard-API')).toBeVisible();
  await expect(page.getByRole('list', { name: 'Verlauf' }).getByText('Ausgelöst')).toBeVisible();
  await expectAccessible(page);
  await shootAllVariants(page, 'alerts');
  await page.getByRole('link', { name: 'Regeln und Kanäle' }).click();
  await page.getByRole('button', { name: 'Regel „Abfragen schlagen fehl“ bearbeiten' }).click();
  await expect(page.getByRole('dialog').getByText(/nicht erreichbar ist/)).toBeVisible();
  await expectAccessible(page);
  await shootAllVariants(page, 'alert-rule-instance');
  await page.getByRole('button', { name: 'Abbrechen' }).click();

  // A channel through the real form; the address guard refuses the container itself (ADR 0008, T8).
  await page.getByRole('link', { name: 'Kanal einrichten' }).click();
  await page.getByRole('button', { name: 'E-Mail auswählen' }).click();
  await page.getByLabel('SMTP-Server').fill('127.0.0.1');
  await page.getByLabel('Absender').fill('admin@example.org');
  await page.getByLabel('Empfänger').fill('robin@example.org');
  await expectAccessible(page);
  await shootAllVariants(page, 'channel-email');
  await page.getByRole('button', { name: 'Speichern und prüfen' }).click();
  await expect(page.getByText('TARGET_BLOCKED')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Aktivieren' })).toBeDisabled();
  await page.goto('/alerts/rules');
  await expect(page.getByRole('list', { name: 'Benachrichtigungen' }).getByText('Entwurf')).toBeVisible();
  await expectAccessible(page);
  await shootAllVariants(page, 'alerts-channel');

  await page.getByRole('link', { name: 'Übersicht' }).click();
  await page.getByRole('button', { name: 'Alarm für Dashboard-API übernehmen' }).click();
  await expect(page.getByText(/Antwortet: 1 .*übernommen von/)).toBeVisible();
  await expectAccessible(page);
  await shootAllVariants(page, 'dashboard-alert');
  await page.goto('/alerts/rules');
  await page.getByRole('button', { name: 'Regel „Antwortet“ bearbeiten' }).click();
  await page.getByRole('button', { name: 'Regel entfernen' }).click();
  await page.getByRole('link', { name: 'Offen und Verlauf' }).click();
  await expect(page.getByRole('list', { name: 'Verlauf' }).getByText('Behoben')).toBeVisible();

  await page.getByRole('link', { name: 'Einstellungen' }).click();
  await page.getByRole('link', { name: 'Konten' }).click();
  await page.getByLabel('Benutzername').fill('mara');
  await page.getByLabel('Rolle', { exact: true }).selectOption('operator');
  await page.getByRole('button', { name: 'Konto anlegen' }).click();
  await expect(page.getByText('Operator · Aktiv · 2FA fehlt noch')).toBeVisible();
  const password = await page.getByRole('status').locator('code').innerText();
  await expectAccessible(page);
  await shootAllVariants(page, 'accounts');

  // The new account signs in with that password and has to enrol a second factor before anything else.
  const other = await browser.newContext();
  const guest = await other.newPage();
  await guest.goto('/login');
  await guest.getByLabel('Benutzername').fill('mara');
  await guest.getByLabel('Passwort', { exact: true }).fill(password);
  await guest.getByRole('button', { name: 'Anmelden', exact: true }).click();
  await expect(guest).toHaveURL(/\/enrol$/);

  await page.getByRole('button', { name: 'mara deaktivieren' }).click();
  const disable = page.getByRole('dialog', { name: 'mara deaktivieren' });
  await expectAccessible(page);
  await shootAllVariants(page, 'account-disable');
  await disable.getByRole('button', { name: 'Deaktivieren' }).click();
  await expect(page.getByText('Operator · Deaktiviert · 2FA fehlt noch')).toBeVisible();
  await guest.reload();
  await expect(guest).toHaveURL(/\/login$/);
  await other.close();

  await page.getByRole('link', { name: 'Protokoll' }).click();
  const log = page.getByRole('list', { name: 'Protokoll' });
  await expect(log.getByRole('listitem').first()).toContainText('Konto geändert');
  await log.getByRole('listitem').first().getByText('Details').click();
  await expectAccessible(page);
  await shootAllVariants(page, 'audit');
  await page.getByLabel('Bereich').selectOption('user');
  await expect(log.getByRole('listitem')).toHaveCount(2);
  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Als CSV laden' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^audit-\d{4}-\d{2}-\d{2}\.csv$/);
  const csv = await readFile(await file.path(), 'utf8');
  expect(csv).toContain('"user.created","success"');
  expect(csv).not.toContain(password);

  await page.getByRole('link', { name: 'Einstellungen' }).click();
  await page.getByRole('link', { name: 'Instanz' }).click();
  await page.getByLabel('Zeitzone').selectOption('Europe/Berlin');
  await page.getByLabel('5-Minuten-Werte').fill('20');
  await expect(page.getByText('Eine Frist wird kürzer.')).toBeVisible();
  await expectAccessible(page);
  await shootAllVariants(page, 'instance');
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByText('Gespeichert.')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Zeitzone')).toHaveValue('Europe/Berlin');
});
