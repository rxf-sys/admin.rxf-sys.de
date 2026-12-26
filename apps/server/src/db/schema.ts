import { alertEventTypes, alertSeverities, entityKinds, entityStatuses } from '@rxf/contracts';
import { isNull } from 'drizzle-orm';
import { blob, index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

/** Persistent audit log (ADR 0004). Rows outlive the accounts they mention, so there is no foreign key. */
export const auditEvents = sqliteTable(
  'audit_events',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    ts: integer('ts').notNull(),
    actorUserId: integer('actor_user_id'),
    actorIp: text('actor_ip'),
    event: text('event').notNull(),
    targetType: text('target_type'),
    targetId: text('target_id'),
    instanceId: text('instance_id'),
    detailsJson: text('details_json').notNull().default('{}'),
    result: text('result', { enum: ['success', 'failure', 'denied'] }).notNull(),
  },
  (table) => [index('audit_events_ts').on(table.ts), index('audit_events_event_ts').on(table.event, table.ts)],
);

/** Settings of the whole instance (ADR 0004); a missing key means the default. Never secrets. */
export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  valueJson: text('value_json').notNull(),
});

/** Accounts (ADR 0005). `role` is checked on the server only; `status` disables without deleting. */
export const users = sqliteTable('users', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  username: text('username').notNull().unique(),
  role: text('role', { enum: ['admin', 'operator', 'viewer'] }).notNull(),
  status: text('status', { enum: ['active', 'disabled'] })
    .notNull()
    .default('active'),
  createdAt: integer('created_at').notNull(),
  /** Language of the interface; null until the person chooses one. */
  locale: text('locale', { enum: ['de', 'en'] }),
});

