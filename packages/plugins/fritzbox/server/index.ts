import { type Capability, CredentialsRejectedError, defineServerPlugin, PluginHttpError, type TlsInfo } from '@rxf/sdk';
import { FritzError, openSession, REQUESTS } from './api.ts';
import { collectBox, collectInternet, readConnection } from './collect.ts';
import { config, originOfConfig } from './config.ts';

/** Rights of the box user this plugin never needs; `BoxAdmin` is the one it does. */
const UNUSED = ['Phone', 'Dial', 'NAS', 'HomeAuto', 'App'];

/** `<path>Phone</path><access>readwrite</access>`; the list arrives as text inside the answer. */
export function rightsOf(xml: string): Map<string, string> {
  return new Map(
    [...xml.matchAll(/<path>(\w+)<\/path>\s*<access>(\w+)<\/access>/g)].map((m) => [m[1] ?? '', m[2] ?? '']),
  );
}

function failed(id: string, error: unknown): Capability {
  if (error instanceof FritzError || error instanceof CredentialsRejectedError || error instanceof PluginHttpError) {
    const status = error.code === 'RIGHT_MISSING' ? 'missing' : 'failed';
    return { id, status, code: error.code, message: error.message };
  }
  throw error;
}

/** Internet connection and box, read only (plan step C6). Calls, smart home and actions are not part of it. */
export default defineServerPlugin({
  config,

  // `tofu`: the certificate is self-signed. `off` is plain HTTP in the own network, where the digest at least
  // keeps the password off the wire.
  targets: (cfg) => [{ origin: originOfConfig(cfg), tls: { mode: cfg.tlsMode === 'off' ? 'system' : 'tofu' } }],

  requests: { collect: REQUESTS },

  // The box is slow and answers one request after the other.
  maxConcurrent: 1,

  async test(ctx) {
    const read = openSession(ctx);
    const capabilities: Capability[] = [];
    const tls: TlsInfo[] = [];
    try {
      const info = await read('box');
      const name = [info.NewModelName, info.NewSoftwareVersion].filter(Boolean).join(' ');
      capabilities.push({ id: 'box', status: 'ok', message: name.replace(/\p{C}/gu, '').slice(0, 100) });
    } catch (error) {
      capabilities.push(failed('box', error));
      if (error instanceof PluginHttpError && /^TLS_(?:SELF_SIGNED|PIN_MISMATCH)$/.test(error.code)) {
        try {
          tls.push(await ctx.http.inspectTls(originOfConfig(ctx.config)));
        } catch (inspect) {
          if (!(inspect instanceof PluginHttpError)) throw inspect;
        }
      }
      return tls.length > 0 ? { ok: false, capabilities, tls } : { ok: false, capabilities };
    }
    try {
      const { NewConnectionStatus: state = '?' } = await readConnection(read);
      capabilities.push({ id: 'internet', status: 'ok', message: state.slice(0, 40) });
    } catch (error) {
      capabilities.push(failed('internet', error));
      return { ok: false, capabilities };
    }
    try {
      const rights = rightsOf((await read('rights'))['NewX_AVM-DE_CurrentUserRights'] ?? '');
      const unused = UNUSED.filter((right) => (rights.get(right) ?? 'none') !== 'none');
      if (unused.length > 0) {
        capabilities.push({ id: 'rights', status: 'excessive', code: 'RIGHTS_UNUSED', message: unused.join(', ') });
      }
    } catch (error) {
      // Only advice: a box that does not tell the rights can be watched all the same.
      if (!(error instanceof FritzError || error instanceof PluginHttpError)) {
        capabilities.push(failed('rights', error));
        return { ok: false, capabilities };
      }
    }
    return { ok: true, capabilities };
  },

  collectors: [
    {
      id: 'internet',
      interval: { activeMs: 60_000, backgroundMs: 120_000 },
      timeoutMs: 30_000,
      run: collectInternet,
    },
    { id: 'box', interval: { activeMs: 300_000, backgroundMs: 900_000 }, timeoutMs: 30_000, run: collectBox },
  ],
});
