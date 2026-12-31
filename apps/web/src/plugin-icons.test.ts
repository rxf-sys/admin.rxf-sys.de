import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pluginIcon } from '@rxf/ui';
import { expect, it } from 'vitest';

const PLUGINS = join(import.meta.dirname, '../../../packages/plugins');

it.each(readdirSync(PLUGINS))('%s names an icon that is drawn', (id) => {
  const { icon } = JSON.parse(readFileSync(join(PLUGINS, id, 'manifest.json'), 'utf8'));
  expect(pluginIcon(icon)).toBe(icon);
});
