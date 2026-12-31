import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pluginIcon } from '@rxf/ui';
import { describe, expect, it } from 'vitest';
import { webPluginQuery } from './plugins.ts';

/** What the interface relies on in every plugin; the types cannot say it. */

const PLUGINS = join(import.meta.dirname, '../../../packages/plugins');

describe.each(readdirSync(PLUGINS))('%s', (id) => {
  it('names an icon that is drawn', () => {
    const { icon } = JSON.parse(readFileSync(join(PLUGINS, id, 'manifest.json'), 'utf8'));
    expect(pluginIcon(icon)).toBe(icon);
  });

  it('has a name for each of its collectors, unless there is only one or they come from the config', async () => {
    const { default: server } = await import(join(PLUGINS, id, 'server/index.ts'));
    const sources: { id: string }[] = [server.collectors, server.stream].flatMap((source) =>
      typeof source === 'function' ? [] : (source ?? []),
    );
    const web = await webPluginQuery(id).queryFn?.({} as never);
    const named = Object.keys((web && 'collectors' in web && web.collectors) || {});
    expect(named.sort()).toEqual(sources.length > 1 ? sources.map((source) => source.id).sort() : []);
  });
});
