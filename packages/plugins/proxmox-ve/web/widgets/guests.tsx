import { type ActionSummary, type EntityLink, type EntityResponse, queryKeys } from '@rxf/contracts';
import { Actions, Button, List, Meter, Meters, Note, Row, Stack } from '@rxf/ui';
import type { ActionAccess, Locale, WidgetProps } from '@rxf/web-sdk';
import { useMutation, useQuery } from '@tanstack/react-query';
import { translator } from '../i18n.ts';
import { percent, usedOf } from '../usage.ts';

const STATES = ['running', 'stopped', 'paused'] as const;

function stateText(entity: EntityResponse, t: ReturnType<typeof translator>): string {
  const state = entity.attrs.state;
  if (entity.statusReason === 'NODE_OFFLINE') return t('state.unknown');
  return STATES.includes(state as (typeof STATES)[number])
    ? t(`state.${state as (typeof STATES)[number]}`)
    : t('state.unknown');
}

/** Which power actions fit the guest's state; the server checks role and enablement again. */
const FOR_STATE: Record<string, readonly string[]> = {
  running: ['guest.shutdown', 'guest.reboot', 'guest.stop'],
  stopped: ['guest.start'],
  paused: ['guest.stop'],
};

function GuestActions({
  entity,
  available,
  actions,
  locale,
}: {
  entity: EntityResponse;
  available: readonly ActionSummary[];
  actions: ActionAccess;
  locale: Locale;
}) {
  const t = translator(locale);
  const run = useMutation({
    mutationFn: (action: ActionSummary) =>
      actions.run(entity.instanceId, action, { entityId: entity.id, name: entity.name }),
  });
  if (entity.statusReason === 'NODE_OFFLINE') return null;
  const fitting = (FOR_STATE[String(entity.attrs.state)] ?? [])
    .map((id) => available.find((a) => a.id === id))
    .filter((a): a is ActionSummary => a !== undefined);
  if (fitting.length === 0) return null;
  const outcome = run.isError
    ? t('action.failed')
    : run.data
      ? run.data.status === 'succeeded'
        ? t('action.done')
        : t('action.failedCode', { code: run.data.errorCode ?? '' })
      : '';
  return (
    <Actions result={run.isPending ? t('action.running') : outcome}>
      {fitting.map((action) => (
        <Button
          key={action.id}
          disabled={run.isPending}
          aria-label={t('action.for', { action: action.label[locale], name: entity.name })}
          onClick={() => run.mutate(action)}
        >
          {action.label[locale]}
        </Button>
      ))}
    </Actions>
  );
}

/** Which of several backups counts: an overdue one first, one nobody knows about only if there is no other. */
const BACKUP_ORDER = ['crit', 'warn', 'ok', 'unknown', 'paused'] as const;

/** What other integrations know about the guest: the state of its backups and where else it shows up. */
function linkText(links: readonly EntityLink[], t: ReturnType<typeof translator>): string[] {
  const backups = links.filter((link) => link.relation === 'backed-up-by').map((link) => link.target.status);
  const backup = BACKUP_ORDER.find((status) => backups.includes(status));
  const elsewhere = links.filter((link) => link.relation === 'same-as').map((link) => link.target.instanceName);
  return [
    ...(backup
      ? [t(backup === 'ok' ? 'backup.ok' : backup === 'crit' || backup === 'warn' ? 'backup.late' : 'backup.unknown')]
      : []),
    ...(elsewhere.length > 0 ? [t('guests.alsoIn', { names: [...new Set(elsewhere)].join(', ') })] : []),
  ];
}

function GuestRow({
  entity,
  links,
  locale,
  available,
  actions,
}: {
  entity: EntityResponse;
  links: readonly EntityLink[];
  locale: Locale;
  available: readonly ActionSummary[];
  actions: ActionAccess;
}) {
  const t = translator(locale);
  const a = entity.attrs;
  const kind = a.type === 'lxc' ? 'type.lxc' : 'type.qemu';
  return (
    <Row
      // A stopped guest is no problem, but it does not run either.
      status={a.state === 'stopped' ? 'unknown' : entity.status}
      state={stateText(entity, t)}
      title={entity.name}
      sub={[t(kind, { vmid: String(a.vmid ?? '') }), ...linkText(links, t)].join(' · ')}
    >
      <Meters>
        <Meter label={t('usage.cpu')} pct={a.cpuPct} />
        <Meter
          label={t('usage.mem')}
          pct={percent(a.memUsed, a.memTotal)}
          detail={usedOf(a.memUsed, a.memTotal, locale)}
        />
      </Meters>
      <GuestActions entity={entity} available={available} actions={actions} locale={locale} />
    </Row>
  );
}

/** VMs and containers: running first, then by name; status in words, CPU and RAM while running. */
export default function GuestsWidget({ instanceId, data, actions, locale }: WidgetProps) {
  const t = translator(locale);
  const available = useQuery({
    queryKey: queryKeys.availableActions(instanceId),
    queryFn: () => actions.available(instanceId),
  });
  const guests = useQuery({
    queryKey: queryKeys.entities(instanceId, 'Guest'),
    queryFn: () => data.entities(instanceId, 'Guest'),
  });
  // An extra: without it the guests still show.
  const links = useQuery({ queryKey: queryKeys.entityLinks(instanceId), queryFn: () => data.links(instanceId) });
  if (guests.isPending) return <Note>{t('widget.loading')}</Note>;
  if (guests.isError) return <Note tone="crit">{t('widget.error')}</Note>;
  if (guests.data.length === 0) return <Note>{t('widget.empty')}</Note>;
  const running = guests.data.filter((g) => g.attrs.state === 'running' && g.statusReason !== 'NODE_OFFLINE');
  const sorted = [...guests.data].sort(
    (a, b) => Number(b.attrs.state === 'running') - Number(a.attrs.state === 'running') || a.name.localeCompare(b.name),
  );
  return (
    <Stack>
      <Note>{t('guests.summary', { running: running.length, total: guests.data.length })}</Note>
      <List>
        {sorted.map((entity) => (
          <GuestRow
            key={entity.id}
            entity={entity}
            links={links.data?.filter((link) => link.entityId === entity.id) ?? []}
            locale={locale}
            available={available.data ?? []}
            actions={actions}
          />
        ))}
      </List>
    </Stack>
  );
}
