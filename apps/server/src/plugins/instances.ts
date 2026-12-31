import { randomUUID } from 'node:crypto';
import type { InstanceResponse } from '@rxf/contracts';
import { adminOnlyFieldNames, originOf, type ServerPlugin, secretFieldNames, type Target } from '@rxf/sdk';
import { and, eq } from 'drizzle-orm';
import type { MasterKey } from '../crypto/master-key.ts';
import { openSecret, SecretDecryptError, sealSecret } from '../crypto/secret-box.ts';
import type { Db } from '../db/database.ts';
import { pluginInstances, secrets } from '../db/schema.ts';
import { AppError } from '../http/errors.ts';

export type InstanceRow = typeof pluginInstances.$inferSelect;

/** A certificate an admin trusted: the leaf's SHA-256, when and by whom (ADR 0008, T10). */
export interface StoredPin {
  sha256: string;
  trustedAt: number;
  trustedBy: number;
}

const SLOT = 'config';

/** Splits submitted config values into plain fields and secret fields. */
function splitConfig(plugin: ServerPlugin, config: Record<string, unknown>) {
  const secretNames = new Set(secretFieldNames(plugin.config));
  const plain: Record<string, unknown> = {};
  const secretValues: Record<string, string> = {};
  for (const [name, value] of Object.entries(config)) {
    if (!secretNames.has(name)) plain[name] = value;
    // Empty and `null` secrets mean "unchanged", so clearing a form can never drop a stored secret.
    else if (typeof value === 'string' && value !== '') secretValues[name] = value;
  }
  return { plain, secretValues, secretNames };
}

function invalidConfig(issues: { path: PropertyKey[]; message: string }[]): AppError {
  // Paths and messages only; values could be secrets.
  const details = {
    issues: issues.map((issue) => ({ path: issue.path.map(String).join('.'), message: issue.message })),
  };
  return new AppError(400, 'INVALID_CONFIG', 'The configuration does not match the plugin schema', details);
}

/** Stored plain fields the plugin still knows. Rows from before unknown names were refused may hold others. */
function knownPlain(plugin: ServerPlugin, row: InstanceRow): Record<string, unknown> {
  const secretNames = new Set(secretFieldNames(plugin.config));
  const stored = Object.entries(JSON.parse(row.configJson) as Record<string, unknown>);
  return Object.fromEntries(
    stored.filter(([name]) => Object.hasOwn(plugin.config.fields, name) && !secretNames.has(name)),
  );
}

/** Applies a partial update to stored plain fields: `null` removes a field, a missing one stays as it is. */
function mergePlain(stored: Record<string, unknown>, changes: Record<string, unknown>): Record<string, unknown> {
  const kept = Object.entries(stored).filter(([name]) => !(name in changes));
  return Object.fromEntries([...kept, ...Object.entries(changes).filter(([, value]) => value !== null)]);
}

export class InstanceStore {
  readonly #db: Db;
  readonly #key: MasterKey;
  readonly #now: () => number;

  constructor(db: Db, key: MasterKey, now: () => number) {
    this.#db = db;
    this.#key = key;
    this.#now = now;
  }

  find(id: string): InstanceRow | undefined {
    return this.#db.select().from(pluginInstances).where(eq(pluginInstances.id, id)).get();
  }

  get(id: string): InstanceRow {
    const row = this.find(id);
    if (!row) throw new AppError(404, 'INSTANCE_NOT_FOUND', 'There is no such instance');
    return row;
  }

  list(): InstanceRow[] {
    return this.#db.select().from(pluginInstances).all();
  }

  countFor(pluginId: string): number {
    return this.#db.select().from(pluginInstances).where(eq(pluginInstances.pluginId, pluginId)).all().length;
  }

