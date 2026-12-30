import { type ReactNode, useLayoutEffect, useRef } from 'react';

/** Whether the main region that went away last had the focus. */
let focusLeft = false;

/**
 * The main region, where the skip link leads. Whoever is there keeps the place when another screen replaces this
 * one, for example the page its loading screen; otherwise the browser would start over at the top.
 */
export function Main({ className, children }: { className: string | undefined; children: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const main = ref.current;
    // Unless the new screen has put the focus into one of its fields.
    if (focusLeft && !main?.contains(document.activeElement)) main?.focus();
    focusLeft = false;
    return () => {
      focusLeft = document.activeElement === main;
    };
  }, []);
  return (
    <main id="main" ref={ref} className={className} tabIndex={-1}>
      {children}
    </main>
  );
}
