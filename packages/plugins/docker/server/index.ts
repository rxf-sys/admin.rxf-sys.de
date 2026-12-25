import {
  type ActionContext,
  type ActionTarget,
  type Capability,
  defineServerPlugin,
  ExcessiveAccessError,
  PluginHttpError,
  type RequestRule,
} from '@rxf/sdk';
import {
  atLeast,
  CONTAINER_ID,
  DockerError,
  deniedByProxy,
  dockerJson,
  dockerRequest,
  negotiate,
  PROBE,
  refuseRawSocket,
} from './api.ts';
import { collectContainers, isProtected } from './collect.ts';
import { config, type DockerConfig, originOfConfig } from './config.ts';
import { queries } from './details.ts';
import { recording } from './recording.ts';

/** Fails closed: unknown ids, and the wrong action for a (un)protected container, are refused. */
function containerOf(ctx: ActionContext<DockerConfig>, target: ActionTarget | null, guarded: boolean): string {
  const { containerId, compose, type } = target?.attrs ?? {};
  if (type !== 'container' || typeof containerId !== 'string' || !CONTAINER_ID.test(containerId)) {
    throw new DockerError('TARGET_UNKNOWN', 'the container is not known yet');
  }
  // Protection comes from the current config, not from the stored snapshot.
  const isGuarded = isProtected(ctx.config, target?.name ?? '', typeof compose === 'string' ? compose : null);
  if (isGuarded !== guarded) throw new DockerError('TARGET_INVALID', 'wrong action for this container');
  return containerId;
}

async function restart(ctx: ActionContext<DockerConfig>, target: ActionTarget | null, guarded: boolean) {
  const id = containerOf(ctx, target, guarded);
  const { version } = await negotiate(ctx);
  const answer = await dockerRequest(ctx, 'POST', `/containers/${id}/restart`, { version, query: { t: '10' } });
  if (deniedByProxy(answer)) throw new DockerError('PROXY_DENIED_RESTART', 'the socket proxy blocks restarts');
  if (answer.status === 404) throw new DockerError('CONTAINER_NOT_FOUND', 'the container no longer exists');
  if (answer.status !== 204) throw new DockerError('DOCKER_ERROR', `HTTP ${answer.status}`);
  ctx.refresh();
  return { message: 'restarted' };
}

const RESTART_RULES: RequestRule[] = [
  { method: 'GET', path: '/_ping' },
  { method: 'POST', path: '/*/containers/*/restart' },
];

/** Runs one step of the test and records what the proxy allows. */
async function step(capabilities: Capability[], id: string, run: () => Promise<string | undefined>) {
  try {
    const message = await run();
    capabilities.push({ id, status: 'ok', ...(message ? { message } : {}) });
    return true;
  } catch (error) {
    if (error instanceof DockerError && error.code.startsWith('PROXY_DENIED')) {
      capabilities.push({ id, status: 'missing', code: error.code, message: error.message });
    } else if (error instanceof DockerError || error instanceof PluginHttpError) {
      capabilities.push({ id, status: 'failed', code: error.code, message: error.message });
    } else {
      throw error;
    }
    return false;
  }
}

