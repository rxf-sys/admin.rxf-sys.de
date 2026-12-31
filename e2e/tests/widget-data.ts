import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  ActionSummary,
  AlertResponse,
  EntityKind,
  EntityLink,
  EntityResponse,
  EntityStatus,
  InstanceResponse,
} from '@rxf/contracts';

/**
 * What the core API answers for one instance per plugin: attributes as the collectors write them, invented
 * names, every state a widget words differently, and names long enough to break a layout.
 */
export interface Board {
  instance: InstanceResponse;
  entities: EntityResponse[];
  actions: ActionSummary[];
  /** Every widget of the plugin by its title, with texts that only appear once its data arrived. */
  widgets: Record<string, string[]>;
  /** Every page with a title, by that title. */
  pages: Record<string, string[]>;
  /** A page behind a link in a widget: the link, what its queries answer, buttons to press and texts to expect. */
  detail?: { link: string; queries: Record<string, unknown>; press: string[]; texts: string[] };
  /** What the queries of pages with a title answer. */
  queries?: Record<string, unknown>;
}

interface Manifest {
  id: string;
  category: string;
  icon: string;
  name: { de: string };
}

const PLUGINS = join(import.meta.dirname, '../../packages/plugins');
export const manifests: Manifest[] = readdirSync(PLUGINS).map((id) =>
  JSON.parse(readFileSync(join(PLUGINS, id, 'manifest.json'), 'utf8')),
);

const GB = 1024 ** 3;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOW = Date.UTC(2026, 11, 24, 12);
const LONG = 'paperless-ngx-documents-and-scans-production';
let lastId = 0;

type Row = [kind: EntityKind, name: string, status: EntityStatus, attrs: Record<string, unknown>, reason?: string];

function board(
  pluginId: string,
  name: string,
  rows: Row[],
  actions: ActionSummary[],
  widgets: Board['widgets'],
  pages: Board['pages'] = {},
): Board {
  lastId += 1;
  const { category, icon } = manifests.find(({ id }) => id === pluginId) as Manifest;
  const instanceId = `00000000-0000-4000-8000-${String(lastId).padStart(12, '0')}`;
  const instance: InstanceResponse = {
    id: instanceId,
    pluginId,
    category,
    icon,
    name,
    status: 'active',
    health: 'ok',
    // Read with each answer, so the age is the same in every test.
    get collectedAt() {
      return Date.now() - 8_000;
    },
    overdue: [],
    config: {},
    recordable: false,
    secrets: {},
    createdAt: NOW,
    updatedAt: NOW,
  };
  const entities = rows.map(([kind, entityName, status, attrs, reason], index): EntityResponse => {
    const { externalId = `${kind}/${index}`, ...rest } = attrs;
    return {
      id: lastId * 100 + index,
      instanceId,
      pluginId,
      kind,
      externalId: String(externalId),
      name: entityName,
      status,
      statusReason: reason ?? null,
      lastSeen: NOW,
      attrs: rest,
      updatedAt: NOW,
    };
  });
  return { instance, entities, actions, widgets, pages };
}

const action = (
  id: string,
  label: string,
  risk: ActionSummary['risk'],
  target: EntityKind,
  cutsAccess = false,
): ActionSummary => ({
  id,
  label: { de: label, en: `Run ${id}` },
  description: null,
  risk,
  role: risk === 'high' ? 'admin' : 'operator',
  cutsAccess,
  target,
  enabled: true,
});

