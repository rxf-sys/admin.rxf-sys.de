import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import page from '../index.html?raw';

/** The page as the browser has it when the script runs: its head is read, the app is not there yet. */
async function boot() {
  document.head.innerHTML = /<head>([\s\S]*)<\/head>/.exec(page)?.[1] ?? '';
  vi.resetModules();
  await import('./boot.ts');
}

const shown = () => ({ ...document.documentElement.dataset });

/** Which of the two colours of the browser's own bar counts, and when. */
const bars = () =>
  Object.fromEntries(
    [...document.querySelectorAll<HTMLElement>('meta[name="theme-color"]')].map((bar) => [
      bar.dataset.theme,
      bar.getAttribute('media'),
    ]),
  );

const inAnotherTab = (key: string, value: string | null) => {
  if (value === null) localStorage.removeItem(key);
  else localStorage.setItem(key, value);
  window.dispatchEvent(new StorageEvent('storage', { key, newValue: value }));
};

beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.restoreAllMocks();
  for (const name of Object.keys(document.documentElement.dataset)) delete document.documentElement.dataset[name];
});

describe('the script before the first paint', () => {
  it('uses the colours and the density this browser keeps', async () => {
    localStorage.setItem('rxf.theme', 'light');
    localStorage.setItem('rxf.density', 'dense');
    await boot();
    expect(shown()).toEqual({ theme: 'light', density: 'dense' });
  });

  it('leaves the colours to the system unless someone chose', async () => {
    await boot();
    expect(shown()).toEqual({});
    expect(bars()).toEqual({ dark: '(prefers-color-scheme: dark)', light: '(prefers-color-scheme: light)' });
  });

  it('takes nothing it does not know', async () => {
    localStorage.setItem('rxf.theme', 'pink');
    localStorage.setItem('rxf.density', 'airy');
    await boot();
    expect(shown()).toEqual({});
  });

  it('gives the bar of the browser the same colour', async () => {
    localStorage.setItem('rxf.theme', 'light');
    await boot();
    expect(bars()).toEqual({ dark: 'not all', light: 'all' });
  });

  it('follows a choice made in another tab, and back to the system', async () => {
    await boot();
    inAnotherTab('rxf.theme', 'dark');
    inAnotherTab('rxf.density', 'dense');
    expect(shown()).toEqual({ theme: 'dark', density: 'dense' });
    expect(bars()).toEqual({ dark: 'all', light: 'not all' });
    inAnotherTab('rxf.theme', null);
    inAnotherTab('rxf.density', null);
    expect(shown()).toEqual({});
    expect(bars()).toEqual({ dark: '(prefers-color-scheme: dark)', light: '(prefers-color-scheme: light)' });
  });

  it('prints in light colours, because browsers leave the dark background out', async () => {
    localStorage.setItem('rxf.theme', 'dark');
    await boot();
    window.dispatchEvent(new Event('beforeprint'));
    expect(shown()).toEqual({ theme: 'light' });
    window.dispatchEvent(new Event('afterprint'));
    expect(shown()).toEqual({ theme: 'dark' });
  });

  it('leaves everything as it is where the browser blocks storage', async () => {
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    await boot();
    expect(shown()).toEqual({});
  });
});
