// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(new URL(path, import.meta.url));
const page = read('../index.html').toString();
const tokens = read('../../../packages/ui/src/tokens.css').toString();

/** Width and height as a PNG states them. */
const sizeOf = (png: Buffer) => `${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`;

describe('the app on the home screen', () => {
  const link = /<link rel="manifest" href="([^"]+)"/.exec(page)?.[1];
  const manifest = JSON.parse(read(`../public${link}`).toString());

  it('opens without the bars of the browser, at the overview', () => {
    expect(manifest).toMatchObject({ id: '/', start_url: '/', scope: '/', display: 'standalone', lang: 'de' });
  });

  it('is called like the page, with a short name for below the icon', () => {
    expect(manifest.name).toBe(/<title>([^<]+)</.exec(page)?.[1]);
    expect(manifest.short_name).toBe('rxf-sys');
  });

  it('has the icons browsers ask for, in the size they are said to have', () => {
    const icons: { src: string; sizes: string; type: string; purpose?: string }[] = manifest.icons;
    expect(icons.map(({ sizes, purpose }) => [sizes, purpose])).toEqual([
      ['192x192', undefined],
      ['512x512', undefined],
      ['512x512', 'maskable'],
    ]);
    for (const { src, sizes, type } of icons) {
      expect([type, sizeOf(read(`../public${src}`))]).toEqual(['image/png', sizes]);
    }
  });

  it('continues its own colours in the bar of the browser and while it starts', () => {
    const [dark, light] = [...tokens.matchAll(/--sunken: (#\w+);/g)].map(([, colour]) => colour);
    const bars = [...page.matchAll(/<meta name="theme-color" data-theme="(\w+)" content="(#\w+)"/g)];
    expect(Object.fromEntries(bars.map(([, theme, colour]) => [theme, colour]))).toEqual({ dark, light });
    expect(manifest.theme_color).toBe(dark);
    expect(manifest.background_color).toBe(/--bg: (#\w+);/.exec(tokens)?.[1]);
  });
});
