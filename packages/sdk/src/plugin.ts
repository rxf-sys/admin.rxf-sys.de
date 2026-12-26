import type { ActionRisk, EntityKind, EntityStatus } from '@rxf/contracts';
import type { ZodMiniType } from 'zod/mini';
import type { ConfigDefinition, ConfigOf, FieldSpec } from './config.ts';
import type { HttpClient, RequestRule, TlsInfo } from './http.ts';
import type { LocalizedText } from './manifest.ts';
import type { NetClient } from './net.ts';
import type { StreamRule } from './stream.ts';
import type { Target } from './targets.ts';
import type { TokenCache } from './tokens.ts';

export interface PluginLogger {
  info(object: Record<string, unknown>, message: string): void;
  warn(object: Record<string, unknown>, message: string): void;
  error(object: Record<string, unknown>, message: string): void;
}

/** What a plugin gets per call. There is no database handle: plugins see only what the core hands over. */
export interface PluginContext<C> {
  config: C;
  /** Decrypted secret fields, alive only for this call. */
  secrets: Readonly<Record<string, string>>;
  http: HttpClient;
  /** TCP, TLS, DNS and ping probes under the same target rules as `http`. */
  net: NetClient;
  /** Access token of the instance; kept between the runs of its collectors, empty for every other call. */
  tokens: TokenCache;
  log: PluginLogger;
  now(): number;
  signal: AbortSignal;
}

export type CapabilityStatus = 'ok' | 'missing' | 'excessive' | 'unsupported' | 'failed';

export interface Capability {
  id: string;
  status: CapabilityStatus;
  /** Stable error code for the UI, e.g. `HTTP_STATUS`, `TLS_SELF_SIGNED`. */
  code?: string;
  message?: string;
}

/** Result of `test()`; partial success is allowed (ADR 0003). */
export interface TestResult {
  ok: boolean;
  capabilities: Capability[];
  /** Certificates seen on https targets, shown for confirmation before a pin is stored. */
  tls?: TlsInfo[];
}

/** One entity in a collector snapshot (ADR 0004). `paused` is set by the core only. */
export interface EntityInput {
  kind: EntityKind;
  /** Stable id on the device side, unique per instance and kind. */
  externalId: string;
  name: string;
  status: Exclude<EntityStatus, 'paused'>;
  /** Stable code for the UI, e.g. `HTTP_STATUS`. */
  statusReason?: string;
  attrs?: Record<string, unknown>;
  /**
   * What this is known by in other plugins, from `hostIdentifier` and `guestIdentifier`. The core links entities
   * of other instances with the same identifier. Leave it out for things that are not the person's own.
   */
  identifiers?: string[];
}

/** One measured value for an entity of the same snapshot. */
export interface MetricInput {
  entity: { kind: EntityKind; externalId: string };
  /** Dotted name, e.g. `uptime.response_ms`. */
  name: string;
  unit: string;
  value: number;
  /** Unix ms; defaults to the end of the run. */
  ts?: number;
}

/** A complete snapshot of the entities this collector owns; missing ones turn `unknown` after a grace period. */
export interface CollectResult {
  entities: EntityInput[];
  metrics: MetricInput[];
}

/**
 * A polling collector (ADR 0003). The core schedules it with ±10 % jitter, never runs it in parallel with
 * itself, aborts it via `ctx.signal` after `timeoutMs` and backs off after failures.
 */
export interface Collector<C> {
  id: string;
  /** `activeMs` while someone watches the instance, `backgroundMs` otherwise (ADR 0007). */
  interval: { activeMs: number; backgroundMs: number };
  timeoutMs: number;
  /**
   * What happens to an entity of this collector that a run no longer reports. `unknown` (default) after
   * two background intervals; `delete` right away, with its series, for snapshots derived from the
   * config alone (uptime checks), where a missing entity means it was removed.
   */
  onMissing?: 'unknown' | 'delete';
  run(ctx: PluginContext<C>): Promise<CollectResult>;
}

