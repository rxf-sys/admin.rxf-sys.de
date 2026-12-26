import type { AlertCondition, AlertEventResponse, AlertResponse, InstanceProblem } from '@rxf/contracts';
import type { PluginManifest } from '@rxf/sdk';
import { and, desc, eq, isNull, lt, ne, or } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type { InstanceCheck } from '../collect/scheduler.ts';
import type { DatabaseHandle, Db } from '../db/database.ts';
import { alertEvents, alertRules, alertState, entities, pluginInstances, users } from '../db/schema.ts';
import { AppError } from '../http/errors.ts';
import type { EventBus } from '../stream/bus.ts';

/** Same as the audit log (ADR 0004). */
const EVENT_RETENTION_MS = 365 * 24 * 60 * 60_000;
const EVENT_PAGE = 100;
/** A value belongs to the entity's newest snapshot if it is at most this much older: a run takes a minute at most. */
const VALUE_TOLERANCE_MS = 2 * 60_000;
/** Status reasons that an expiry rule covers, so an outage rule does not report the same certificate twice. */
const EXPIRY_REASON = /_EXPIR(?:ED|ING)$/;

type RuleRow = typeof alertRules.$inferSelect;
type EntityRow = typeof entities.$inferSelect;
type InstanceRow = typeof pluginInstances.$inferSelect;

export interface RuleConfig {
  condition: AlertCondition;
  forSeconds: number;
}

type ShippedRule = Pick<RuleRow, 'id' | 'origin' | 'severity'> & { config: RuleConfig };

/** A problem of an integration itself; all but `failing` need an admin, so they do not wait. */
const instanceRule = (problem: InstanceProblem, forSeconds: number): ShippedRule => ({
  id: `core-${problem}`,
  origin: `core/${problem}`,
  severity: 'crit',
  config: { condition: { type: 'instance', problem }, forSeconds },
});

/** Shipped rules, limits as in v1 (docs/analysis/legacy-core.md): admins may change or switch them off. */
const CORE_RULES: readonly ShippedRule[] = [
  {
    id: 'core-outage',
    origin: 'core/outage',
    severity: 'crit',
    config: {
      condition: { type: 'outage', kinds: ['Host', 'Guest', 'NetworkDevice', 'Service'] },
      forSeconds: 180,
    },
  },
  {
    id: 'core-expiry',
    origin: 'core/expiry',
    severity: 'warn',
    config: { condition: { type: 'expiry', days: 14 }, forSeconds: 0 },
  },
  instanceRule('failing', 300),
  instanceRule('stopped', 0),
  instanceRule('certificate-changed', 0),
  instanceRule('credentials-rejected', 0),
  instanceRule('insecure', 0),
];

const templateOrigin = (pluginId: string, id: string) => `${pluginId}/${id}`;

/** The plugin whose instances a shipped rule is for; null for rules that apply to all. */
export function pluginOfRule(origin: string): string | null {
  const [owner] = origin.split('/');
  return origin === 'user' || owner === 'core' || !owner ? null : owner;
}

export function ruleConfig(row: RuleRow): RuleConfig {
  return JSON.parse(row.configJson) as RuleConfig;
}

interface Value {
  entityId: number;
  name: string;
  unit: string;
  ts: number;
  value: number;
}

interface Observation {
  /** Null when the device says nothing about it right now: the alert stays as it is. */
  holds: boolean | null;
  at: number;
}

const NOT_HOLDING: Observation = { holds: false, at: 0 };
/** Reasons a plugin gives when the hub answers but cannot say how a device is doing (docs/PLUGINS.md). */
const UNSEEN = new Set(['UNAVAILABLE', 'ENTITY_NOT_FOUND']);

/** The value a metric rule looks at: for expiry the one that runs out first. */
function valueFor(condition: AlertCondition, values: readonly Value[]): Value | null {
  if (condition.type === 'outage' || condition.type === 'instance') return null;
  if (condition.type === 'threshold') return values.find((v) => v.name === condition.metric) ?? null;
  const days = values.filter((v) => v.name.endsWith('days_left'));
  return days.reduce<Value | null>((min, v) => (min && min.value <= v.value ? min : v), null);
}

