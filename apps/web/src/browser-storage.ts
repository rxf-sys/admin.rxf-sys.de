/** What someone chose for this browser alone, such as its language or its colours. Null when nothing is kept. */
export function readChoice(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    // Storage is blocked in this browser, so there is no choice to read.
    return null;
  }
}

/** Null goes back to the default. False when this browser keeps nothing. */
export function keepChoice(key: string, value: string | null): boolean {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    return false;
  }
  // By itself, the browser tells only the other tabs.
  window.dispatchEvent(new StorageEvent('storage', { key }));
  // Some browsers drop the value without an error.
  return readChoice(key) === value;
}
