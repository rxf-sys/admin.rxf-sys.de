import {
  createHttpClient,
  createNetClient,
  createTokenCache,
  type PluginContext,
  type RequestRule,
  type ServerPlugin,
  type Target,
} from '@rxf/sdk';
import type { FastifyBaseLogger } from 'fastify';
import type { InstanceRow, InstanceStore } from './instances.ts';

interface ContextOptions {
  store: InstanceStore;
  log: FastifyBaseLogger;
  now: () => number;
  /** Limit of a single request; the whole call ends with `signal`. */
  timeoutMs: number;
  signal: AbortSignal;
  /** Narrows what may be sent; the plugin's collect rules by default. */
  requests?: readonly RequestRule[];
}

/**
 * A plugin context for one call, limited to the instance's targets (stored pins applied) and collect rules.
 * Close `ctx.http` afterwards. `targets` are those of the config, without pins.
 */
export function callContext(
  row: InstanceRow,
  plugin: ServerPlugin,
  { store, log, now, timeoutMs, signal, requests = plugin.requests.collect }: ContextOptions,
): { ctx: PluginContext<never>; targets: Target[] } {
  const { config, secretValues } = store.runtimeConfig(row);
  const typed = plugin.config.schema.parse(config);
  const targets = store.targets(plugin, row, typed);
  const allowBlockedAddresses = plugin.allowBlockedAddresses?.(typed) ?? false;
  return {
    ctx: {
      config: typed as never,
      secrets: secretValues,
      http: createHttpClient({ targets, requests, timeoutMs, allowBlockedAddresses }),
      net: createNetClient({ targets, timeoutMs, allowBlockedAddresses }),
      tokens: createTokenCache(now),
      log: log.child({ instanceId: row.id, pluginId: row.pluginId }),
      now,
      signal,
    },
    targets: plugin.targets(typed),
  };
}
