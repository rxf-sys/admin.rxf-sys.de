/**
 * After a deploy an open tab still runs the old version, and files it has not loaded yet are gone. The name of
 * the entry script tells the versions apart: it changes with every change to the app.
 */

const RELOADED = 'rxf.reloaded';

const ownEntry = () => document.querySelector('script[type="module"]')?.getAttribute('src');

/** Whether the server has another version of the app than this tab runs. */
export async function hasNewVersion(): Promise<boolean> {
  const response = await fetch('/', { cache: 'no-store' });
  if (!response.ok) return false;
  const served = /<script type="module"[^>]* src="([^"]+)"/.exec(await response.text())?.[1];
  return served !== undefined && served !== ownEntry();
}

/** Loads the page again, but only once from each version: if the old one comes back, this must not go in circles. */
export function reloadOnce(): void {
  const entry = ownEntry();
  if (!entry || sessionStorage.getItem(RELOADED) === entry) return;
  sessionStorage.setItem(RELOADED, entry);
  window.location.reload();
}
