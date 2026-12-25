import { type Capability, defineServerPlugin, PluginHttpError, type TlsInfo } from '@rxf/sdk';
import { PbsError, pbsGet, permissions, version } from './api.ts';
import { collectDatastores, collectGroups, collectHost } from './collect.ts';
import { config, originOfConfig } from './config.ts';
import { collectJobs, collectTasks, seesAllTasks } from './jobs.ts';
import { recording } from './recording.ts';

/**
 * Privileges a monitoring token should not have. `Datastore.Read` lets it read and restore every backup,
 * which is why there is no verify action (owner decision 17.12.2026).
 */
const WRITE_PRIVILEGES =
  /^(Datastore\.(Read|Modify|Prune|Backup|Allocate|Verify)|Sys\.(Modify|PowerManagement|Console)|Permissions\.Modify|Remote\.Modify)$/;

type Perms = Record<string, Record<string, number | boolean>>;
const granted = (map: Record<string, number | boolean> | undefined, privilege: string) =>
  map !== undefined && (map[privilege] === 1 || map[privilege] === true);

/** True if any of the paths (or `/`) grants the privilege. */
function hasAny(perms: Perms, prefix: string, privilege: string): boolean {
  return Object.entries(perms).some(
    ([path, privs]) => (path === '/' || path === prefix || path.startsWith(`${prefix}/`)) && granted(privs, privilege),
  );
}

export default defineServerPlugin({
  config,

  targets(cfg) {
    const origin = originOfConfig(cfg);
    if (cfg.tlsMode === 'tofu') return [{ origin, tls: { mode: 'tofu' } }];
    // `ca` without a PEM verifies against the system store, which is stricter, never looser.
    if (cfg.tlsMode === 'ca' && cfg.caPem) return [{ origin, tls: { mode: 'ca', caPem: cfg.caPem } }];
    return [{ origin, tls: { mode: 'system' } }];
  },

  requests: {
    collect: [
      { method: 'GET', path: '/api2/json/version' },
      { method: 'GET', path: '/api2/json/access/permissions' },
      { method: 'GET', path: '/api2/json/status/datastore-usage' },
      { method: 'GET', path: '/api2/json/admin/datastore/*/groups' },
      { method: 'GET', path: '/api2/json/nodes/localhost/status' },
      { method: 'GET', path: '/api2/json/admin/verify' },
      { method: 'GET', path: '/api2/json/admin/prune' },
      { method: 'GET', path: '/api2/json/admin/gc' },
      { method: 'GET', path: '/api2/json/nodes/localhost/tasks' },
    ],
  },
  recording,

  /** Version, then the token's rights: datastores are required, the host status and the tasks are optional. */
  async test(ctx) {
    const capabilities: Capability[] = [];
    const tls: TlsInfo[] = [];
    try {
      const info = version.safeParse(await pbsGet(ctx, '/version'));
      const v = info.success ? info.data.version : '';
      const major = Number.parseInt(v, 10);
      capabilities.push(
        Number.isFinite(major) && major >= 3
          ? { id: 'version', status: 'ok', message: `PBS ${v}` }
          : { id: 'version', status: 'unsupported', code: 'VERSION_UNSUPPORTED', message: `PBS ${v || '?'}` },
      );
      const perms = permissions.safeParse(await pbsGet(ctx, '/access/permissions'));
      const map: Perms = perms.success ? perms.data : {};
      if (Object.keys(map).length === 0) {
        capabilities.push({ id: 'read', status: 'failed', code: 'NO_ACL', message: 'no permissions' });
      } else {
        capabilities.push(
          hasAny(map, '/datastore', 'Datastore.Audit')
            ? { id: 'datastores', status: 'ok' }
            : { id: 'datastores', status: 'missing', code: 'PERM_DATASTORE', message: 'Datastore.Audit' },
        );
        capabilities.push(
          hasAny(map, '/system/status', 'Sys.Audit')
            ? { id: 'host', status: 'ok' }
            : { id: 'host', status: 'missing', code: 'PERM_HOST', message: 'Audit on /system/status' },
        );
        capabilities.push(
          (await seesAllTasks(ctx))
            ? { id: 'tasks', status: 'ok' }
            : { id: 'tasks', status: 'missing', code: 'PERM_TASKS', message: 'Audit on /system/tasks' },
        );
        const extra = Object.values(map).flatMap((privs) => Object.keys(privs).filter((p) => WRITE_PRIVILEGES.test(p)));
        if (extra.length > 0) {
          capabilities.push({
            id: 'read-only',
            status: 'excessive',
            code: 'TOKEN_TOO_POWERFUL',
            message: [...new Set(extra)].sort().join(', '),
          });
        }
      }
    } catch (error) {
      if (error instanceof PbsError) {
        capabilities.push({ id: 'connect', status: 'failed', code: error.code, message: error.message });
      } else if (error instanceof PluginHttpError) {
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
    const ok =
      !capabilities.some((c) => c.status === 'failed') &&
      capabilities.some((c) => c.id === 'datastores' && c.status === 'ok');
    return tls.length > 0 ? { ok, capabilities, tls } : { ok, capabilities };
  },

  collectors: [
    {
      id: 'datastores',
      interval: { activeMs: 60_000, backgroundMs: 600_000 },
      timeoutMs: 15_000,
      run: collectDatastores,
    },
    { id: 'groups', interval: { activeMs: 120_000, backgroundMs: 900_000 }, timeoutMs: 30_000, run: collectGroups },
    { id: 'host', interval: { activeMs: 30_000, backgroundMs: 300_000 }, timeoutMs: 10_000, run: collectHost },
    {
      id: 'jobs',
      interval: { activeMs: 300_000, backgroundMs: 1_800_000 },
      timeoutMs: 30_000,
      // The lists are complete, so a job that is gone was removed.
      onMissing: 'delete',
      run: collectJobs,
    },
    { id: 'tasks', interval: { activeMs: 120_000, backgroundMs: 900_000 }, timeoutMs: 15_000, run: collectTasks },
  ],
});