const proxmoxVe = board(
  'proxmox-ve',
  'Proxmox VE',
  [
    [
      'Host',
      'pve1',
      'ok',
      { cpuPct: 12.4, memUsed: 40 * GB, memTotal: 64 * GB, diskUsed: 30 * GB, diskTotal: 94 * GB },
    ],
    [
      'Host',
      'pve2',
      'warn',
      { cpuPct: 96.1, memUsed: 60 * GB, memTotal: 64 * GB, diskUsed: 70 * GB, diskTotal: 94 * GB },
      'NODE_CPU_HIGH',
    ],
    [
      'Host',
      'pve3',
      'crit',
      { cpuPct: null, memUsed: null, memTotal: null, diskUsed: null, diskTotal: null },
      'NODE_OFFLINE',
    ],
    ['StoragePool', 'local-zfs (pve1)', 'ok', { used: 400 * GB, total: 1800 * GB }],
    ['StoragePool', 'backup-nfs', 'crit', { used: 3900 * GB, total: 4000 * GB }, 'STORAGE_FULL'],
    ['StoragePool', 'usb (pve2)', 'crit', { used: null, total: null }, 'STORAGE_UNAVAILABLE'],
    [
      'Guest',
      LONG,
      'ok',
      {
        type: 'lxc',
        vmid: 101,
        state: 'running',
        cpuPct: 3.2,
        memUsed: 2 * GB,
        memTotal: 4 * GB,
        uptimeS: 41 * 86_400,
      },
    ],
    [
      'Guest',
      'gitea',
      'ok',
      { type: 'lxc', vmid: 102, state: 'running', cpuPct: 91, memUsed: 3.9 * GB, memTotal: 4 * GB, uptimeS: 61_200 },
    ],
    [
      'Guest',
      'windows-test',
      'ok',
      { type: 'qemu', vmid: 200, state: 'stopped', cpuPct: null, memUsed: null, memTotal: 8 * GB },
    ],
    [
      'Guest',
      'lab',
      'warn',
      { type: 'qemu', vmid: 201, state: 'paused', cpuPct: null, memUsed: null, memTotal: 8 * GB },
      'GUEST_PAUSED',
    ],
    [
      'Guest',
      'media',
      'unknown',
      { type: 'lxc', vmid: 301, state: 'unknown', cpuPct: null, memUsed: null, memTotal: 8 * GB },
      'NODE_OFFLINE',
    ],
    [
      'Service',
      'Tasks',
      'ok',
      {
        externalId: 'tasks',
        days: 7,
        nodes: 3,
        skipped: ['pve3'],
        more: true,
        failed: [
          { node: 'pve1', type: 'vzdump', id: '101', endedAt: NOW - 9 * HOUR, result: 'failed', message: 'job errors' },
          {
            node: 'pve2',
            type: 'vzstart',
            id: '102',
            endedAt: NOW - 30 * HOUR,
            result: 'failed',
            message: `mount: /mnt/${LONG}/${LONG}: special device does not exist`,
          },
          { node: 'pve1', type: 'vzdump', id: null, endedAt: NOW - 33 * HOUR, result: 'warning', message: null },
          { node: 'pve1', type: 'aptupdate', id: null, endedAt: NOW - 50 * HOUR, result: 'unknown', message: null },
        ],
      },
    ],
  ],
  [
    action('guest.start', 'Starten', 'low', 'Guest'),
    action('guest.shutdown', 'Herunterfahren', 'medium', 'Guest'),
    action('guest.reboot', 'Neu starten', 'medium', 'Guest'),
    action('guest.stop', 'Hart stoppen', 'high', 'Guest'),
  ],
  {
    'Knoten und Speicher': ['2 von 3 Knoten online', 'Hohe Last', 'Offline', 'Nicht verfügbar'],
    'VMs und Container': [
      '2 von 5 Gästen laufen',
      'Gestoppt',
      'Pausiert',
      'Herunterfahren',
      'CT 102 · Backup überfällig · auch in Docker, Tailscale',
    ],
  },
  {
    Gäste: ['5 von 5 Gästen', 'Laufen nicht 3', 'gitea', '91 %', 'Gestoppt'],
    Aufgaben: ['Nicht erreichbar: pve3', `Sicherung · ${LONG} (101)`, 'job errors', 'Mit Warnungen', 'Ohne Ergebnis'],
  },
);

