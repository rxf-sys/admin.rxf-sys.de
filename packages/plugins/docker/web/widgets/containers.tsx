import { type ActionSummary, type EntityResponse, queryKeys } from '@rxf/contracts';
import { List, Meter, Meters, Note, Row, Stack, titleLink, Value } from '@rxf/ui';
import type { ActionAccess, Locale, WidgetProps } from '@rxf/web-sdk';
import { useQuery } from '@tanstack/react-query';
import { formatBytes, translator } from '../i18n.ts';
import { RestartButton } from './restart.tsx';
import { stateText } from './state.ts';

const RANK: Record<string, number> = { crit: 0, warn: 1, unknown: 2, ok: 3 };

function ContainerRow(props: {
  entity: EntityResponse;
  locale: Locale;
  available: readonly ActionSummary[];
  actions: ActionAccess;
  PageLink: WidgetProps['PageLink'];
}) {
  const { entity, locale, PageLink } = props;
  const t = translator(locale);
  const a = entity.attrs;
  const sub = [typeof a.image === 'string' ? a.image : null, a.protected === true ? t('protected') : null];
  return (
    <Row
      status={entity.status}
      state={stateText(entity, t)}
      title={
        <PageLink page="containers/$externalId" params={{ externalId: entity.externalId }} className={titleLink}>
          {entity.name}
        </PageLink>
      }
      sub={sub.filter(Boolean).join(' · ')}
    >
      <Meters>
        <Meter label={t('usage.cpu')} pct={a.cpuPct} />
        {typeof a.memBytes === 'number' ? (
          <Value>{t('usage.mem', { value: formatBytes(a.memBytes, locale) })}</Value>
        ) : null}
      </Meters>
      <RestartButton {...props} />
    </Row>
  );
}

/** Containers of one Docker host: problems first, then by name; state in words, CPU and RAM. */
export default function ContainersWidget({ instanceId, data, actions, locale, PageLink }: WidgetProps) {
  const t = translator(locale);
  const available = useQuery({
    queryKey: queryKeys.availableActions(instanceId),
    queryFn: () => actions.available(instanceId),
  });
  const guests = useQuery({
    queryKey: queryKeys.entities(instanceId, 'Guest'),
    queryFn: () => data.entities(instanceId, 'Guest'),
  });
  const hosts = useQuery({
    queryKey: queryKeys.entities(instanceId, 'Host'),
    queryFn: () => data.entities(instanceId, 'Host'),
  });
  if (guests.isPending) return <Note>{t('widget.loading')}</Note>;
  if (guests.isError) return <Note tone="crit">{t('widget.error')}</Note>;
  const containers = guests.data.filter((g) => g.attrs.type === 'container');
  if (containers.length === 0) return <Note>{t('widget.empty')}</Note>;
  const engine = hosts.data?.find((h) => h.attrs.type === 'docker');
  const running = containers.filter((c) => c.attrs.state === 'running').length;
  const problems = containers.filter((c) => c.status === 'crit' || c.status === 'warn').length;
  const sorted = [...containers].sort(
    (a, b) => (RANK[a.status] ?? 2) - (RANK[b.status] ?? 2) || a.name.localeCompare(b.name),
  );
  const summary = [
    t('summary', { running, total: containers.length }),
    problems > 0 ? t('summary.problems', { count: problems }) : null,
    typeof engine?.attrs.engineVersion === 'string' ? t('engine', { version: engine.attrs.engineVersion }) : null,
  ];
  return (
    <Stack>
      <Note>{summary.filter(Boolean).join(' · ')}</Note>
      <List>
        {sorted.map((entity) => (
          <ContainerRow
            key={entity.id}
            entity={entity}
            locale={locale}
            available={available.data ?? []}
            actions={actions}
            PageLink={PageLink}
          />
        ))}
      </List>
    </Stack>
  );
}