export default defineServerPlugin({
  config,

  targets: (cfg) => [{ origin: originOfConfig(cfg), tls: { mode: 'system' } }],

  requests: {
    collect: [
      { method: 'GET', path: '/_ping' },
      { method: 'GET', path: '/*/version' },
      { method: 'GET', path: '/*/info' },
      { method: 'GET', path: '/*/containers/json' },
      { method: 'GET', path: '/*/containers/*/stats' },
      // Probes of the connection test, on a fixed name that cannot be a real container.
      { method: 'GET', path: '/*/images/json' },
      { method: 'GET', path: `/*/containers/${PROBE}/logs` },
      { method: 'POST', path: `/*/containers/${PROBE}/restart` },
      { method: 'POST', path: `/*/containers/${PROBE}/rename` },
    ],
  },
  recording,

  /**
   * Ping, version, info and the container list, then probes: may the proxy restart and hand out logs (only
   * needed for the action and the container page), and does it allow more than it should (a raw socket or `POST=1`)? The latter fails the test.
   */
  async test(ctx) {
    const capabilities: Capability[] = [];
    let v = '';
    const reachable = await step(capabilities, 'version', async () => {
      const n = await negotiate(ctx);
      v = n.version;
      return atLeast(n.serverMax, '1.44')
        ? `API ${n.serverMax}`
        : `API ${n.serverMax} (Docker 25 or newer recommended)`;
    });
    if (reachable) {
      await step(capabilities, 'info', async () => {
        await dockerJson(ctx, '/info', v, 'PROXY_DENIED_INFO');
        return undefined;
      });
      await step(capabilities, 'containers', async () => {
        await dockerJson(ctx, '/containers/json', v, 'PROXY_DENIED_CONTAINERS', { limit: '1' });
        return undefined;
      });
      const restartProbe = await dockerRequest(ctx, 'POST', `/containers/${PROBE}/restart`, { version: v });
      capabilities.push(
        deniedByProxy(restartProbe)
          ? {
              id: 'restart',
              status: 'missing',
              code: 'PROXY_DENIED_RESTART',
              message: 'ALLOW_RESTARTS=1 is needed for restarts',
            }
          : { id: 'restart', status: 'ok' },
      );
      const logsProbe = await dockerRequest(ctx, 'GET', `/containers/${PROBE}/logs`, {
        version: v,
        query: { stdout: 'true', tail: '1' },
      });
      capabilities.push(
        deniedByProxy(logsProbe)
          ? {
              id: 'logs',
              status: 'missing',
              code: 'PROXY_DENIED_LOGS',
              message: 'ALLOW_LOGS=1 is needed for the log on the container page',
            }
          : { id: 'logs', status: 'ok' },
      );
      const images = await refuseRawSocket(ctx, v).then(
        () => false,
        (error: unknown) => {
          if (error instanceof ExcessiveAccessError) return true;
          throw error;
        },
      );
      const rename = await dockerRequest(ctx, 'POST', `/containers/${PROBE}/rename`, {
        version: v,
        query: { name: `${PROBE}-x` },
      });
      if (images || !deniedByProxy(rename)) {
        capabilities.push({
          id: 'least-privilege',
          status: 'failed',
          code: 'PROXY_TOO_PERMISSIVE',
          message: 'the endpoint allows more than needed (raw socket or POST=1)',
        });
      }
    }
    const ok =
      ['version', 'info', 'containers'].every((id) => capabilities.some((c) => c.id === id && c.status === 'ok')) &&
      !capabilities.some((c) => c.status === 'failed');
    return { ok, capabilities };
  },

  collectors: [
    {
      id: 'containers',
      interval: { activeMs: 30_000, backgroundMs: 120_000 },
      timeoutMs: 25_000,
      run: collectContainers,
    },
  ],

  queries,

  // Owner decision 17.12.2026: every container may be restarted, protected ones by admins only.
  actions: [
    {
      id: 'container.restart',
      label: { de: 'Neu starten', en: 'Restart' },
      description: {
        de: 'Startet den Container neu (10 s Zeit zum Beenden). Der Dienst ist kurz weg.',
        en: 'Restarts the container (10 s to stop). The service is briefly gone.',
      },
      risk: 'medium',
      role: 'operator',
      target: 'Guest',
      requests: RESTART_RULES,
      timeoutMs: 60_000,
      run: (ctx, target) => restart(ctx, target, false),
    },
    {
      id: 'container.restart-protected',
      label: { de: 'Geschützten Container neu starten', en: 'Restart protected container' },
      description: {
        de: 'Geschützt, weil der Neustart den Zugang zum Dashboard oder zu Passwörtern unterbrechen kann.',
        en: 'Protected because the restart can cut access to the dashboard or to passwords.',
      },
      risk: 'high',
      role: 'admin',
      cutsAccess: true,
      target: 'Guest',
      requests: RESTART_RULES,
      timeoutMs: 60_000,
      run: (ctx, target) => restart(ctx, target, true),
    },
  ],
});