const backupServer = board(
  'proxmox-backup-server',
  'Proxmox Backup Server',
  [
    ['Backup', 'ct/101', 'ok', { store: 'main', ageHours: 9.6, comment: LONG }],
    ['Backup', 'vm/200', 'warn', { store: 'main', ageHours: 31, comment: null }, 'BACKUP_OVERDUE'],
    ['Backup', 'ct/102', 'crit', { store: 'main', ageHours: 200, comment: 'gitea' }, 'BACKUP_OVERDUE'],
    ['Backup', 'host/notebook', 'warn', { store: 'offsite', ageHours: null, comment: null }, 'BACKUP_NEVER'],
    [
      'Host',
      'backup.example.net',
      'warn',
      { cpuPct: 93, memUsed: 3 * GB, memTotal: 8 * GB, diskUsed: 10 * GB, diskTotal: 60 * GB },
      'HOST_LOAD_HIGH',
    ],
    ['StoragePool', 'main', 'ok', { used: 900 * GB, total: 4000 * GB, fullAt: '2027-11-02T00:00:00.000Z' }],
    [
      'StoragePool',
      'offsite',
      'warn',
      { used: 700 * GB, total: 1000 * GB, fullAt: '2027-01-12T00:00:00.000Z' },
      'DATASTORE_FULL_SOON',
    ],
    ['StoragePool', 'archive', 'crit', { used: 950 * GB, total: 1000 * GB, fullAt: null }, 'DATASTORE_FULL'],
    ['StoragePool', 'usb', 'crit', { used: null, total: null, fullAt: null }, 'DATASTORE_ERROR'],
    [
      'Backup',
      'Verify main (weekly)',
      'ok',
      {
        job: 'verify',
        store: 'main',
        comment: 'weekly',
        state: 'ok',
        schedule: 'sat 03:00',
        lastRun: NOW - 120 * HOUR,
        nextRun: NOW + 48 * HOUR,
      },
    ],
    [
      'Backup',
      'Verify offsite',
      'crit',
      {
        job: 'verify',
        store: 'offsite',
        state: 'failed',
        message: 'verification failed - please check the log for details',
        lastRun: NOW - 3 * HOUR,
      },
      'JOB_FAILED',
    ],
    [
      'Backup',
      'Prune main',
      'unknown',
      { job: 'prune', store: 'main', state: 'running', schedule: 'daily', nextRun: NOW + 12 * HOUR },
      'JOB_RUNNING',
    ],
    ['Backup', 'Prune usb', 'ok', { job: 'prune', store: 'usb', state: 'disabled', schedule: 'daily' }],
    [
      'Backup',
      'GC main',
      'ok',
      {
        job: 'gc',
        store: 'main',
        state: 'ok',
        schedule: 'daily',
        lastRun: NOW - 12 * HOUR,
        nextRun: NOW + 12 * HOUR,
        removedBytes: 12 * GB,
        pendingBytes: 3 * GB,
        dedupFactor: 8.4,
      },
    ],
    ['Backup', 'GC usb', 'ok', { job: 'gc', store: 'usb', state: 'never', removedBytes: 0, pendingBytes: 0 }],
    [
      'Service',
      'Tasks',
      'ok',
      {
        externalId: 'tasks',
        days: 7,
        complete: false,
        more: false,
        failed: [
          {
            type: 'backup',
            id: 'main:ct/102',
            endedAt: NOW - 200 * HOUR,
            result: 'failed',
            message: 'connection error: Connection reset by peer (os error 104)',
          },
        ],
      },
    ],
  ],
  [],
  {
    Sicherungen: ['3 von 4 Sicherungen überfällig', 'vor 8 Tagen', 'nie gesichert'],
    'Backup-Server und Datastores': ['Hohe Last', 'voll etwa am 12.01.2027', 'Fehler'],
  },
  {
    'Jobs und Aufgaben': [
      'main · weekly',
      'verification failed',
      'Läuft',
      'Abgeschaltet',
      'Deduplizierung 8,4-fach',
      'Das Token sieht nicht alle Aufgaben',
      'Sicherung · main:ct/102',
    ],
  },
);
// One of its queries has not succeeded for a while.
Object.assign(backupServer.instance, {
  health: 'failing',
  overdue: [
    {
      id: 'jobs',
      get collectedAt() {
        return Date.now() - 47 * MINUTE;
      },
    },
  ],
});