  #storedSecrets(instanceId: string, wanted: (field: string) => boolean = () => true): Record<string, string> {
    const out: Record<string, string> = {};
    const rows = this.#db
      .select()
      .from(secrets)
      .where(and(eq(secrets.instanceId, instanceId), eq(secrets.slot, SLOT)))
      .all();
    for (const row of rows) {
      if (wanted(row.field)) {
        out[row.field] = openSecret([this.#key], { instanceId, slot: SLOT, field: row.field }, row);
      }
    }
    return out;
  }

  /**
   * Checks the submitted field names, the merged config and the targets it leads to. A mistyped secret name
   * must not end up in plain text, and an address no URL parser accepts must not be stored.
   */
  #validate(plugin: ServerPlugin, submitted: Record<string, unknown>, merged: Record<string, unknown>): void {
    const unknown = Object.keys(submitted).filter((name) => !Object.hasOwn(plugin.config.fields, name));
    if (unknown.length > 0) {
      throw invalidConfig(unknown.map((name) => ({ path: [name], message: 'Unknown field' })));
    }
    const parsed = plugin.config.schema.safeParse(merged);
    if (!parsed.success) throw invalidConfig(parsed.error.issues);
    try {
      for (const target of plugin.targets(parsed.data as never)) originOf(target.origin);
    } catch {
      // The parser's message can repeat the input, so only the fact is passed on.
      throw invalidConfig([{ path: [], message: 'The target address is not valid' }]);
    }
  }

  #writeSecrets(instanceId: string, values: Record<string, string>, t: number): void {
    for (const [field, value] of Object.entries(values)) {
      const sealed = sealSecret(this.#key, { instanceId, slot: SLOT, field }, value);
      const row = { ...sealed, updatedAt: t };
      this.#db
        .insert(secrets)
        .values({ instanceId, slot: SLOT, field, ...row })
        .onConflictDoUpdate({ target: [secrets.instanceId, secrets.slot, secrets.field], set: row })
        .run();
    }
  }

