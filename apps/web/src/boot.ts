/**
 * Puts the colours and the density this browser keeps on the page. vite.config.ts loads it as a classic script in
 * the head: the browser paints nothing before it has run, while the app itself starts too late for that. It must
 * not import anything. `appearance.tsx` writes the values, and other tabs hear of a change through `storage`.
 */
{
  const known = (key: string, values: readonly string[]) => {
    const value = localStorage.getItem(key);
    return value !== null && values.includes(value) ? value : null;
  };

  const show = (name: string, value: string | null) => {
    if (value === null) delete document.documentElement.dataset[name];
    else document.documentElement.dataset[name] = value;
  };

  const apply = () => {
    const theme = known('rxf.theme', ['dark', 'light']);
    show('theme', theme);
    show('density', known('rxf.density', ['dense']));
    for (const bar of document.querySelectorAll<HTMLElement>('meta[name="theme-color"]')) {
      const own = bar.dataset.theme;
      const chosen = own === theme ? 'all' : 'not all';
      bar.setAttribute('media', theme === null ? `(prefers-color-scheme: ${own})` : chosen);
    }
  };

  try {
    apply();
    addEventListener('storage', apply);
    // On paper there is no dark background, so light text would be all but invisible.
    addEventListener('beforeprint', () => show('theme', 'light'));
    addEventListener('afterprint', apply);
  } catch {
    // Storage is blocked in this browser: the system decides about the colours.
  }
}