const unifi: Board = {
  ...board(
    'unifi-network',
    'UniFi Network',
    [
      ['Service', 'Default', 'ok', { kind: 'site', clients: 42, wired: 12, wireless: 30 }],
      [
        'NetworkDevice',
        'Gateway',
        'ok',
        { deviceId: 'gw', role: 'gateway', model: 'UCG Ultra', state: 'ONLINE', cpuPct: 21, memPct: 74, clients: 0 },
      ],
      [
        'NetworkDevice',
        'Switch Keller',
        'ok',
        {
          role: 'switch',
          model: 'USW Pro 24 PoE',
          state: 'ONLINE',
          cpuPct: 8,
          memPct: 33,
          clients: 12,
          firmwareUpdatable: true,
          deviceId: 'sw',
          ip: '192.168.2.4',
          firmware: '7.1.26',
          uptimeS: 86_400 * 41,
          uplinkId: 'gw',
          ports: Array.from({ length: 26 }, (_, i) => ({
            idx: i + 1,
            state: i % 3 === 0 ? 'up' : 'down',
            connector: i < 24 ? 'RJ45' : 'SFPPLUS',
            speedMbps: i % 3 === 0 ? (i === 24 ? 10_000 : 2_500) : null,
            maxSpeedMbps: i < 24 ? 2_500 : 10_000,
            poe: i >= 16 ? null : i % 3 === 0 ? 'on' : i % 3 === 1 ? 'off' : 'disabled',
          })),
          radios: [{ ghz: 2.4, standard: '802.11ax', channel: 6, widthMhz: 20 }],
        },
      ],
      [
        'NetworkDevice',
        'Access Point im Obergeschoss neben dem Arbeitszimmer',
        'ok',
        { deviceId: 'ap', role: 'ap', model: 'U7 Pro', state: 'ONLINE', cpuPct: 5, memPct: 52, clients: 30 },
      ],
      [
        'NetworkDevice',
        'AP Garage',
        'crit',
        { role: 'ap', model: 'U6 Lite', state: 'OFFLINE', cpuPct: null, memPct: null, clients: 0 },
        'DEVICE_OFFLINE',
      ],
      [
        'NetworkDevice',
        'AP Garten',
        'warn',
        { role: 'ap', model: 'U6 Mesh', state: 'UPDATING', cpuPct: null, memPct: null, clients: 0 },
        'DEVICE_BUSY',
      ],
    ],
    [
      action('device.restart', 'Neu starten', 'medium', 'NetworkDevice'),
      action('gateway.restart', 'Gateway neu starten', 'high', 'NetworkDevice', true),
    ],
    {
      'UniFi-Geräte': [
        '3 von 5 Geräten online, 42 Clients',
        '12 per Kabel, 30 per WLAN',
        'Firmware-Update verfügbar',
        'Gateway neu starten',
      ],
    },
    {
      Clients: ['42 von 42 Clients', 'Ohne Namen', 'Laptop 1', '192.168.2.50 · Kabel · Switch Keller'],
    },
  ),
  detail: {
    link: 'Switch Keller',
    queries: {
      'site.clients': {
        total: 42,
        clients: Array.from({ length: 42 }, (_, i) => ({
          name: i === 41 ? null : i === 40 ? `${LONG}-${LONG}` : `Laptop ${i + 1}`,
          ip: i === 40 ? 'fd00:1234:5678:9abc:def0:1234:5678:9abc' : `192.168.2.${i + 50}`,
          type: i % 4 === 0 ? 'wired' : 'wireless',
          guest: i === 3,
          connectedAt: NOW - i * HOUR,
          deviceId: i % 4 === 0 ? 'sw' : 'ap',
        })),
      },
    },
    press: [],
    texts: ['9 von 26 Ports verbunden', '2,5 Gbit/s', 'Liefert Strom', '2,4 GHz', 'Angeschlossen an'],
  },
};

