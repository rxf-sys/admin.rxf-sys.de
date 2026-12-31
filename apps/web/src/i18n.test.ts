import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  currentLocale,
  followAccount,
  formatAge,
  formatDateTime,
  formatTime,
  loadLocale,
  localized,
  setTimeZone,
  storeLocale,
  t,
} from './i18n.ts';

const NOON = Date.UTC(2026, 11, 26, 12);

afterEach(async () => {
  vi.restoreAllMocks();
  localStorage.clear();
  await loadLocale();
});

describe('language of the browser', () => {
  it('is German until someone chooses, whatever the browser prefers', async () => {
    vi.spyOn(navigator, 'language', 'get').mockReturnValue('en-US');
    await loadLocale();
    expect([currentLocale(), t('nav.logout'), document.documentElement.lang]).toEqual(['de', 'Abmelden', 'de']);
    localStorage.setItem('rxf.locale', 'fr');
    await loadLocale();
    expect(currentLocale()).toBe('de');
  });

  it('applies the choice to texts, plugin texts, numbers, dates and the document', async () => {
    expect(storeLocale('en')).toBe(true);
    // Only the next page load changes anything, so a page never mixes both.
    expect(t('nav.logout')).toBe('Abmelden');
    await loadLocale();
    setTimeZone('Europe/Berlin');
    expect(t('nav.logout')).toBe('Sign out');
    expect(localized({ de: 'Gäste', en: 'Guests' })).toBe('Guests');
    expect(t('security.othersRevoked', { count: 1234 })).toContain('1,234');
    expect(formatDateTime(NOON)).toBe('26 Dec 2026, 13:00');
    expect(document.documentElement.lang).toBe('en');
  });

  it('gives the time alone for today, and names any other day', async () => {
    await loadLocale();
    setTimeZone('Europe/Berlin');
    // 23:30 UTC is already the 27th in Berlin.
    const now = Date.UTC(2026, 11, 26, 23, 30);
    expect(formatTime(now - 60_000, now)).toBe('00:29');
    expect(formatTime(NOON, now)).toBe('26.12.2026, 13:00');
  });

  it('says how long ago something was: only what is full counts, and seconds go in steps of five', async () => {
    const ages = [-20, 0, 4.9, 5, 8, 119, 120, 119 * 60, 2 * 3600, 47.9 * 3600, 48 * 3600, 400 * 86_400];
    const texts = () => ages.map((seconds) => formatAge(NOON - seconds * 1000, NOON));
    await loadLocale();
    // A browser whose clock is behind shows no age below zero.
    expect(texts()).toEqual([
      'gerade eben',
      'gerade eben',
      'gerade eben',
      'vor 5 s',
      'vor 5 s',
      'vor 115 s',
      'vor 2 min',
      'vor 119 min',
      'vor 2 h',
      'vor 47 h',
      'vor 2 Tagen',
      'vor 400 Tagen',
    ]);
    storeLocale('en');
    await loadLocale();
    expect(new Set(texts())).toEqual(
      new Set([
        'just now',
        '5 s ago',
        '115 s ago',
        '2 min ago',
        '119 min ago',
        '2 h ago',
        '47 h ago',
        '2 days ago',
        '400 days ago',
      ]),
    );
  });

  it('follows the account, and asks for a new page load only when that changes something', () => {
    expect([followAccount(null), followAccount('de')]).toEqual([false, false]);
    expect(localStorage.getItem('rxf.locale')).toBeNull();
    expect(followAccount('en')).toBe(true);
    expect(localStorage.getItem('rxf.locale')).toBe('en');
  });

  it('never asks for another page load when the last one could not bring the language', () => {
    // Stored, but its texts did not load: this page is still German.
    localStorage.setItem('rxf.locale', 'en');
    expect([currentLocale(), followAccount('en')]).toEqual(['de', false]);

    localStorage.clear();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => undefined);
    expect(followAccount('en')).toBe(false);
  });

  it('stays German when the browser blocks its storage, and says that it kept nothing', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    expect(storeLocale('en')).toBe(false);
    // Otherwise the page would load again without end.
    expect(followAccount('en')).toBe(false);
    await loadLocale();
    expect(currentLocale()).toBe('de');
  });
});