function observeInstance(condition: AlertCondition, instance: InstanceRow, check: InstanceCheck | null): Observation {
  if (condition.type !== 'instance' || instance.status !== 'active') return NOT_HOLDING;
  return check ? { holds: check.problem === condition.problem, at: check.at } : { holds: null, at: 0 };
}

function observe(condition: AlertCondition, entity: EntityRow, values: readonly Value[]): Observation {
  if (condition.type === 'instance') return NOT_HOLDING;
  const seen = entity.lastSeen;
  if (entity.status === 'paused' || seen === null) return NOT_HOLDING;
  // A leak detector that drops out during its alarm is no all-clear. Only rules about warnings look at this one.
  if (entity.status === 'warn' && UNSEEN.has(entity.statusReason ?? '')) {
    if (condition.type !== 'outage' || condition.status !== 'warn') return { holds: null, at: seen };
  }
  if (condition.type === 'outage') {
    if (!condition.kinds.includes(entity.kind)) return NOT_HOLDING;
    // Gone from the device is not down; any other "unknown" neither confirms nor clears an outage.
    if (entity.status === 'unknown') return entity.statusReason === 'MISSING' ? NOT_HOLDING : { holds: null, at: seen };
    if (EXPIRY_REASON.test(entity.statusReason ?? '')) return NOT_HOLDING;
    // Getting worse is no recovery: the warning stays until the target is fine again, but does not start here.
    if (condition.status === 'warn' && entity.status === 'crit') return { holds: null, at: seen };
    return { holds: entity.status === (condition.status ?? 'crit'), at: seen };
  }
  const newest = valueFor(condition, values);
  if (!newest) return NOT_HOLDING;
  // An expiry date stays true while the host is unreachable.
  if (condition.type === 'expiry') return { holds: newest.value < condition.days, at: newest.ts };
  // A value the device no longer reports, e.g. the CPU of a stopped guest, says nothing about now.
  if (newest.ts < seen - VALUE_TOLERANCE_MS) return NOT_HOLDING;
  const { operator, value } = condition;
  return { holds: operator === 'above' ? newest.value > value : newest.value < value, at: newest.ts };
}

interface AlertEngineDeps {
  database: DatabaseHandle;
  bus: EventBus;
  log: FastifyBaseLogger;
  now: () => number;
  /** Their `alerts` become rules. */
  manifests: readonly PluginManifest[];
  /** State of the integration itself. */
  check: (instanceId: string) => InstanceCheck | null;
  /** Called within the transaction for every alert that fired or was resolved. */
  onEvent?: (eventId: number) => void;
}

/**
 * Evaluates the alert rules (ADR 0004) after every snapshot of an instance and when its runs fail. A condition has to be observed
 * over the whole duration before it fires, so one failed run never does, and a device that is not reached
 * leaves its alerts as they are. The state is stored: a restart neither repeats nor forgets an alert.
 */
export class AlertEngine {
  readonly #deps: AlertEngineDeps;
  readonly #db: Db;
  /** German is the only language until the language setting arrives, like in `message.ts`. */
  readonly #templateNames: ReadonlyMap<string, string>;

  constructor(deps: AlertEngineDeps) {
    this.#deps = deps;
    this.#db = deps.database.db;
    const templates = deps.manifests.flatMap(({ id: pluginId, alerts = [] }) =>
      alerts.map(({ id, name, severity, ...config }) => ({
        name: name.de,
        // Two hyphens, which no id contains, so different plugins never share one.
        rule: { id: `${pluginId}--${id}`, origin: templateOrigin(pluginId, id), severity, config },
      })),
    );
    this.#templateNames = new Map(templates.map(({ name, rule }) => [rule.origin, name]));
    for (const { config, ...rule } of [...CORE_RULES, ...templates.map(({ rule }) => rule)]) {
      this.#db
        .insert(alertRules)
        .values({ ...rule, enabled: true, configJson: JSON.stringify(config) })
        .onConflictDoNothing()
        .run();
    }
    deps.bus.subscribe((event) => {
      // `instance`: pausing one that never delivered anything changes no entities.
      if (event.type !== 'entities' && event.type !== 'instance') return;
      this.refresh((event.data as { instanceId: string }).instanceId);
    });
  }

  /** Name of a rule; null for those of the core, which the UI names itself. */
  nameOf(rule: Pick<RuleRow, 'name' | 'origin'>): string | null {
    return rule.name ?? this.#templateNames.get(rule.origin) ?? null;
  }