const container = (image: string, state: string, more: Record<string, unknown> = {}) => ({
  type: 'container',
  image,
  state,
  health: null,
  exitCode: null,
  protected: false,
  cpuPct: null,
  memBytes: null,
  ...more,
});

const docker: Board = {
  ...board(
    'docker',
    'Docker',
    [
      ['Host', 'docker', 'ok', { type: 'docker', engineVersion: '29.1.3' }],
      [
        'Guest',
        LONG,
        'ok',
        container(`ghcr.io/example/${LONG}@sha256:${'0a'.repeat(32)}`, 'running', {
          health: 'healthy',
          cpuPct: 2.5,
          memBytes: 0.4 * GB,
        }),
      ],
      [
        'Guest',
        'cloudflared',
        'ok',
        container('cloudflare/cloudflared:2026.12.0', 'running', {
          protected: true,
          cpuPct: 0.3,
          memBytes: 0.03 * GB,
        }),
      ],
      [
        'Guest',
        'immich',
        'crit',
        container('ghcr.io/immich-app/server', 'running', { health: 'unhealthy', cpuPct: 95, memBytes: 3 * GB }),
        'CONTAINER_UNHEALTHY',
      ],
      ['Guest', 'worker', 'crit', container('example/worker', 'exited', { exitCode: 137 }), 'CONTAINER_EXITED'],
      ['Guest', 'migrate', 'ok', container('example/migrate', 'exited', { exitCode: 0 })],
      ['Guest', 'sync', 'warn', container('example/sync', 'restarting'), 'CONTAINER_RESTARTING'],
    ],
    [
      action('container.restart', 'Neu starten', 'medium', 'Guest'),
      action('container.restart-protected', 'Geschützten Container neu starten', 'high', 'Guest', true),
    ],
    {
      'Docker-Container': [
        '3 mit Problemen',
        'Ungesund',
        'Abgestürzt (Code 137)',
        'Startet neu',
        'Geschützten Container neu starten',
      ],
    },
  ),
  detail: {
    link: 'immich',
    queries: {
      'container.health': {
        defined: true,
        failingStreak: 2,
        checks: [
          { startedAt: NOW, durationMs: 5012, exitCode: -1, output: 'Health check exceeded timeout (5s)' },
          { startedAt: NOW - 30_000, durationMs: 84, exitCode: 1, output: `connect ECONNREFUSED ${LONG}${LONG}:2283` },
          { startedAt: NOW - 60_000, durationMs: 61, exitCode: 0, output: '{"res":"pong"}' },
        ],
      },
      'container.logs': {
        tail: 200,
        lines: Array.from({ length: 200 }, (_, i) => ({
          time: NOW - (200 - i) * 1000,
          stream: i % 9 === 8 ? 'stderr' : 'stdout',
          text: i % 9 === 8 ? `Error: ${LONG}/${LONG}/${LONG} is unavailable` : `[Nest] ${i} LOG [Api] request done`,
        })),
      },
    },
    press: ['Log laden'],
    texts: ['Fehlschläge in Folge: 2', 'Fehler (Code -1)', 'Bestanden', 'Angezeigt werden die letzten 200 Zeilen.'],
  },
};

