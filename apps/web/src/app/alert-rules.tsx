import {
  type AlertCondition,
  type AlertEventResponse,
  type AlertRuleResponse,
  type AlertRuleType,
  alertEventListResponse,
  alertRuleListResponse,
  alertRuleRequest,
  alertRuleResponse,
  alertRuleTypes,
  alertSeverities,
  entityKinds,
  instanceListResponse,
  queryKeys,
} from '@rxf/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import type * as z from 'zod/mini';
import { getJson, okResponse, sendJson } from '../api.ts';
import { formatDateTime, t } from '../i18n.ts';
import { useIsAdmin } from '../session.ts';
import { errorText } from '../ui/errors.ts';
import { Field, FormError, SelectField } from '../ui/Field.tsx';
import ui from '../ui/ui.module.css';
import { ruleLabel } from './alerts.tsx';
import styles from './app.module.css';
import { healthNote } from './health.ts';

type Metrics = z.infer<typeof alertRuleListResponse>['metrics'];
type Instances = z.infer<typeof instanceListResponse>['instances'];

/** Starting point when someone picks a type; also the limits of the shipped rules. */
function defaultCondition(type: AlertRuleType, metrics: Metrics): AlertCondition {
  if (type === 'outage') return { type, kinds: ['Host', 'Guest', 'NetworkDevice', 'Service'] };
  if (type === 'expiry') return { type, days: 14 };
  return { type, metric: metrics[0]?.name ?? '', operator: 'above', value: 90 };
}

/** The condition with its numbers as texts, so a field can be empty while someone types. */
function ConditionFields({
  condition,
  limit,
  metrics,
  shipped,
  onChange,
  onLimit,
}: {
  condition: AlertCondition;
  limit: string;
  metrics: Metrics;
  /** What a shipped rule is about stays as it is. */
  shipped: boolean;
  onChange: (condition: AlertCondition) => void;
  onLimit: (limit: string) => void;
}) {
  if (condition.type === 'instance') return <p className={ui.muted}>{t(`rules.problem.${condition.problem}`)}</p>;
  if (condition.type === 'expiry') {
    return (
      <Field
        label={t('rules.days')}
        hint={t('rules.daysHint')}
        type="number"
        inputMode="numeric"
        min={1}
        max={365}
        value={limit}
        onChange={(event) => onLimit(event.target.value)}
      />
    );
  }
  if (condition.type === 'outage') {
    return (
      <>
        {shipped ? null : (
          <SelectField
            label={t('rules.status')}
            value={condition.status ?? 'crit'}
            options={[
              ['crit', t('rules.status.crit')],
              ['warn', t('rules.status.warn')],
            ]}
            onChange={(status) => onChange({ ...condition, status: status === 'warn' ? 'warn' : 'crit' })}
          />
        )}
        <fieldset className={styles.fieldset}>
          <legend className={ui.label}>{t('rules.kinds')}</legend>
          <div className={styles.checks}>
            {entityKinds.map((kind) => (
              <label key={kind}>
                <input
                  type="checkbox"
                  checked={condition.kinds.includes(kind)}
                  onChange={(event) =>
                    onChange({
                      ...condition,
                      kinds: event.target.checked
                        ? [...condition.kinds, kind]
                        : condition.kinds.filter((other) => other !== kind),
                    })
                  }
                />
                {t(`rules.kind.${kind}`)}
              </label>
            ))}
          </div>
        </fieldset>
      </>
    );
  }
  const known = metrics.some((metric) => metric.name === condition.metric);
  const choices = known || condition.metric === '' ? metrics : [{ name: condition.metric, unit: '' }, ...metrics];
  return (
    <>
      {shipped ? null : (
        <SelectField
          label={t('rules.metric')}
          {...(choices.length === 0 ? { hint: t('rules.noMetrics') } : {})}
          value={condition.metric}
          options={choices.map(({ name, unit }) => [name, unit ? `${name} (${unit})` : name])}
          onChange={(metric) => onChange({ ...condition, metric })}
        />
      )}
      <div className={styles.filters}>
        <SelectField
          label={t('rules.operator')}
          value={condition.operator}
          options={[
            ['above', t('rules.above')],
            ['below', t('rules.below')],
          ]}
          onChange={(operator) => onChange({ ...condition, operator: operator === 'below' ? 'below' : 'above' })}
        />
        <Field
          label={t('rules.limit')}
          type="number"
          step="any"
          value={limit}
          onChange={(event) => onLimit(event.target.value)}
        />
      </div>
    </>
  );
}

const isShipped = ({ origin }: AlertRuleResponse) => origin !== 'user';