/** What a live connection gets: the plugin context plus the way to the device and into the database. */
export interface StreamContext<C> extends PluginContext<C> {
  /** Sends a message as JSON; throws for a `type` that `requests.stream` does not list. */
  send(message: Readonly<Record<string, unknown>>): void;
  /** The whole state, not only what changed. The core writes at most every 2 s; the last state wins. */
  emit(snapshot: CollectResult): void;
}

export interface StreamHandler {
  /**
   * One message of the device, not yet validated. Throwing ends the connection; `CredentialsRejectedError` stops
   * the instance.
   */
  message(data: unknown): void;
  /** Asks the device for a sign of life, e.g. `{ type: 'ping' }`; called after 30 s of silence. */
  ping(): void;
}

/**
 * A live connection instead of polling (ADR 0010), at most one per instance. The core connects, watches over it
 * and reconnects; `signal` in the context belongs to one connection.
 */
export interface StreamCollector<C> {
  /** Unlike every collector id of the plugin. */
  id: string;
  /** `http(s)://…` of a target with a path from `requests.stream`. */
  url(config: C): string;
  /** Like `Collector.onMissing`; `unknown` after two minutes. */
  onMissing?: 'unknown' | 'delete';
  /** Called for each connection once it is open; keep the state in here, not in the module. */
  open(ctx: StreamContext<C>): StreamHandler;
}

/** The entity an action runs on, as stored by the core. */
export interface ActionTarget {
  kind: EntityKind;
  externalId: string;
  name: string;
  attrs: Readonly<Record<string, unknown>>;
}

/** What an action gets per run: the plugin context plus progress and a way to refresh the data. */
export interface ActionContext<C> extends PluginContext<C> {
  /** 0–100; shown live in the dialog (ADR 0007). */
  progress(percent: number): void;
  /** Runs the instance's collectors now, so the result shows up without waiting for the next interval. */
  refresh(): void;
}

/** Short result for the history and the dialog; a code or a few words, never device answers or secrets. */
export interface ActionResult {
  message?: string;
}

/**
 * An action (ADR 0003). Actions are off per instance until an admin enables them; `risk: high` needs
 * `role: 'admin'`, a fresh re-authentication and the target's name typed by the user. Each run is audited.
 */
export interface ActionDefinition<C> {
  /** Stable id, e.g. `guest.reboot`; lower case, dots and dashes. */
  id: string;
  label: LocalizedText;
  description?: LocalizedText;
  risk: ActionRisk;
  role: 'operator' | 'admin';
  /** Can cut the way to this dashboard (gateway reboot, PPP reconnect); the dialog warns about it. */
  cutsAccess?: boolean;
  /** Entity kind the action works on; null for the whole instance. */
  target: EntityKind | null;
  /** Validated by the core before `run`. */
  params?: ZodMiniType<Record<string, unknown>>;
  /** The only requests this action may send (ADR 0008, T9); collectors' rules do not apply. */
  requests?: RequestRule[];
  /** Up to 5 minutes; default 60 s. */
  timeoutMs?: number;
  run(ctx: ActionContext<C>, target: ActionTarget | null, params: Record<string, unknown>): Promise<ActionResult>;
}

/**
 * Something read from the device only when a person asks for it, e.g. the log of a container. The core checks
 * the role, passes on only what `result` names, keeps none of it and audits every run. For data that is too
 * long or too private for `attrs`, which every role may read.
 */
export interface QueryDefinition<C> {
  role: 'operator' | 'admin';
  /** Entity kind the query is about. */
  target: EntityKind;
  /** The only requests this query may send (ADR 0008, T9). Reading ones only: `POST` needs the SOAP action it is for. */
  requests: (RequestRule & ({ method: 'GET' } | { method: 'POST'; soapAction: string }))[];
  /** Fields the schema does not name are dropped before the answer leaves the server. */
  result: ZodMiniType<Record<string, unknown>>;
  run(ctx: PluginContext<C>, target: ActionTarget): Promise<Record<string, unknown>>;
}

/** A finished text for people, written by the core in the language and time zone of the instance. */
export interface ChannelMessage {
  /** One line without control characters. */
  title: string;
  text: string;
}