const cloudflare = board(
  'cloudflare',
  'Cloudflare',
  [
    ['Service', 'home', 'ok', { kind: 'tunnel', state: 'healthy', connectors: 1, connections: 4 }],
    [
      'Service',
      'office',
      'warn',
      { kind: 'tunnel', state: 'degraded', connectors: 1, connections: 2 },
      'TUNNEL_DEGRADED',
    ],
    ['Service', 'old', 'crit', { kind: 'tunnel', state: 'down', connectors: 0, connections: 0 }, 'TUNNEL_DOWN'],
    [
      'Service',
      'example.net',
      'ok',
      { externalId: 'zone/a', kind: 'zone', state: 'active', requests: 12_345, cacheHitPct: 81.4 },
    ],
    [
      'Service',
      'a-rather-long-domain-name-for-a-homelab.example.org',
      'ok',
      { externalId: 'zone/b', kind: 'zone', state: 'active', requests: null, cacheHitPct: null },
    ],
    [
      'Service',
      'example.com',
      'warn',
      { externalId: 'zone/c', kind: 'zone', state: 'pending', requests: 0, cacheHitPct: null },
      'ZONE_NOT_ACTIVE',
    ],
    ['Certificate', 'example.net', 'ok', { externalId: 'cert/a', daysLeft: 71 }],
    [
      'Certificate',
      'a-rather-long-domain-name-for-a-homelab.example.org',
      'crit',
      { externalId: 'cert/b', daysLeft: 4 },
      'CERT_EXPIRING',
    ],
    ['Certificate', 'example.com', 'unknown', { externalId: 'cert/c', daysLeft: null }, 'CERT_NONE'],
  ],
  [action('zone.purge-everything', 'Cache der Zone leeren', 'medium', 'Service')],
  {
    Cloudflare: [
      '1 Connectors, 4 Verbindungen',
      'Getrennt',
      '12.345 Anfragen/h, 81,4 % aus dem Cache',
      'Zertifikat läuft in 4 Tagen ab',
      'Cache der Zone leeren',
    ],
  },
);

const uptime = board(
  'uptime',
  'Uptime',
  [
    ['Service', 'Dashboard', 'ok', { type: 'http', target: 'admin.example.net', responseMs: 38 }],
    ['Service', LONG, 'warn', { type: 'http', target: `${LONG}.example.net`, responseMs: 2400 }, 'HTTP_SLOW'],
    ['Service', 'Git über SSH', 'crit', { type: 'tcp', target: 'git.example.net:22', responseMs: null }, 'TIMEOUT'],
    [
      'Service',
      'Zertifikat',
      'warn',
      { type: 'tls', target: 'example.net:443', responseMs: 40, daysLeft: 9 },
      'TLS_EXPIRING',
    ],
    ['Service', 'NAS', 'warn', { type: 'icmp', target: 'nas.example.net', responseMs: 3, lossPct: 33 }, 'ICMP_LOSS'],
    ['Service', 'Drucker', 'unknown', { type: 'icmp', target: 'printer', responseMs: null }, 'ICMP_UNAVAILABLE'],
  ],
  [action('check.run', 'Jetzt prüfen', 'low', 'Service')],
  {
    'Uptime-Prüfungen': [
      '4 von 6 erreichbar',
      'keine Antwort',
      'noch 9 Tage',
      'Paketverlust',
      'Ping nicht möglich',
      'Jetzt prüfen',
    ],
  },
);

const tailnetDevice = (os: string, version: string, more: Record<string, unknown> = {}) => ({
  os,
  online: true,
  lastSeenAt: null,
  version,
  updateAvailable: false,
  keyDaysLeft: null,
  external: false,
  watched: false,
  ...more,
});

