import { type ActionTarget, type Capability, defineServerPlugin, PluginHttpError } from '@rxf/sdk';
import * as z from 'zod/mini';
import { CfError, cfCall, cfGraphql, HEX_ID, verify } from './api.ts';
import { collectTunnels, collectZones } from './collect.ts';
import { API, config } from './config.ts';
import { recording } from './recording.ts';

const ACCOUNT = '/client/v4/accounts/*';

/** Each step of the connection test reads with one right (docs/integrations/cloudflare.md). */
async function step(capabilities: Capability[], id: string, code: string, run: () => Promise<unknown>) {
  try {
    await run();
    capabilities.push({ id, status: 'ok' });
  } catch (error) {
    if (error instanceof CfError && (error.code === 'CF_FORBIDDEN' || error.code === 'CF_ANALYTICS')) {
      capabilities.push({ id, status: 'missing', code, message: id });
    } else if (error instanceof CfError || error instanceof PluginHttpError) {
      capabilities.push({ id, status: 'failed', code: error.code, message: error.message });
    } else {
      throw error;
    }
  }
}

/** The zone a purge works on: only entities the zones collector wrote, with a 32-hex id. */
function zoneOf(target: ActionTarget | null): string {
  const id = target?.externalId.replace(/^zone\//, '') ?? '';
  if (target?.attrs.kind !== 'zone' || !HEX_ID.test(id)) {
    throw new CfError('TARGET_UNKNOWN', 'purge works on zones only');
  }
  return id;
}

export default defineServerPlugin({
  config,

  targets: () => [{ origin: API, tls: { mode: 'system' } }],

  requests: {
    collect: [
      { method: 'GET', path: '/client/v4/user/tokens/verify' },
      { method: 'GET', path: `${ACCOUNT}/tokens/verify` },
      { method: 'GET', path: '/client/v4/zones' },
      { method: 'GET', path: '/client/v4/zones/*/ssl/certificate_packs' },
      { method: 'GET', path: `${ACCOUNT}/cfd_tunnel` },
      { method: 'GET', path: `${ACCOUNT}/cfd_tunnel/*/connections` },
      // GraphQL is read-only; POST is just how it takes the query.
      { method: 'POST', path: '/client/v4/graphql' },
    ],
  },
  recording,

  /**
   * Verify the token (user token first, then account token), then one read per right. Partial success is
   * fine; the test fails only when the token itself is not usable or it can read neither zones nor tunnels.
   */
  async test(ctx) {
    const capabilities: Capability[] = [];
    let tokenOk = false;
    try {
      let answer: unknown;
      try {
        answer = (await cfCall(ctx, 'GET', '/user/tokens/verify')).result;
      } catch (error) {
        if (!(error instanceof CfError) || error.code !== 'CF_AUTH_INVALID') throw error;
        answer = (await cfCall(ctx, 'GET', `/accounts/${ctx.config.accountId}/tokens/verify`)).result;
      }
      const parsed = verify.safeParse(answer);
      if (parsed.success && parsed.data.status === 'active') {
        tokenOk = true;
        capabilities.push({
          id: 'token',
          status: 'ok',
          ...(parsed.data.expires_on ? { message: `valid until ${parsed.data.expires_on}` } : {}),
        });
      } else {
        capabilities.push({ id: 'token', status: 'failed', code: 'CF_TOKEN_INACTIVE', message: 'disabled or expired' });
      }
    } catch (error) {
      if (!(error instanceof CfError) && !(error instanceof PluginHttpError)) throw error;
      capabilities.push({ id: 'token', status: 'failed', code: error.code, message: error.message });
    }
    if (tokenOk) {
      await step(capabilities, 'zones', 'CF_SCOPE_ZONE', () =>
        cfCall(ctx, 'GET', '/zones', { query: { per_page: '5' } }),
      );
      await step(capabilities, 'tunnels', 'CF_SCOPE_TUNNEL', () =>
        cfCall(ctx, 'GET', `/accounts/${ctx.config.accountId}/cfd_tunnel`, { query: { per_page: '1' } }),
      );
      await step(capabilities, 'analytics', 'CF_SCOPE_ANALYTICS', () =>
        cfGraphql(ctx, 'query { viewer { zones(limit: 1) { zoneTag } } }', {}),
      );
      if (ctx.secrets.actionToken) {
        const token = ctx.secrets.actionToken;
        // User token first, then account token, like the read token.
        const purge = verify.safeParse(
          await cfCall(ctx, 'GET', '/user/tokens/verify', { token })
            .catch(() => cfCall(ctx, 'GET', `/accounts/${ctx.config.accountId}/tokens/verify`, { token }))
            .then((r) => r.result)
            .catch(() => null),
        );
        capabilities.push(
          purge.success && purge.data.status === 'active'
            ? { id: 'purge-token', status: 'ok' }
            : { id: 'purge-token', status: 'failed', code: 'CF_ACTION_TOKEN', message: 'action token not usable' },
        );
      }
    }
    const readable = capabilities.some((c) => (c.id === 'zones' || c.id === 'tunnels') && c.status === 'ok');
    return { ok: tokenOk && readable && !capabilities.some((c) => c.status === 'failed'), capabilities };
  },

  collectors: [
    { id: 'tunnels', interval: { activeMs: 30_000, backgroundMs: 120_000 }, timeoutMs: 20_000, run: collectTunnels },
    { id: 'zones', interval: { activeMs: 300_000, backgroundMs: 900_000 }, timeoutMs: 30_000, run: collectZones },
  ],

  actions: [
    {
      id: 'zone.purge-everything',
      label: { de: 'Cache der Zone leeren', en: 'Purge the zone cache' },
      description: {
        de: 'Cloudflare holt danach alle Inhalte neu vom Server. Bestätigt wird nur die Annahme des Auftrags.',
        en: 'Cloudflare fetches all content from the origin again. Only the acceptance of the request is confirmed.',
      },
      risk: 'medium',
      role: 'operator',
      target: 'Service',
      requests: [{ method: 'POST', path: '/client/v4/zones/*/purge_cache' }],
      timeoutMs: 30_000,
      async run(ctx, target) {
        const id = zoneOf(target);
        // Only the separate action token may purge (owner decision 17.12.2026); the read token never does.
        const token = ctx.secrets.actionToken;
        if (!token) throw new CfError('CF_ACTION_TOKEN', 'no action token configured');
        try {
          const { result } = await cfCall(ctx, 'POST', `/zones/${id}/purge_cache`, {
            token,
            body: { purge_everything: true },
          });
          if (!z.object({ id: z.string() }).safeParse(result).success) {
            throw new CfError('CF_INVALID_RESPONSE', 'unexpected purge answer');
          }
        } catch (error) {
          if (error instanceof CfError && error.code === 'CF_FORBIDDEN') {
            throw new CfError('CF_SCOPE_PURGE', 'the action token lacks Cache Purge');
          }
          throw error;
        }
        return { message: 'purge accepted' };
      },
    },
  ],
});
