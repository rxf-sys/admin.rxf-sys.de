import type {
  ActionRunResponse,
  ActionSummary,
  EntityKind,
  EntityLink,
  EntityResponse,
  MetricHistoryResponse,
  TestResultResponse,
} from '@rxf/contracts';
import type { ComponentType, ReactNode } from 'react';

/**
 * Web contract of a plugin (ADR 0003). The web build bundles it from source only, so it carries no runtime
 * code beyond `defineWebPlugin`; widgets and forms are lazy modules that become their own chunks.
 */

export type Locale = 'de' | 'en';
export type LocalizedText = Readonly<Record<Locale, string>>;
export type WidgetSize = 'S' | 'M' | 'L' | 'XL';

/** The last `spanMs` of a metric in about `points` averages, e.g. 24 hours in 48. */
export interface MetricRequest {
  name: string;
  spanMs: number;
  points: number;
}

/** Widgets and pages read through the core API only, never from the device (ADR 0003). */
export interface DataAccess {
  entities(instanceId: string, kind?: EntityKind): Promise<EntityResponse[]>;
  /** Entities of other integrations that are the same machine as, or a backup of, an entity of this instance. */
  links(instanceId: string): Promise<EntityLink[]>;
  /** One metric of every entity of an instance that has it, all in one request. */
  history(instanceId: string, metric: MetricRequest): Promise<MetricHistoryResponse>;
  /**
   * Runs one of the plugin's `queries` for an entity; each call asks the device and is audited, so ask once and
   * not on a timer. Rejects with an error whose `code` is stable, e.g. `FORBIDDEN` for a role that is too low.
   */
  query(instanceId: string, queryId: string, entityId: number): Promise<Record<string, unknown>>;
}

/**
 * Plugin actions as widgets see them (ADR 0003). The core asks for confirmation, a re-authentication and the
 * typed target name where the risk demands it; widgets only offer the button.
 */
export interface ActionAccess {
  /** Actions of the instance that are enabled and allowed for the signed-in role. */
  available(instanceId: string): Promise<ActionSummary[]>;
  /** Runs one action and resolves with the finished run, or null when the person cancelled. */
  run(
    instanceId: string,
    action: ActionSummary,
    target: { entityId: number; name: string } | null,
  ): Promise<ActionRunResponse | null>;
}

/** Values of the `$name` segments of a page's path, decoded. */
export type PageParams = Readonly<Record<string, string>>;

export interface PageLinkProps {
  /** `path` of a page of the same plugin, e.g. `guests/$externalId`. */
  page: string;
  params?: PageParams;
  /** Replaces the look of a text link. */
  className?: string;
  children: ReactNode;
}

export interface WidgetProps {
  instanceId: string;
  size: WidgetSize;
  data: DataAccess;
  actions: ActionAccess;
  locale: Locale;
  /** Links to a page of this instance; encodes the parameters, so ids may contain slashes. */
  PageLink: ComponentType<PageLinkProps>;
}

export interface WidgetDefinition {
  title: LocalizedText;
  sizes: readonly WidgetSize[];
  component: () => Promise<{ default: ComponentType<WidgetProps> }>;
}

export interface PageProps {
  instanceId: string;
  params: PageParams;
  data: DataAccess;
  actions: ActionAccess;
  locale: Locale;
  /** Links to a page of this instance; encodes the parameters, so ids may contain slashes. */
  PageLink: ComponentType<PageLinkProps>;
}

/** A page of one instance at `/p/<instanceId>/<path>`; its component is a lazy module like a widget's. */
export interface PageDefinition {
  /** Segments without a leading slash; `$name` takes one segment. The first page that fits wins. */
  path: string;
  /**
   * With a title the core renders the heading and links the page next to the instance's name, so the path must
   * not have parameters. Without one the page renders its own `h1`, e.g. the name of what it shows.
   */
  title?: LocalizedText;
  /** A Zod schema for the parameters; the core shows "not found" for values that do not fit. */
  params?: { safeParse(value: unknown): { success: boolean } };
  component: () => Promise<{ default: ComponentType<PageProps> }>;
}

export type PluginConfig = Record<string, unknown>;
export type TlsCertificate = NonNullable<TestResultResponse['tls']>[number];

export interface ConfigFormProps {
  /** The stored config of the instance being edited (without secrets), or null for a new instance. */
  value: PluginConfig | null;
  /**
   * Called on every edit; `valid` decides whether the core lets the person continue. Always pass the whole
   * config: a stored field that is left out is removed on save. Leave out an empty secret to keep the stored one.
   */
  onChange(config: PluginConfig, valid: boolean): void;
  locale: Locale;
  /**
   * Choices for a field from the device, by the plugin's options provider id. Present once a draft is saved,
   * because the core asks the device with the instance's own targets and credentials.
   */
  loadOptions?(providerId: string): Promise<{ value: string; label: string }[]>;
}

export interface WebPlugin {
  id: string;
  /**
   * What each collector of the server part brings, by its id, e.g. "Backups": the core names the one that has not
   * delivered for long. Only for plugins with several.
   */
  collectors?: Readonly<Record<string, LocalizedText>>;
  widgets: Readonly<Record<string, WidgetDefinition>>;
  pages?: readonly PageDefinition[];
  onboarding?: {
    configForm: () => Promise<{ default: ComponentType<ConfigFormProps> }>;
    /** Pins a certificate the admin confirmed after `test()` (ADR 0008, trust on first use). */
    trustCertificate?(config: PluginConfig, certificate: TlsCertificate): PluginConfig;
  };
}

export function defineWebPlugin(plugin: WebPlugin): WebPlugin {
  return plugin;
}