const tailscale = board(
  'tailscale',
  'Tailscale',
  [
    ['Client', 'nas', 'ok', tailnetDevice('linux', '1.92.3', { watched: true })],
    ['Client', LONG, 'ok', tailnetDevice('linux', '1.90.6', { updateAvailable: true, keyDaysLeft: 90 })],
    [
      'Client',
      'backup',
      'crit',
      tailnetDevice('linux', '1.92.3', { online: false, lastSeenAt: NOW - 7_200_000, watched: true }),
      'DEVICE_OFFLINE',
    ],
    ['Client', 'tag:server', 'crit', { missing: true, watched: true }, 'WATCHED_MISSING'],
    ['Client', 'laptop', 'warn', tailnetDevice('windows', '1.92.3', { keyDaysLeft: 9 }), 'KEY_ENDING'],
    ['Client', 'tablet', 'warn', tailnetDevice('iOS', '1.92.0'), 'NOT_AUTHORIZED'],
    [
      'Client',
      'old-phone',
      'ok',
      tailnetDevice('android', '1.70.0', { online: false, lastSeenAt: Date.UTC(2026, 5, 1, 12), keyDaysLeft: -40 }),
    ],
    ['Client', 'hello', 'ok', tailnetDevice('linux', '', { external: true })],
  ],
  [],
  {
    'Tailnet-Geräte': [
      '5 von 7 Geräten online',
      'Updates verfügbar: 1',
      'Schlüssel läuft in 9 Tagen ab',
      'wartet auf Freigabe',
      'Schlüssel abgelaufen',
      'umbenannt, entfernt oder vertippt',
      'geteilt von außen',
    ],
  },
);

const fritzbox: Board = {
  ...board(
    'fritzbox',
    'FRITZ!Box',
    [
      [
        'Service',
        'Internet',
        'ok',
        {
          connectedS: 57_199,
          access: 'dsl',
          linkUp: true,
          downMbps: 318.557,
          upMbps: 51.805,
          marginDownDb: 8,
          marginUpDb: 6.5,
        },
      ],
      ['Host', 'FRITZ!Box 7590', 'ok', { firmware: '154.08.20', uptimeS: 2_518_179, update: '154.08.21' }],
    ],
    [],
    {
      Internetverbindung: [
        'Verbunden',
        '↓ 318,6 · ↑ 51,8 Mbit/s · Störabstand ↓ 8 · ↑ 6,5 dB',
        'Update auf 154.08.21 verfügbar',
      ],
    },
    {
      Anrufe: ['6 von 6 Anrufen', 'Nummer unterdrückt', '03023125001 · 26.12.2026, 10:15 · 5 min · Wohnzimmer'],
    },
  ),
  queries: {
    'box.calls': {
      calls: [
        ['incoming', 'Praxis am Markt', '03023125001', 'Wohnzimmer', '2026-12-26T10:15', 5],
        ['missed', null, null, null, '2026-12-26T09:58', null],
        ['outgoing', null, '03023125002', 'Büro', '2026-12-25T18:02', 65],
        ['rejected', 'Werbung', '03023125006', null, '2026-12-25T12:30', null],
        ['incoming', `${LONG}-${LONG}`, '+493023125005', 'Anrufbeantworter 1', '2026-12-24T16:44', 1],
        ['outgoingActive', null, '03023125004', 'Wohnzimmer', '2026-12-26T11:59', null],
      ].map(([type, name, number, device, at, minutes]) => ({ type, name, number, device, at, minutes })),
    },
  },
};