/** How a person arranged the overview (ADR 0004). Without a row the default order applies. */
export const boards = sqliteTable('boards', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  userId: integer('user_id')
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: 'cascade' }),
  layoutJson: text('layout_json').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const userPasswords = sqliteTable('user_passwords', {
  userId: integer('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  hash: text('hash').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

/**
 * TOTP secrets sealed with the master key (ADR 0006). The confirmed secret stays in force while a
 * replacement is pending; `lastStep` blocks replaying a code of the confirmed secret.
 */
export const userTotp = sqliteTable('user_totp', {
  userId: integer('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  ciphertext: blob('ciphertext', { mode: 'buffer' }),
  iv: blob('iv', { mode: 'buffer' }),
  tag: blob('tag', { mode: 'buffer' }),
  keyId: text('key_id'),
  confirmedAt: integer('confirmed_at'),
  lastStep: integer('last_step'),
  pendingCiphertext: blob('pending_ciphertext', { mode: 'buffer' }),
  pendingIv: blob('pending_iv', { mode: 'buffer' }),
  pendingTag: blob('pending_tag', { mode: 'buffer' }),
  pendingKeyId: text('pending_key_id'),
});

/**
 * Passkeys (ADR 0005): second factor or passwordless login. `id` is the credential ID (base64url) the
 * authenticator returns; the public key verifies its signatures, `counter` detects cloned authenticators.
 */
export const userWebauthnCredentials = sqliteTable(
  'user_webauthn_credentials',
  {
    id: text('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    publicKey: blob('public_key', { mode: 'buffer' }).notNull(),
    counter: integer('counter').notNull(),
    transportsJson: text('transports_json').notNull().default('[]'),
    deviceType: text('device_type', { enum: ['singleDevice', 'multiDevice'] }).notNull(),
    backedUp: integer('backed_up', { mode: 'boolean' }).notNull(),
    name: text('name').notNull(),
    createdAt: integer('created_at').notNull(),
    lastUsedAt: integer('last_used_at'),
  },
  (table) => [index('user_webauthn_credentials_user').on(table.userId)],
);

export const userBackupCodes = sqliteTable(
  'user_backup_codes',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    codeHash: text('code_hash').notNull(),
    usedAt: integer('used_at'),
  },
  (table) => [index('user_backup_codes_user').on(table.userId)],
);

/** Only the SHA-256 of the session token is stored, plus a short prefix to name it in the session list. */
export const sessions = sqliteTable(
  'sessions',
  {
    tokenHash: text('token_hash').primaryKey(),
    prefix: text('prefix').notNull(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    csrfToken: text('csrf_token').notNull(),
    mfaDone: integer('mfa_done', { mode: 'boolean' }).notNull().default(false),
    elevatedUntil: integer('elevated_until'),
    createdAt: integer('created_at').notNull(),
    lastSeenAt: integer('last_seen_at').notNull(),
    expiresAt: integer('expires_at').notNull(),
    ip: text('ip'),
    userAgent: text('user_agent'),
  },
  (table) => [index('sessions_user').on(table.userId)],
);

/** Failed-attempt counters per account and per client IP (ADR 0005), pruned when they go stale. */
export const loginAttempts = sqliteTable('login_attempts', {
  key: text('key').primaryKey(),
  failures: integer('failures').notNull(),
  windowStart: integer('window_start').notNull(),
  lockedUntil: integer('locked_until'),
  updatedAt: integer('updated_at').notNull(),
});

/** Single row: the hashed setup code until the first admin exists. */
export const setupState = sqliteTable('setup_state', {
  id: integer('id').primaryKey(),
  codeHash: text('code_hash'),
  expiresAt: integer('expires_at'),
  completedAt: integer('completed_at'),
});

/** One configured plugin (ADR 0003, 0004). Secret fields never land in `config_json`. */
export const pluginInstances = sqliteTable('plugin_instances', {
  id: text('id').primaryKey(),
  pluginId: text('plugin_id').notNull(),
  name: text('name').notNull(),
  status: text('status', { enum: ['draft', 'active', 'paused'] }).notNull(),
  configJson: text('config_json').notNull(),
  /** Ids of the actions an admin enabled for this instance; actions are off by default (ADR 0001 §5). */
  actionsJson: text('actions_json').notNull().default('[]'),
  /** Certificates an admin trusted for `tofu` targets, by origin (ADR 0008, T10). Never secrets: hashes only. */
  tlsPinsJson: text('tls_pins_json').notNull().default('{}'),
  createdBy: integer('created_by'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

/** Secret config values, sealed with the master key and bound to instance, slot and field (ADR 0006). */
export const secrets = sqliteTable(
  'secrets',
  {
    instanceId: text('instance_id')
      .notNull()
      .references(() => pluginInstances.id, { onDelete: 'cascade' }),
    slot: text('slot').notNull(),
    field: text('field').notNull(),
    ciphertext: blob('ciphertext', { mode: 'buffer' }).notNull(),
    iv: blob('iv', { mode: 'buffer' }).notNull(),
    tag: blob('tag', { mode: 'buffer' }).notNull(),
    keyId: text('key_id').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.instanceId, table.slot, table.field] })],
);

/**
 * Normalised entities all plugins write into (ADR 0004). `collector_id` records which collector owns the row,
 * so a snapshot only ages out the entities of its own collector.
 */
export const entities = sqliteTable(
  'entities',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    instanceId: text('instance_id')
      .notNull()
      .references(() => pluginInstances.id, { onDelete: 'cascade' }),
    collectorId: text('collector_id').notNull(),
    kind: text('kind', { enum: entityKinds }).notNull(),
    externalId: text('external_id').notNull(),
    name: text('name').notNull(),
    status: text('status', { enum: entityStatuses }).notNull(),
    statusReason: text('status_reason'),
    lastSeen: integer('last_seen'),
    attrsJson: text('attrs_json').notNull().default('{}'),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('entities_instance_kind_external').on(table.instanceId, table.kind, table.externalId),
    index('entities_kind_status').on(table.kind, table.status),
  ],
);

/**
 * What an entity is known by outside its own plugin, e.g. `host:gitea` (ADR 0004). Entities of different
 * instances that share one are linked; the links themselves are derived on reading and never go stale.
 */
export const entityIdentifiers = sqliteTable(
  'entity_identifiers',
  {
    entityId: integer('entity_id')
      .notNull()
      .references(() => entities.id, { onDelete: 'cascade' }),
    identifier: text('identifier').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.entityId, table.identifier] }),
    index('entity_identifiers_identifier').on(table.identifier),
  ],
);

export const metricSeries = sqliteTable(
  'metric_series',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    entityId: integer('entity_id')
      .notNull()
      .references(() => entities.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    unit: text('unit').notNull(),
  },
  (table) => [uniqueIndex('metric_series_entity_name').on(table.entityId, table.name)],
);

/** Raw values, kept 48 h. The migration declares the table WITHOUT ROWID (drizzle has no option for it). */
export const metricRaw = sqliteTable(
  'metric_raw',
  {
    seriesId: integer('series_id')
      .notNull()
      .references(() => metricSeries.id, { onDelete: 'cascade' }),
    ts: integer('ts').notNull(),
    value: real('value').notNull(),
  },
  (table) => [primaryKey({ columns: [table.seriesId, table.ts] })],
);

function rollupColumns() {
  return {
    seriesId: integer('series_id')
      .notNull()
      .references(() => metricSeries.id, { onDelete: 'cascade' }),
    bucket: integer('bucket').notNull(),
    avg: real('avg').notNull(),
    min: real('min').notNull(),
    max: real('max').notNull(),
    count: integer('count').notNull(),
  };
}

/** 5-minute means, kept 30 days; WITHOUT ROWID like `metric_raw`. */
export const metric5m = sqliteTable('metric_5m', rollupColumns(), (table) => [
  primaryKey({ columns: [table.seriesId, table.bucket] }),
]);

/** Hourly means, kept 365 days; WITHOUT ROWID like `metric_raw`. */
export const metric1h = sqliteTable('metric_1h', rollupColumns(), (table) => [
  primaryKey({ columns: [table.seriesId, table.bucket] }),
]);

/**
 * Alert rules (ADR 0004). `config_json` holds condition and duration (`alertRuleRequest`), so new options
 * need no migration.
 */
export const alertRules = sqliteTable('alert_rules', {
  id: text('id').primaryKey(),
  /** `core/<id>` for shipped rules, `user` for rules an admin wrote. */
  origin: text('origin').notNull(),
  name: text('name'),
  enabled: integer('enabled', { mode: 'boolean' }).notNull(),
  severity: text('severity', { enum: alertSeverities }).notNull(),
  /** Only this instance, or null for all. */
  instanceId: text('instance_id').references(() => pluginInstances.id, { onDelete: 'cascade' }),
  configJson: text('config_json').notNull(),
});

/**
 * Where a rule's condition holds right now; no row means it does not. Stored, so a restart neither repeats
 * nor forgets an alert. `entity_id` is null for alerts about the instance itself.
 */
export const alertState = sqliteTable(
  'alert_state',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    ruleId: text('rule_id')
      .notNull()
      .references(() => alertRules.id, { onDelete: 'cascade' }),
    instanceId: text('instance_id')
      .notNull()
      .references(() => pluginInstances.id, { onDelete: 'cascade' }),
    /** No foreign key: when the entity goes away, the engine still has to end the alert. Ids are never reused. */
    entityId: integer('entity_id'),
    targetName: text('target_name').notNull(),
    state: text('state', { enum: ['pending', 'firing'] }).notNull(),
    since: integer('since').notNull(),
    acknowledgedAt: integer('acknowledged_at'),
    acknowledgedBy: integer('acknowledged_by').references(() => users.id, { onDelete: 'set null' }),
  },
  (table) => [
    // An entity belongs to one instance; SQLite treats every null as different, so those need their own index.
    uniqueIndex('alert_state_rule_entity').on(table.ruleId, table.entityId),
    uniqueIndex('alert_state_rule_instance').on(table.ruleId, table.instanceId).where(isNull(table.entityId)),
    index('alert_state_instance').on(table.instanceId),
  ],
);