/** Rules shipped with a plugin (`<plugin>/<id>`) are for its instances only. */
function appliesTo({ origin }: AlertRuleResponse, instance: Instances[number]): boolean {
  return origin === 'user' || origin.startsWith('core/') || origin.startsWith(`${instance.pluginId}/`);
}

function limitOf(condition: AlertCondition): string {
  if (condition.type === 'expiry') return String(condition.days);
  return condition.type === 'threshold' ? String(condition.value) : '';
}

function withLimit(condition: AlertCondition, limit: string): AlertCondition {
  // An empty field is no zero.
  const value = limit.trim() === '' ? Number.NaN : Number(limit);
  if (condition.type === 'expiry') return { ...condition, days: value };
  return condition.type === 'threshold' ? { ...condition, value } : condition;
}

function RuleDialog({
  rule,
  metrics,
  instances,
  onClose,
}: {
  rule: AlertRuleResponse | null;
  metrics: Metrics;
  instances: Instances;
  onClose: (outcome: string | null) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const queryClient = useQueryClient();
  const shipped = rule !== null && isShipped(rule);
  const selectable = instances.filter((instance) => !rule || appliesTo(rule, instance));
  const [name, setName] = useState(rule?.name ?? '');
  const [severity, setSeverity] = useState<string>(rule?.severity ?? 'warn');
  const [instanceId, setInstanceId] = useState(rule?.instanceId ?? '');
  const [minutes, setMinutes] = useState(String((rule?.forSeconds ?? 300) / 60));
  const [condition, setCondition] = useState(() => rule?.condition ?? defaultCondition('threshold', metrics));
  const [limit, setLimit] = useState(() => limitOf(condition));
  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  const expiry = condition.type === 'expiry';
  const next = alertRuleRequest.safeParse({
    name: shipped ? null : name,
    enabled: rule?.enabled ?? true,
    severity,
    // A date does not flap, so an expiry rule needs no duration.
    forSeconds: expiry ? 0 : minutes.trim() === '' ? Number.NaN : Math.round(Number(minutes) * 60),
    instanceId: instanceId === '' ? null : instanceId,
    condition: withLimit(condition, limit),
  });
  const url = rule ? `/api/alert-rules/${rule.id}` : '/api/alert-rules';
  const change = useMutation({
    mutationFn: async (action: 'save' | 'remove') => {
      if (action === 'remove') await sendJson('DELETE', url, okResponse);
      else await sendJson(rule ? 'PUT' : 'POST', url, alertRuleResponse, next.data);
      return t(action === 'save' ? 'rules.saved' : 'rules.removed');
    },
    onSuccess: (outcome) => {
      onClose(outcome);
      void queryClient.invalidateQueries({ queryKey: ['alerts'] });
    },
  });

  return (
    <dialog
      ref={dialog}
      className={ui.dialog}
      aria-labelledby="rule-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!change.isPending) onClose(null);
      }}
    >
      <form
        className={ui.dialogBody}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (next.success && !change.isPending) change.mutate('save');
        }}
      >
        <h2 id="rule-title" className={ui.cardTitle}>
          {rule ? t('rules.editNamed', { name: ruleLabel(rule) }) : t('rules.new')}
        </h2>
        {shipped ? null : (
          <Field
            label={t('rules.name')}
            value={name}
            maxLength={60}
            autoComplete="off"
            onChange={(event) => setName(event.target.value)}
          />
        )}
        {rule ? null : (
          <SelectField
            label={t('rules.type')}
            // Rules about an instance are built in and cannot be created.
            hint={condition.type === 'instance' ? undefined : t(`rules.typeHint.${condition.type}`)}
            value={condition.type}
            options={alertRuleTypes.map((type) => [type, t(`rules.type.${type}`)])}
            onChange={(type) => {
              const fresh = defaultCondition(type as AlertRuleType, metrics);
              setCondition(fresh);
              setLimit(limitOf(fresh));
            }}
          />
        )}
        <ConditionFields
          condition={condition}
          limit={limit}
          metrics={metrics}
          shipped={shipped}
          onChange={setCondition}
          onLimit={setLimit}
        />
        {expiry ? null : (
          <Field
            label={t('rules.minutes')}
            hint={t('rules.minutesHint')}
            type="number"
            min={0}
            max={1440}
            step="any"
            value={minutes}
            onChange={(event) => setMinutes(event.target.value)}
          />
        )}
        <SelectField
          label={t('rules.severity')}
          value={severity}
          options={alertSeverities.map((value) => [value, t(`alerts.severity.${value}`)])}
          onChange={setSeverity}
        />
        <SelectField
          label={t('rules.instance')}
          value={instanceId}
          options={[['', t('rules.allInstances')], ...selectable.map((i) => [i.id, i.name] as const)]}
          onChange={setInstanceId}
        />
        <FormError message={change.isError ? errorText(change.error) : null} />
        <div className={ui.actions}>
          {rule && !shipped ? (
            <button
              type="button"
              className={`${ui.btn} ${ui.outline}`}
              disabled={change.isPending}
              onClick={() => change.mutate('remove')}
            >
              {t('rules.remove')}
            </button>
          ) : null}
          <button
            type="button"
            className={`${ui.btn} ${ui.ghost}`}
            disabled={change.isPending}
            onClick={() => onClose(null)}
          >
            {t('rules.cancel')}
          </button>
          <button type="submit" className={`${ui.btn} ${ui.primary}`} disabled={!next.success || change.isPending}>
            {t('rules.save')}
          </button>
        </div>
      </form>
    </dialog>
  );
}

