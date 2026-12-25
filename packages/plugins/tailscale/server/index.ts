import { type Capability, defineServerPlugin, ExcessiveAccessError, PluginHttpError } from '@rxf/sdk';
import { accessToken, DEVICES_PATH, type Device, listDevices, TailscaleError, TOKEN_PATH } from './api.ts';
import { collectDevices, unmatched } from './collect.ts';
import { API, config } from './config.ts';
import { recording } from './recording.ts';

function failed(id: string, error: unknown): Capability {
  if (error instanceof ExcessiveAccessError)
    return { id, status: 'excessive', code: error.code, message: error.message };
  if (!(error instanceof TailscaleError) && !(error instanceof PluginHttpError)) throw error;
  const status = error.code === 'TS_SCOPE' ? 'missing' : 'failed';
  return { id, status, code: error.code, message: error.message };
}

/** Read only (owner decision 24.12.2026): there are no actions, and tokens are asked for with a reading scope. */
export default defineServerPlugin({
  config,

  targets: () => [{ origin: API, tls: { mode: 'system' } }],

  requests: {
    collect: [
      { method: 'POST', path: TOKEN_PATH },
      { method: 'GET', path: DEVICES_PATH },
    ],
  },
  recording,

  async test(ctx) {
    try {
      await accessToken(ctx);
    } catch (error) {
      return { ok: false, capabilities: [failed('client', error)] };
    }
    const capabilities: Capability[] = [{ id: 'client', status: 'ok' }];
    let devices: Device[];
    try {
      devices = await listDevices(ctx);
    } catch (error) {
      return { ok: false, capabilities: [...capabilities, failed('devices', error)] };
    }
    capabilities.push({ id: 'devices', status: 'ok', message: String(devices.length) });
    const unknown = unmatched(devices, ctx.config.watched ?? []);
    if (unknown.length > 0) {
      capabilities.push({
        id: 'watched',
        status: 'missing',
        code: 'TS_WATCHED_UNKNOWN',
        message: unknown.join(', ').slice(0, 200),
      });
    }
    return { ok: true, capabilities };
  },

  collectors: [
    {
      id: 'devices',
      interval: { activeMs: 60_000, backgroundMs: 300_000 },
      timeoutMs: 20_000,
      // The list is complete: a missing device was removed from the tailnet and must not stay "online".
      onMissing: 'delete',
      run: collectDevices,
    },
  ],
});