/** History of alerts. Names are copied, so it stays readable when rule, instance or entity go away. */
export const alertEvents = sqliteTable(
  'alert_events',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    ts: integer('ts').notNull(),
    type: text('type', { enum: alertEventTypes }).notNull(),
    ruleId: text('rule_id').references(() => alertRules.id, { onDelete: 'set null' }),
    ruleName: text('rule_name'),
    ruleOrigin: text('rule_origin').notNull(),
    severity: text('severity', { enum: alertSeverities }).notNull(),
    instanceName: text('instance_name').notNull(),
    targetName: text('target_name').notNull(),
    userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
  },
  (table) => [index('alert_events_ts').on(table.ts)],
);

/** Entries of the history a channel has not accepted yet; a delivered one is deleted. */
export const alertDeliveries = sqliteTable(
  'alert_deliveries',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    /** The channel. */
    instanceId: text('instance_id')
      .notNull()
      .references(() => pluginInstances.id, { onDelete: 'cascade' }),
    eventId: integer('event_id')
      .notNull()
      .references(() => alertEvents.id, { onDelete: 'cascade' }),
    attempts: integer('attempts').notNull(),
    nextAttemptAt: integer('next_attempt_at').notNull(),
  },
  (table) => [
    uniqueIndex('alert_deliveries_instance_event').on(table.instanceId, table.eventId),
    index('alert_deliveries_event').on(table.eventId),
  ],
);

/** One execution of a plugin action (ADR 0003): who ran what on which target, with progress and outcome. */
export const actionRuns = sqliteTable(
  'action_runs',
  {
    id: text('id').primaryKey(),
    instanceId: text('instance_id')
      .notNull()
      .references(() => pluginInstances.id, { onDelete: 'cascade' }),
    actionId: text('action_id').notNull(),
    entityId: integer('entity_id').references(() => entities.id, { onDelete: 'set null' }),
    /** Kept when the entity goes away, so the history still names the target. */
    targetName: text('target_name'),
    userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
    status: text('status', { enum: ['running', 'succeeded', 'failed'] }).notNull(),
    progress: integer('progress').notNull().default(0),
    /** Stable code on failure, e.g. `TIMEOUT`, `INTERRUPTED`, `HTTP_TIMEOUT`. */
    errorCode: text('error_code'),
    /** Short result text from the plugin; never device answers or secrets. */
    message: text('message'),
    startedAt: integer('started_at').notNull(),
    finishedAt: integer('finished_at'),
  },
  (table) => [
    index('action_runs_instance_started').on(table.instanceId, table.startedAt),
    index('action_runs_status').on(table.status),
  ],
);
