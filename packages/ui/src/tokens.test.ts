// @vitest-environment node
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const tokens = readFileSync(new URL('./tokens.css', import.meta.url)).toString();

/** What stands between the braces after a selector. */
function valuesOf(selector: string): string[] {
  const [, rest] = tokens.split(`${selector} {`);
  if (!rest) throw new Error(`tokens.css has no ${selector}`);
  return rest
    .slice(0, rest.indexOf('}'))
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

it('has the same light colours whether the system or someone chose them', () => {
  expect(valuesOf(':root[data-theme="light"]')).toEqual(valuesOf(':root:not([data-theme="dark"])'));
});
