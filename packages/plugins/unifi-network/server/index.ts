import {
  type ActionContext,
  type ActionTarget,
  type Capability,
  defineServerPlugin,
  PluginHttpError,
  type TlsInfo,
} from '@rxf/sdk';
import { BASE, info, UnifiError, UUID, unifiCall, unifiList } from './api.ts';
import { queries } from './clients.ts';
import { collectDevices, resolveSite } from './collect.ts';
import { config, originOfConfig, type UnifiConfig } from './config.ts';
import { recording } from './recording.ts';

/** The device an action restarts, as the collector stored it; ids from UniFi, never from the browser. */
function deviceOf(target: ActionTarget | null, gateway: boolean): { siteId: string; deviceId: string } {
  const { siteId, deviceId, role, state } = target?.attrs ?? {};
  if (typeof siteId !== 'string' || typeof deviceId !== 'string' || !UUID.test(siteId) || !UUID.test(deviceId)) {
    throw new UnifiError('TARGET_UNKNOWN', 'the device is not known yet');
  }
  // The gateway carries the internet and the Cloudflare tunnel: only the high-risk action may restart it.
  // Fails closed: a device whose role is unknown gets neither restart.
  const allowed = gateway ? role === 'gateway' : role === 'ap' || role === 'switch';
  if (!allowed) throw new UnifiError('TARGET_INVALID', 'wrong action for this device');
  if (state !== 'ONLINE') throw new UnifiError('DEVICE_OFFLINE', 'the device is not online');
  return { siteId, deviceId };
}

async function restart(ctx: ActionContext<UnifiConfig>, target: ActionTarget | null, gateway: boolean) {
  const { siteId, deviceId } = deviceOf(target, gateway);
  await unifiCall(ctx, 'POST', `/sites/${siteId}/devices/${deviceId}/actions`, { body: { action: 'RESTART' } });
  ctx.refresh();
  return { message: 'restart accepted' };
}

const RESTART_RULE = [{ method: 'POST' as const, path: `${BASE}/sites/*/devices/*/actions` }];

export default defineServerPlugin({
  config,

  targets: (cfg) => [{ origin: originOfConfig(cfg), tls: { mode: cfg.tlsMode === 'system' ? 'system' : 'tofu' } }],

  requests: {
    collect: [
      { method: 'GET', path: `${BASE}/info` },
      { method: 'GET', path: `${BASE}/sites` },
      { method: 'GET', path: `${BASE}/sites/*/devices` },
      { method: 'GET', path: `${BASE}/sites/*/devices/*` },
      { method: 'GET', path: `${BASE}/sites/*/devices/*/statistics/latest` },
      { method: 'GET', path: `${BASE}/sites/*/clients` },
    ],
  },
  recording,

  /**
   * Version, site and a device read. The key always has the full rights of the admin who created it
   * (docs/integrations/unifi-network.md); the test says so, the plugin's allowlists do the limiting.
   */
  async test(ctx) {
    const capabilities: Capability[] = [];
    const tls: TlsInfo[] = [];
    try {
      const answer = await unifiCall(ctx, 'GET', '/info').catch((error: unknown) => {
        // No Integration API here: UniFi Network 9.0 or later on a UniFi OS console is needed.
        if (error instanceof UnifiError && error.code === 'NOT_FOUND') {
          throw new UnifiError('API_NOT_AVAILABLE', 'Integration API not found');
        }
        throw error;
      });
      const v = info.safeParse(answer);
      capabilities.push({
        id: 'version',
        status: 'ok',
        message: v.success ? `Network ${v.data.applicationVersion}` : '?',
      });
      const s = await resolveSite(ctx);
      const devices = await unifiList(ctx, `/sites/${s.id}/devices`);
      capabilities.push({ id: 'devices', status: 'ok', message: `${devices.total}` });
      capabilities.push({
        id: 'read-only',
        status: 'excessive',
        code: 'KEY_FULL_ADMIN',
        message: 'UniFi API keys always carry full admin rights',
      });
    } catch (error) {
      if (error instanceof UnifiError || error instanceof PluginHttpError) {
        capabilities.push({ id: 'connect', status: 'failed', code: error.code, message: error.message });
        if (error.code === 'TLS_SELF_SIGNED' || error.code === 'TLS_PIN_MISMATCH') {
          try {
            tls.push(await ctx.http.inspectTls(originOfConfig(ctx.config)));
          } catch (inspect) {
            if (!(inspect instanceof PluginHttpError)) throw inspect;
          }
        }
      } else {
        throw error;
      }
    }
    const ok = capabilities.some((c) => c.id === 'devices' && c.status === 'ok');
    return tls.length > 0 ? { ok, capabilities, tls } : { ok, capabilities };
  },

  collectors: [
    { id: 'devices', interval: { activeMs: 30_000, backgroundMs: 300_000 }, timeoutMs: 25_000, run: collectDevices },
  ],

  queries,

  // Owner decision 17.12.2026: restarts only, no PoE power cycle.
  actions: [
    {
      id: 'device.restart',
      label: { de: 'Neu starten', en: 'Restart' },
      description: {
        de: 'Startet den Access Point oder Switch neu. Verbundene Geräte sind kurz offline.',
        en: 'Restarts the access point or switch. Connected devices are briefly offline.',
      },
      risk: 'medium',
      role: 'operator',
      target: 'NetworkDevice',
      requests: RESTART_RULE,
      timeoutMs: 30_000,
      run: (ctx, target) => restart(ctx, target, false),
    },
    {
      id: 'gateway.restart',
      label: { de: 'Gateway neu starten', en: 'Restart gateway' },
      description: {
        de: 'Internet und Cloudflare-Tunnel sind einige Minuten weg, also auch dieses Dashboard von außen.',
        en: 'Internet and the Cloudflare tunnel are gone for a few minutes, and with them this dashboard from outside.',
      },
      risk: 'high',
      role: 'admin',
      cutsAccess: true,
      target: 'NetworkDevice',
      requests: RESTART_RULE,
      timeoutMs: 30_000,
      run: (ctx, target) => restart(ctx, target, true),
    },
  ],
});