function conditionSummary(condition: AlertCondition): string {
  if (condition.type === 'instance') return t(`rules.problem.${condition.problem}`);
  if (condition.type === 'expiry') return t('rules.summary.expiry', { days: condition.days });
  if (condition.type === 'threshold') {
    return t(`rules.summary.${condition.operator}`, { metric: condition.metric, value: condition.value });
  }
  const kinds = condition.kinds.map((kind) => t(`rules.kind.${kind}`)).join(', ');
  return condition.status === 'warn' ? t('rules.summary.warn', { kinds }) : kinds;
}

function ruleSummary({ condition, forSeconds, instanceId }: AlertRuleResponse, instances: Instances): string {
  const what = conditionSummary(condition);
  const only = instances.find((instance) => instance.id === instanceId)?.name;
  const duration = forSeconds > 0 ? t('rules.summary.duration', { minutes: forSeconds / 60 }) : null;
  return [what, duration, only].filter(Boolean).join(' · ');
}

function RuleRow({ rule, instances, onEdit }: { rule: AlertRuleResponse; instances: Instances; onEdit: () => void }) {
  const queryClient = useQueryClient();
  const toggle = useMutation({
    mutationFn: () => {
      const { id, origin: _origin, ...request } = rule;
      return sendJson('PUT', `/api/alert-rules/${id}`, alertRuleResponse, {
        ...request,
        name: isShipped(rule) ? null : rule.name,
        enabled: !rule.enabled,
      });
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['alerts'] }),
  });
  const name = ruleLabel(rule);
  return (
    <li className={styles.row}>
      <div className={styles.rowMain}>
        <span className={styles.rowTitle}>
          {name}
          <span className={styles.badge} data-severity={rule.enabled ? rule.severity : undefined}>
            {t(rule.enabled ? `alerts.severity.${rule.severity}` : 'rules.off')}
          </span>
        </span>
        <span className={styles.rowMeta}>{ruleSummary(rule, instances)}</span>
        <FormError message={toggle.isError ? errorText(toggle.error) : null} />
      </div>
      <div className={ui.actions}>
        <button
          type="button"
          className={`${ui.btn} ${ui.ghost} ${ui.small}`}
          aria-label={t(rule.enabled ? 'rules.disableNamed' : 'rules.enableNamed', { name })}
          disabled={toggle.isPending}
          onClick={() => toggle.mutate()}
        >
          {t(rule.enabled ? 'rules.disable' : 'rules.enable')}
        </button>
        <button
          type="button"
          className={`${ui.btn} ${ui.outline} ${ui.small}`}
          aria-label={t('rules.editNamed', { name })}
          onClick={onEdit}
        >
          {t('rules.edit')}
        </button>
      </div>
    </li>
  );
}

function Rules() {
  const list = useQuery({
    queryKey: queryKeys.alertRules,
    queryFn: () => getJson('/api/alert-rules', alertRuleListResponse),
  });
  const instanceList = useQuery({
    queryKey: queryKeys.instances,
    queryFn: () => getJson('/api/instances', instanceListResponse),
  });
  const [editing, setEditing] = useState<{ rule: AlertRuleResponse | null } | null>(null);
  const [outcome, setOutcome] = useState<string | null>(null);
  // Channels have nothing a rule could watch.
  const instances = instanceList.data?.instances.filter((instance) => instance.category !== 'channel') ?? [];
  const failure = list.error ?? instanceList.error;
  const open = (rule: AlertRuleResponse | null) => {
    setOutcome(null);
    setEditing({ rule });
  };
  return (
    <section className={ui.card} aria-labelledby="rules-title">
      <div className={ui.field}>
        <h2 id="rules-title" className={ui.cardTitle}>
          {t('rules.title')}
        </h2>
        <p className={ui.muted}>{t('rules.intro')}</p>
      </div>
      <FormError message={failure ? errorText(failure) : null} />
      {outcome ? (
        <p className={`${ui.callout} ${ui.ok}`} role="status">
          {outcome}
        </p>
      ) : null}
      {list.data ? (
        <>
          <ul className={styles.list} aria-labelledby="rules-title">
            {list.data.rules.map((rule) => (
              <RuleRow key={rule.id} rule={rule} instances={instances} onEdit={() => open(rule)} />
            ))}
          </ul>
          <div className={ui.actions}>
            <button type="button" className={`${ui.btn} ${ui.primary}`} onClick={() => open(null)}>
              {t('rules.add')}
            </button>
          </div>
        </>
      ) : null}
      {editing && list.data ? (
        <RuleDialog
          rule={editing.rule}
          metrics={list.data.metrics}
          instances={instances}
          onClose={(text) => {
            setEditing(null);
            setOutcome(text);
          }}
        />
      ) : null}
    </section>
  );
}

