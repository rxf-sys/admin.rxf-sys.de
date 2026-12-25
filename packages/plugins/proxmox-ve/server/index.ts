import { type Capability, defineServerPlugin, PluginHttpError, type TlsInfo } from '@rxf/sdk';
import { actions } from './actions.ts';
import { PveError, permissions, pveGet, version } from './api.ts';
import { collectResources } from './collect.ts';
import { config, originOfConfig } from './config.ts';
import { recording } from './recording.ts';
import { collectTasks } from './tasks.ts';

/** What the read-only token needs per area (PVEAuditor, docs/integrations/proxmox-ve.md). */
const AREAS = [
  { id: 'nodes', path: '/nodes', privilege: 'Sys.Audit', code: 'PERM_NODES' },
  { id: 'guests', path: '/vms', privilege: 'VM.Audit', code: 'PERM_VMS' },
  { id: 'storage', path: '/storage', privilege: 'Datastore.Audit', code: 'PERM_STORAGE' },
] as const;

/** Privileges a monitoring token should not have; their presence is reported, not refused. */
const WRITE_PRIVILEGES =
  /^(VM\.(Allocate|Config\..+|Snapshot|Snapshot\.Rollback|Console|Migrate|Clone|Backup)|Sys\.(Modify|PowerMgmt|Console)|Permissions\.Modify|User\.Modify|Datastore\.(Allocate|AllocateSpace))$/;

const granted = (map: Record<string, number | boolean> | undefined, privilege: string) =>
  map !== undefined && (map[privilege] === 1 || map[privilege] === true);

/** ACLs set on `/` with propagation apply below it; `/access/permissions` lists the paths it knows. */
function has(perms: Record<string, Record<string, number | boolean>>, path: string, privilege: string): boolean {
  return granted(perms[path], privilege) || granted(perms['/'], privilege);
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
      { method: 'GET', path: '/api2/json/cluster/resources' },
      { method: 'GET', path: '/api2/json/nodes/*/tasks' },
    ],
  },
  recording,

  /**
   * Version, then the token's own privileges per area. `ok` is false when the node cannot be reached
   * securely, the token is refused, or it can read neither nodes nor guests.
   */
  async test(ctx) {
    const capabilities: Capability[] = [];
    const tls: TlsInfo[] = [];
    try {
      const info = version.safeParse(await pveGet(ctx, '/version'));
      const v = info.success ? info.data.version : '';
      const major = Number.parseInt(v, 10);
      capabilities.push(
        Number.isFinite(major) && major >= 8
          ? { id: 'version', status: 'ok', message: `PVE ${v}` }
          : { id: 'version', status: 'unsupported', code: 'VERSION_UNSUPPORTED', message: `PVE ${v || '?'}` },
      );
      const perms = permissions.safeParse(await pveGet(ctx, '/access/permissions'));
      const map = perms.success ? perms.data : {};
      if (Object.keys(map).length === 0) {
        capabilities.push({ id: 'read', status: 'failed', code: 'PRIVSEP_NO_ACL', message: 'no permissions' });
      } else {
        for (const area of AREAS) {
          capabilities.push(
            has(map, area.path, area.privilege)
              ? { id: area.id, status: 'ok' }
              : { id: area.id, status: 'missing', code: area.code, message: `${area.privilege} on ${area.path}` },
          );
        }
        // Power actions are optional: VM.PowerMgmt on /vms (role RxfGuestPower) enables them, nothing more.
        capabilities.push(
          has(map, '/vms', 'VM.PowerMgmt')
            ? { id: 'power', status: 'ok' }
            : { id: 'power', status: 'missing', code: 'PERM_ACTIONS', message: 'VM.PowerMgmt on /vms' },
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
      if (error instanceof PveError) {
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
    const readable = (id: string) => capabilities.some((c) => c.id === id && c.status === 'ok');
    const ok = !capabilities.some((c) => c.status === 'failed') && readable('nodes') && readable('guests');
    return tls.length > 0 ? { ok, capabilities, tls } : { ok, capabilities };
  },

  actions,

  collectors: [
    {
      id: 'resources',
      // pvestatd refreshes every 10 s; polling faster gains nothing (docs/integrations/proxmox-ve.md).
      interval: { activeMs: 10_000, backgroundMs: 60_000 },
      timeoutMs: 15_000,
      run: collectResources,
    },
    { id: 'tasks', interval: { activeMs: 60_000, backgroundMs: 900_000 }, timeoutMs: 30_000, run: collectTasks },
  ],
});