  /** New instances start as drafts: secrets are already encrypted, nothing runs yet (ADR 0003). */
  create(
    plugin: ServerPlugin,
    input: { pluginId: string; name: string; config: Record<string, unknown> },
    userId: number,
  ): InstanceRow {
    const { plain, secretValues } = splitConfig(plugin, input.config);
    this.#validate(plugin, input.config, { ...plain, ...secretValues });
    const id = randomUUID();
    const t = this.#now();
    this.#db.transaction(() => {
      this.#db
        .insert(pluginInstances)
        .values({
          id,
          pluginId: input.pluginId,
          name: input.name,
          status: 'draft',
          configJson: JSON.stringify(plain),
          createdBy: userId,
          createdAt: t,
          updatedAt: t,
        })
        .run();
      this.#writeSecrets(id, secretValues, t);
    });
    return this.get(id);
  }

  /**
   * Stored secrets an update leaves alone. The ones it replaces are not opened, so a secret whose master key
   * was lost can be set again (ADR 0006); any other unreadable one is reported by name.
   */
  #keptSecrets(instanceId: string, replaced: Record<string, string>): Record<string, string> {
    try {
      return this.#storedSecrets(instanceId, (field) => !Object.hasOwn(replaced, field));
    } catch (error) {
      if (!(error instanceof SecretDecryptError)) throw error;
      throw invalidConfig([{ path: [error.field], message: 'The stored secret cannot be read; set it again' }]);
    }
  }

  /** What an update would really change; `sensitive` (targets, secrets) needs a re-authentication (ADR 0008). */
  changedFields(
    plugin: ServerPlugin,
    row: InstanceRow,
    config: Record<string, unknown> = {},
  ): { all: string[]; sensitive: string[] } {
    const current = JSON.parse(row.configJson) as Record<string, unknown>;
    const { plain, secretValues } = splitConfig(plugin, config);
    const adminOnly = new Set(adminOnlyFieldNames(plugin.config));
    const changed = Object.keys(plain).filter(
      (name) => JSON.stringify(plain[name] ?? undefined) !== JSON.stringify(current[name]),
    );
    const secretNames = Object.keys(secretValues);
    return {
      all: [...changed, ...secretNames],
      sensitive: [...changed.filter((name) => adminOnly.has(name)), ...secretNames],
    };
  }

  update(
    plugin: ServerPlugin,
    row: InstanceRow,
    input: { name?: string; config?: Record<string, unknown> },
  ): InstanceRow {
    const t = this.#now();
    let configJson = row.configJson;
    let secretValues: Record<string, string> = {};
    if (input.config) {
      const split = splitConfig(plugin, input.config);
      const plain = mergePlain(JSON.parse(row.configJson) as Record<string, unknown>, split.plain);
      secretValues = split.secretValues;
      this.#validate(plugin, input.config, { ...plain, ...this.#keptSecrets(row.id, secretValues), ...secretValues });
      configJson = JSON.stringify(plain);
    }
    this.#db.transaction(() => {
      this.#db
        .update(pluginInstances)
        .set({ name: input.name ?? row.name, configJson, updatedAt: t })
        .where(eq(pluginInstances.id, row.id))
        .run();
      this.#writeSecrets(row.id, secretValues, t);
    });
    return this.get(row.id);
  }

  setStatus(row: InstanceRow, status: InstanceRow['status']): InstanceRow {
    this.#db
      .update(pluginInstances)
      .set({ status, updatedAt: this.#now() })
      .where(eq(pluginInstances.id, row.id))
      .run();
    return this.get(row.id);
  }

  /** Removes the instance; secrets go with it through the foreign key (ADR 0004). */
  delete(row: InstanceRow): void {
    this.#db.delete(pluginInstances).where(eq(pluginInstances.id, row.id)).run();
  }

  /** Pins an admin confirmed for `tofu` targets, by normalised origin (ADR 0008, T10). */
  tlsPins(row: InstanceRow): Record<string, StoredPin> {
    const parsed = JSON.parse(row.tlsPinsJson) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, StoredPin>) : {};
  }

  setTlsPin(row: InstanceRow, origin: string, pin: StoredPin): InstanceRow {
    const pins = { ...this.tlsPins(row), [originOf(origin)]: pin };
    return this.#db
      .update(pluginInstances)
      .set({ tlsPinsJson: JSON.stringify(pins), updatedAt: this.#now() })
      .where(eq(pluginInstances.id, row.id))
      .returning()
      .get() as InstanceRow;
  }

  /**
   * The plugin's targets with stored pins applied: a `tofu` target with a pin connects as `pin-leaf`, one
   * without keeps `tofu` and verifies like `system` until an admin trusts its certificate.
   */
  targets(plugin: ServerPlugin, row: InstanceRow, config: unknown): Target[] {
    const pins = this.tlsPins(row);
    return plugin.targets(config as never).map((target) => {
      if (target.tls.mode !== 'tofu') return target;
      const pin = pins[originOf(target.origin)];
      return pin ? { origin: target.origin, tls: { mode: 'pin-leaf' as const, pinSha256: pin.sha256 } } : target;
    });
  }

  /** Action ids an admin enabled; unknown ids (a plugin dropped an action) are simply never offered. */
  enabledActions(row: InstanceRow): string[] {
    const parsed = JSON.parse(row.actionsJson) as unknown;
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  }

  setEnabledActions(row: InstanceRow, ids: readonly string[]): InstanceRow {
    return this.#db
      .update(pluginInstances)
      .set({ actionsJson: JSON.stringify([...new Set(ids)].sort()), updatedAt: this.#now() })
      .where(eq(pluginInstances.id, row.id))
      .returning()
      .get() as InstanceRow;
  }

  /** Full config including decrypted secrets, for the plugin call that needs it. */
  runtimeConfig(row: InstanceRow): { config: Record<string, unknown>; secretValues: Record<string, string> } {
    const secretValues = this.#storedSecrets(row.id);
    return { config: { ...(JSON.parse(row.configJson) as Record<string, unknown>), ...secretValues }, secretValues };
  }

  view(
    plugin: ServerPlugin | null,
    row: InstanceRow,
    /** What the instance itself does not know. */
    around: Pick<InstanceResponse, 'category' | 'icon' | 'health' | 'collectedAt' | 'overdue'>,
  ): InstanceResponse {
    const stored = this.#db
      .select({ field: secrets.field, updatedAt: secrets.updatedAt })
      .from(secrets)
      .where(and(eq(secrets.instanceId, row.id), eq(secrets.slot, SLOT)))
      .all();
    const names = plugin ? secretFieldNames(plugin.config) : stored.map((s) => s.field);
    const secretState: InstanceResponse['secrets'] = {};
    for (const name of names) {
      const entry = stored.find((s) => s.field === name);
      secretState[name] = { set: entry !== undefined, updatedAt: entry?.updatedAt ?? null };
    }
    return {
      id: row.id,
      pluginId: row.pluginId,
      name: row.name,
      status: row.status,
      ...around,
      recordable: (plugin?.recording?.length ?? 0) > 0,
      config: plugin ? knownPlain(plugin, row) : {},
      secrets: secretState,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