const homeAssistant = board(
  'home-assistant',
  'Home Assistant',
  [
    ['Host', 'Home Assistant', 'ok', { version: '2026.12.3' }],
    ['Service', 'Wohnzimmer', 'ok', { domain: 'climate', state: 'heat', value: 20.5, target: 21, unit: '°C' }],
    [
      'Service',
      'Keller',
      'crit',
      { domain: 'binary_sensor', state: 'on', deviceClass: 'moisture', since: NOW - HOUR },
      'DANGER',
    ],
    ['Service', 'Haustür', 'ok', { domain: 'lock', state: 'locked', since: NOW - 3 * HOUR }],
    [
      'Service',
      'Küchenfenster',
      'ok',
      { domain: 'binary_sensor', state: 'on', deviceClass: 'window', since: NOW - HOUR },
    ],
    [
      'Service',
      'Bewegungsmelder Batterie',
      'warn',
      { domain: 'sensor', state: '12', deviceClass: 'battery', value: 12, unit: '%' },
      'BATTERY_LOW',
    ],
    [
      'Service',
      'Serverraum',
      'ok',
      { domain: 'sensor', state: '24.6', deviceClass: 'temperature', value: 24.6, unit: '°C' },
    ],
    ['Service', 'Verbrauch', 'ok', { domain: 'sensor', state: '412', deviceClass: 'power', value: 412, unit: 'W' }],
    ['Service', LONG, 'warn', { domain: 'light', state: 'unavailable', since: NOW - 5 * HOUR }, 'UNAVAILABLE'],
    ['Service', 'sensor.alter_name', 'warn', { domain: 'sensor' }, 'ENTITY_NOT_FOUND'],
    [
      'Service',
      'Müllabfuhr',
      'ok',
      { domain: 'sensor', state: 'Restmüll morgen, Papier am Dienstag', since: NOW - HOUR },
    ],
    ['Service', 'Lampe Büro', 'ok', { domain: 'light', state: 'on', since: NOW - HOUR }],
    ['Service', 'Musik', 'ok', { domain: 'media_player', state: 'playing', since: NOW - HOUR }],
    ['Service', 'Steckdose Drucker', 'ok', { domain: 'switch', state: 'off', since: NOW - HOUR }],
  ],
  [],
  { 'Smart Home': ['Erkannt', 'Nicht verfügbar', 'In Home Assistant nicht gefunden'] },
  { Geräte: ['Heizen · Soll 21 °C', 'Verriegelt', 'Restmüll morgen, Papier am Dienstag', 'Weitere'] },
);

export const boards: Board[] = [
  proxmoxVe,
  backupServer,
  unifi,
  docker,
  cloudflare,
  tailscale,
  fritzbox,
  homeAssistant,
  uptime,
];

/** The links the core would find between the guests above and the other boards. */
export function linksOf(instanceId: string | null): EntityLink[] {
  if (instanceId !== proxmoxVe.instance.id) return [];
  const link = (guest: string, relation: EntityLink['relation'], other: Board, name: string): EntityLink => {
    const from = proxmoxVe.entities.find((e) => e.kind === 'Guest' && e.name === guest) as EntityResponse;
    const { id, kind, status } = other.entities.find((e) => e.name === name) ?? (other.entities[0] as EntityResponse);
    const { id: targetId, name: instanceName, pluginId } = other.instance;
    return {
      entityId: from.id,
      relation,
      target: { id, instanceId: targetId, instanceName, pluginId, kind, name, status },
    };
  };
  return [
    link(LONG, 'backed-up-by', backupServer, 'ct/101'),
    link('gitea', 'backed-up-by', backupServer, 'ct/102'),
    link('gitea', 'same-as', docker, 'gitea'),
    link('gitea', 'same-as', tailscale, 'gitea'),
    link('windows-test', 'backed-up-by', backupServer, 'vm/200'),
  ];
}

const alert = (
  id: number,
  source: Board,
  targetName: string,
  severity: AlertResponse['severity'],
  acknowledgedBy: string | null,
): AlertResponse => ({
  ruleId: 'outage',
  ruleName: null,
  ruleOrigin: 'core/outage',
  severity,
  id,
  condition: { type: 'outage', kinds: ['Guest', 'Service'] },
  instanceId: source.instance.id,
  instanceName: source.instance.name,
  entityId: source.entities.find((e) => e.name === targetName)?.id ?? null,
  targetName,
  value: null,
  unit: null,
  since: NOW,
  acknowledgedAt: acknowledgedBy === null ? null : NOW,
  acknowledgedBy,
});

export const alerts: AlertResponse[] = [
  alert(1, docker, 'immich', 'crit', null),
  alert(2, uptime, LONG, 'warn', 'admin'),
];