/** Where alerts are sent; set up and changed like every integration. */
function Channels() {
  const list = useQuery({
    queryKey: queryKeys.instances,
    queryFn: () => getJson('/api/instances', instanceListResponse),
  });
  const channels = list.data?.instances.filter((instance) => instance.category === 'channel') ?? [];
  return (
    <section className={ui.card} aria-labelledby="channels-title">
      <div className={ui.field}>
        <h2 id="channels-title" className={ui.cardTitle}>
          {t('channels.title')}
        </h2>
        <p className={ui.muted}>{t('channels.intro')}</p>
      </div>
      <FormError message={list.isError ? errorText(list.error) : null} />
      {list.data && channels.length === 0 ? <p>{t('channels.none')}</p> : null}
      <ul className={styles.list} aria-labelledby="channels-title" hidden={channels.length === 0}>
        {channels.map((channel) => (
          <li key={channel.id} className={styles.row}>
            <div className={styles.rowMain}>
              <span className={styles.rowTitle}>{channel.name}</span>
              <span className={styles.rowMeta}>
                {healthNote(channel) ?? t(`integrations.status.${channel.status}`)}
              </span>
            </div>
            <Link
              to="/settings/integrations/$instanceId"
              params={{ instanceId: channel.id }}
              className={`${ui.btn} ${ui.outline} ${ui.small}`}
              aria-label={t('integrations.editNamed', { name: channel.name })}
            >
              {t('integrations.edit')}
            </Link>
          </li>
        ))}
      </ul>
      {/* Not before the list is known: the button would fade from primary to outline and be unreadable meanwhile. */}
      {list.isPending ? null : (
        <div className={ui.actions}>
          <Link to="/onboarding" className={`${ui.btn} ${channels.length === 0 ? ui.primary : ui.outline}`}>
            {t('channels.add')}
          </Link>
        </div>
      )}
    </section>
  );
}

function EventRow({ event }: { event: AlertEventResponse }) {
  return (
    <li className={styles.row}>
      <div className={styles.rowMain}>
        <span className={styles.rowTitle}>
          {event.targetName}
          <span className={styles.badge} data-severity={event.type === 'fired' ? event.severity : undefined}>
            {t(`alerts.event.${event.type}`)}
          </span>
        </span>
        <span className={styles.rowMeta}>
          {[
            formatDateTime(event.ts),
            ruleLabel({ name: event.ruleName, origin: event.ruleOrigin }),
            // An alert about the integration itself would name it twice.
            event.instanceName === event.targetName ? null : event.instanceName,
            event.userName,
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </div>
    </li>
  );
}

/** History for everyone, rules for admins. */
export function AlertsPage() {
  const isAdmin = useIsAdmin();
  const history = useQuery({
    queryKey: queryKeys.alertEvents,
    queryFn: () => getJson('/api/alerts/events', alertEventListResponse),
  });
  const events = history.data?.events ?? [];
  return (
    <>
      <h1>{t('alerts.title')}</h1>
      {isAdmin ? <Channels /> : null}
      {isAdmin ? <Rules /> : null}
      <section className={ui.card} aria-labelledby="history-title">
        <h2 id="history-title" className={ui.cardTitle}>
          {t('alerts.history')}
        </h2>
        <FormError message={history.isError ? errorText(history.error) : null} />
        {history.data && events.length === 0 ? <p className={ui.muted}>{t('alerts.noHistory')}</p> : null}
        <ul className={styles.list} aria-labelledby="history-title" hidden={events.length === 0}>
          {events.map((event) => (
            <EventRow key={event.id} event={event} />
          ))}
        </ul>
      </section>
    </>
  );
}
