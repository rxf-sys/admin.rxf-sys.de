import {
  type Capability,
  CredentialsRejectedError,
  defineServerPlugin,
  originOf,
  PluginHttpError,
  type TlsInfo,
} from '@rxf/sdk';
import { HaError, haConfig, haStates, nameOf, read } from './api.ts';
import { config, ENTITY_ID } from './config.ts';
import { open } from './live.ts';

/** Domains whose state says nothing: they only trigger something, or hold a time of the last use. */
const STATELESS = new Set([
  'button',
  'conversation',
  'event',
  'image',
  'input_button',
  'notify',
  'scene',
  'stt',
  'tts',
  'zone',
]);
/** Limit of the core for a list of choices. */
const MAX_OPTIONS = 500;

function failed(id: string, error: unknown): Capability {
  if (error instanceof HaError || error instanceof CredentialsRejectedError || error instanceof PluginHttpError) {
    return { id, status: 'failed', code: error.code, message: error.message };
  }
  throw error;
}

/** Chosen entities of Home Assistant, live and read only (plan step C4). Switching is not part of it. */
export default defineServerPlugin({
  config,

  // With https a certificate of a known authority is fine; a self-signed one is pinned once an admin trusts it.
  targets: ({ url }) => [
    { origin: originOf(url), tls: { mode: originOf(url).startsWith('https:') ? 'tofu' : 'system' } },
  ],

  requests: {
    collect: [
      { method: 'GET', path: '/api/config' },
      { method: 'GET', path: '/api/states' },
    ],
    // Reading only. The token itself may switch almost everything (`call_service`): this list is what prevents it.
    stream: [
      { path: '/api/websocket', messages: ['auth', 'auth/current_user', 'get_config', 'subscribe_entities', 'ping'] },
    ],
  },

  async test(ctx) {
    const capabilities: Capability[] = [];
    try {
      const { version } = await read(ctx, '/api/config', haConfig);
      capabilities.push({ id: 'api', status: 'ok', message: nameOf(version, '?').slice(0, 40) });
    } catch (error) {
      capabilities.push(failed('api', error));
      const tls: TlsInfo[] = [];
      if (error instanceof PluginHttpError && /^TLS_(?:SELF_SIGNED|PIN_MISMATCH)$/.test(error.code)) {
        try {
          tls.push(await ctx.http.inspectTls(originOf(ctx.config.url)));
        } catch (inspect) {
          if (!(inspect instanceof PluginHttpError)) throw inspect;
        }
      }
      return { ok: false, capabilities, ...(tls.length > 0 ? { tls } : {}) };
    }
    const chosen = ctx.config.entities;
    if (chosen.length === 0) {
      const message = 'Noch nichts gewählt: zurück zum Formular / nothing chosen yet: back to the form';
      return {
        ok: false,
        capabilities: [...capabilities, { id: 'entities', status: 'missing', code: 'NO_ENTITIES', message }],
      };
    }
    try {
      const known = new Set((await read(ctx, '/api/states', haStates)).map((state) => state.entity_id));
      const lost = chosen.filter((id) => !known.has(id));
      capabilities.push(
        lost.length === 0
          ? { id: 'entities', status: 'ok', message: String(chosen.length) }
          : { id: 'entities', status: 'missing', code: 'ENTITY_NOT_FOUND', message: lost.join(', ').slice(0, 200) },
      );
      return { ok: lost.length < chosen.length, capabilities };
    } catch (error) {
      capabilities.push(failed('entities', error));
      // Too long to list does not mean too long to follow.
      return { ok: error instanceof HaError && error.code === 'LIST_TOO_LONG', capabilities };
    }
  },

  stream: {
    id: 'live',
    url: ({ url }) => `${originOf(url)}/api/websocket`,
    // The snapshot names every chosen entity, so a missing one was taken off the list.
    onMissing: 'delete',
    open,
  },

  options: {
    async entities(ctx) {
      const states = await read(ctx, '/api/states', haStates);
      return states
        .filter(({ entity_id: id }) => ENTITY_ID.test(id) && id.length <= 200 && !STATELESS.has(id.split('.')[0] ?? ''))
        .map(({ entity_id: id, attributes }) => ({ value: id, label: nameOf(attributes.friendly_name, id) }))
        .sort((a, b) => a.label.localeCompare(b.label, 'de', { numeric: true }))
        .slice(0, MAX_OPTIONS);
    },
  },
});