  /** Evaluates soon: after the current event has reached everyone, so an `alerts` event never overtakes it. */
  refresh(instanceId: string): void {
    queueMicrotask(() => {
      try {
        this.evaluate(instanceId);
      } catch (error) {
        this.#deps.log.error({ err: error, instanceId }, 'alert rules could not be evaluated');
      }
    });
  }

  /** Applies all rules to the entities of one instance. */
  evaluate(instanceId: string): void {
    const changed = this.#db.transaction((tx) => {
      const instance = tx.select().from(pluginInstances).where(eq(pluginInstances.id, instanceId)).get();
      if (!instance) return false;
      const rules = tx
        .select()
        .from(alertRules)
        .where(
          and(eq(alertRules.enabled, true), or(isNull(alertRules.instanceId), eq(alertRules.instanceId, instanceId))),
        )
        .all()
        .filter(({ origin }) => [null, instance.pluginId].includes(pluginOfRule(origin)));
      const states = new Map(
        tx
          .select()
          .from(alertState)
          .where(eq(alertState.instanceId, instanceId))
          .all()
          .map((state) => [`${state.ruleId}\u0000${state.entityId}`, state]),
      );
      const values = Map.groupBy(this.#newestValues(instanceId), (value) => value.entityId);
      const check = this.#deps.check(instanceId);
      const targets = [
        {
          id: null,
          name: instance.name,
          observe: (condition: AlertCondition) => observeInstance(condition, instance, check),
        },
        ...tx
          .select()
          .from(entities)
          .where(eq(entities.instanceId, instanceId))
          .all()
          .map((entity) => ({
            id: entity.id,
            name: entity.name,
            observe: (condition: AlertCondition) => observe(condition, entity, values.get(entity.id) ?? []),
          })),
      ];
      let visible = false;
      for (const rule of rules) {
        const { condition, forSeconds } = ruleConfig(rule);
        for (const target of targets) {
          const key = `${rule.id}\u0000${target.id}`;
          const state = states.get(key);
          const { holds, at } = target.observe(condition);
          if (holds === false) continue;
          states.delete(key);
          if (holds === null || state?.state === 'firing') continue;
          // A start in the future comes from a clock that has been set back since.
          const since = state ? Math.min(state.since, at) : at;
          const firing = at - since >= forSeconds * 1000;
          if (state)
            tx.update(alertState)
              .set({ since, targetName: target.name, state: firing ? 'firing' : 'pending' })
              .where(eq(alertState.id, state.id))
              .run();
          else {
            tx.insert(alertState)
              .values({
                ruleId: rule.id,
                instanceId,
                entityId: target.id,
                targetName: target.name,
                since,
                state: firing ? 'firing' : 'pending',
              })
              .run();
          }
          if (firing) {
            this.#record('fired', rule, instance.name, target.name);
            visible = true;
          }
        }
      }
      // What is left no longer holds, its target is gone or its rule is switched off.
      for (const state of states.values()) {
        tx.delete(alertState).where(eq(alertState.id, state.id)).run();
        if (state.state !== 'firing') continue;
        const rule = tx.select().from(alertRules).where(eq(alertRules.id, state.ruleId)).get() as RuleRow;
        this.#record('resolved', rule, instance.name, state.targetName);
        visible = true;
      }
      return visible;
    });
    if (changed) this.#deps.bus.publish('alerts', {});
  }

  /** After a rule changed. */
  evaluateAll(): void {
    const instances = this.#db
      .select({ id: pluginInstances.id })
      .from(pluginInstances)
      .where(ne(pluginInstances.status, 'draft'))
      .all();
    for (const { id } of instances) this.evaluate(id);
  }

  /** Alerts firing now, the worst and newest first. */
  active(): AlertResponse[] {
    const rows = this.#db
      .select({
        state: alertState,
        rule: alertRules,
        instanceName: pluginInstances.name,
        userName: users.username,
      })
      .from(alertState)
      .innerJoin(alertRules, eq(alertRules.id, alertState.ruleId))
      .innerJoin(pluginInstances, eq(pluginInstances.id, alertState.instanceId))
      .leftJoin(users, eq(users.id, alertState.acknowledgedBy))
      .where(eq(alertState.state, 'firing'))
      .orderBy(alertRules.severity, desc(alertState.since), desc(alertState.id))
      .all();
    const values = new Map(
      [...new Set(rows.map((row) => row.state.instanceId))].map((id) => [
        id,
        Map.groupBy(this.#newestValues(id), (value) => value.entityId),
      ]),
    );
    return rows.map(({ state, rule, instanceName, userName }) => {
      const { condition } = ruleConfig(rule);
      const own = values.get(state.instanceId)?.get(state.entityId ?? 0) ?? [];
      const newest = valueFor(condition, own);
      return {
        id: state.id,
        ruleId: rule.id,
        ruleName: this.nameOf(rule),
        ruleOrigin: rule.origin,
        severity: rule.severity,
        condition,
        instanceId: state.instanceId,
        instanceName,
        entityId: state.entityId,
        targetName: state.targetName,
        value: newest?.value ?? null,
        unit: newest?.unit ?? null,
        since: state.since,
        acknowledgedAt: state.acknowledgedAt,
        acknowledgedBy: userName,
      };
    });
  }

  /** Someone takes care of it. Returns false when somebody already did. */
  acknowledge(id: number, userId: number): boolean {
    const done = this.#db.transaction((tx) => {
      const row = tx
        .select({ state: alertState, rule: alertRules, instanceName: pluginInstances.name })
        .from(alertState)
        .innerJoin(alertRules, eq(alertRules.id, alertState.ruleId))
        .innerJoin(pluginInstances, eq(pluginInstances.id, alertState.instanceId))
        .where(and(eq(alertState.id, id), eq(alertState.state, 'firing')))
        .get();
      if (!row) throw new AppError(404, 'ALERT_NOT_FOUND', 'This alert is not firing any more');
      if (row.state.acknowledgedAt !== null) return false;
      tx.update(alertState)
        .set({ acknowledgedAt: this.#deps.now(), acknowledgedBy: userId })
        .where(eq(alertState.id, id))
        .run();
      this.#record('acknowledged', row.rule, row.instanceName, row.state.targetName, userId);
      return true;
    });
    if (done) this.#deps.bus.publish('alerts', {});
    return done;
  }

  /** The newest entries of the history. */
  events(): AlertEventResponse[] {
    return this.#db
      .select({
        id: alertEvents.id,
        ts: alertEvents.ts,
        type: alertEvents.type,
        ruleId: alertEvents.ruleId,
        ruleName: alertEvents.ruleName,
        ruleOrigin: alertEvents.ruleOrigin,
        severity: alertEvents.severity,
        instanceName: alertEvents.instanceName,
        targetName: alertEvents.targetName,
        userName: users.username,
      })
      .from(alertEvents)
      .leftJoin(users, eq(users.id, alertEvents.userId))
      .orderBy(desc(alertEvents.id))
      .limit(EVENT_PAGE)
      .all();
  }

  #record(
    type: AlertEventResponse['type'],
    rule: RuleRow,
    instanceName: string,
    targetName: string,
    userId: number | null = null,
  ): void {
    const { id: ruleId, origin: ruleOrigin, severity } = rule;
    const ruleName = this.nameOf(rule);
    const { lastInsertRowid } = this.#db
      .insert(alertEvents)
      .values({ ts: this.#deps.now(), type, ruleId, ruleName, ruleOrigin, severity, instanceName, targetName, userId })
      .run();
    if (type !== 'acknowledged') this.#deps.onEvent?.(Number(lastInsertRowid));
  }

  /** The newest value of every series; one from the future comes from a clock that has been set back since. */
  #newestValues(instanceId: string): Value[] {
    return this.#deps.database.sqlite
      .prepare(
        `SELECT s.entity_id AS entityId, s.name, s.unit, r.ts, r.value
         FROM entities e
         JOIN metric_series s ON s.entity_id = e.id
         JOIN metric_raw r ON r.series_id = s.id
          AND r.ts = (SELECT max(ts) FROM metric_raw WHERE series_id = s.id AND ts <= ?)
         WHERE e.instance_id = ?`,
      )
      .all(this.#deps.now(), instanceId) as Value[];
  }
}

export function pruneAlertEvents(db: Db, now: number): number {
  return db
    .delete(alertEvents)
    .where(lt(alertEvents.ts, now - EVENT_RETENTION_MS))
    .run().changes;
}