/**
 * What makes a plugin a notification channel (ADR 0003, category `channel`). The core queues messages, puts
 * several alerts into one and repeats failed ones, so `send` tries once and throws an error whose `code` is
 * stable (`[A-Z0-9_]`). Its HTTP client knows the rules in `requests.collect`.
 */
export interface Channel<C> {
  /** `refused`: recipients that did not get it although others did; that is no reason to send it again. */
  send(ctx: PluginContext<C>, message: ChannelMessage): Promise<{ refused: number }>;
}

/** One choice for a form field, read from the device (ADR 0003, options providers). */
export interface SelectOption {
  value: string;
  label: string;
}

/** Lists choices for a config field from the device, with the instance's credentials and collect rules. */
type OptionsProvider<C> = { bivariant(ctx: PluginContext<C>): Promise<SelectOption[]> }['bivariant'];

/**
 * What may stay readable in a recorded answer; everything it does not name is replaced (docs/PLUGINS.md).
 * `keep`: the string here stays, for states, types and versions. `number`: digits sent as text stay. `day`: a
 * point in time stays, rounded to its day. `result`: how a Proxmox task ended stays, unless it is an error message.
 * `mask`: named only so that its key stays.
 * An object lists the fields of a device object, whose own keys all stay. With `*` it is a map with free keys
 * instead: only the listed keys stay, and `*` is the shape of the other values.
 */
export type RecordingShape =
  | 'keep'
  | 'number'
  | 'day'
  | 'result'
  | 'mask'
  | readonly [RecordingShape]
  | { readonly [key: string]: RecordingShape };

/** A request a recording may send, taken from `requests.collect`, and the shape of its answer. */
export interface RecordingRule extends RequestRule {
  answer: RecordingShape;
}

/** Method syntax keeps the parameter bivariant, like `targets()`, so typed plugins fit the registry. */
type CollectorFactory<C> = { bivariant(config: C): Collector<C>[] }['bivariant'];

export interface ServerPlugin<F extends Record<string, FieldSpec> = Record<string, FieldSpec>> {
  config: ConfigDefinition<F>;
  /** Every peer the instance may contact (ADR 0008, T8); derived from the config only. */
  targets(config: ConfigOf<ConfigDefinition<F>>): Target[];
  /** Opt-in to blocked ranges (loopback, link-local), driven by an admin-only config field. Default: never. */
  allowBlockedAddresses?(config: ConfigOf<ConfigDefinition<F>>): boolean;
  /** Requests collectors may send (ADR 0008, T9). Action rules arrive with the action framework. */
  requests: { collect: RequestRule[]; stream?: readonly StreamRule[] };
  /**
   * Lets an admin record the collectors' answers as anonymized test data. It needs every request the
   * collectors send; without it the instance offers no recording. Reading requests only.
   */
  recording?: readonly RecordingRule[];
  test(ctx: PluginContext<ConfigOf<ConfigDefinition<F>>>): Promise<TestResult>;
  /**
   * Fixed, or derived from the config (e.g. one collector per check interval). Ids must be stable: when a
   * collector disappears, the core removes the entities it owned.
   */
  collectors?: Collector<ConfigOf<ConfigDefinition<F>>>[] | CollectorFactory<ConfigOf<ConfigDefinition<F>>>;
  stream?: StreamCollector<ConfigOf<ConfigDefinition<F>>>;
  actions?: ActionDefinition<ConfigOf<ConfigDefinition<F>>>[];
  /** Queries by id, asked from the web through `DataAccess.query`. */
  queries?: Readonly<Record<string, QueryDefinition<ConfigOf<ConfigDefinition<F>>>>>;
  channel?: Channel<ConfigOf<ConfigDefinition<F>>>;
  /** Options providers by id, referenced from fields via `options: '<id>'`. */
  options?: Readonly<Record<string, OptionsProvider<ConfigOf<ConfigDefinition<F>>>>>;
  /** Runs of this instance's collectors at the same time; 1 for weak devices (FRITZ!Box). Default: unlimited. */
  maxConcurrent?: number;
}

/** Identity helper that keeps the config types connected across the plugin definition. */
export function defineServerPlugin<F extends Record<string, FieldSpec>>(plugin: ServerPlugin<F>): ServerPlugin<F> {
  return plugin;
}
