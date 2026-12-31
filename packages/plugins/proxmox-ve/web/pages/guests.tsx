import { type EntityResponse, queryKeys } from '@rxf/contracts';
import { Choice, FieldGrid, Meter, Note, Section, Status, Table, TextField } from '@rxf/ui';
import type { Locale, PageProps } from '@rxf/web-sdk';
import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { backupStatus, guestId, isRunning, stateColor, stateText } from '../guest.ts';
import { formatDuration, translator } from '../i18n.ts';
import { percent, usedOf } from '../usage.ts';
import styles from './guests.module.css';

type Translate = ReturnType<typeof translator>;

interface Guest {
  entity: EntityResponse;
  id: string;
  running: boolean;
  backup: ReturnType<typeof backupStatus>;
}

const number = (value: unknown): number | null => (typeof value === 'number' ? value : null);

/** From fine to bad. No backup at all is worse than one nobody can check right now. */
const BACKUPS = ['ok', 'paused', 'unknown', undefined, 'warn', 'crit'] as const;

/** What a column sorts by. The first click shows what one is likely after: the most, the longest, the worst. */
const COLUMNS = {
  name: { descending: false, value: ({ entity }: Guest) => entity.name },
  id: { descending: false, value: ({ entity }: Guest) => number(entity.attrs.vmid) },
  cpu: { descending: true, value: ({ entity }: Guest) => number(entity.attrs.cpuPct) },
  mem: { descending: true, value: ({ entity }: Guest) => percent(entity.attrs.memUsed, entity.attrs.memTotal) },
  uptime: { descending: true, value: ({ entity }: Guest) => number(entity.attrs.uptimeS) },
  backup: { descending: true, value: ({ backup }: Guest) => BACKUPS.indexOf(backup) },
};

type Column = keyof typeof COLUMNS;

interface Sort {
  column: Column;
  descending: boolean;
}

function sorted(guests: readonly Guest[], { column, descending }: Sort, locale: Locale): Guest[] {
  const { compare } = new Intl.Collator(locale, { numeric: true });
  const { value } = COLUMNS[column];
  return [...guests].sort((a, b) => {
    const [x, y] = [value(a), value(b)];
    const byName = compare(a.entity.name, b.entity.name);
    // Nothing to compare: at the end, whichever way the rest goes.
    if (x === null || y === null) return Number(x === null) - Number(y === null) || byName;
    const order = typeof x === 'number' && typeof y === 'number' ? x - y : compare(String(x), String(y));
    return (descending ? -order : order) || byName;
  });
}

type Show = 'all' | 'running' | 'notRunning';

function matches({ entity, id, running }: Guest, text: string, show: Show): boolean {
  if (show !== 'all' && running !== (show === 'running')) return false;
  const wanted = text.trim().toLowerCase();
  return [entity.name, id].some((value) => value.toLowerCase().includes(wanted));
}

/** The head of a column; a click sorts by it, the next one the other way round. */
function ColumnHead({
  column,
  sort,
  onSort,
  children,
}: {
  column: Column;
  sort: Sort;
  onSort: (sort: Sort) => void;
  children: ReactNode;
}) {
  const active = sort.column === column;
  const descending = active ? !sort.descending : COLUMNS[column].descending;
  return (
    <th
      scope="col"
      data-column={column}
      aria-sort={active ? (sort.descending ? 'descending' : 'ascending') : undefined}
    >
      <button type="button" className={styles.sort} onClick={() => onSort({ column, descending })}>
        {children}
        <svg viewBox="0 0 12 12" aria-hidden="true">
          <path d="M6 10.5v-9M2.5 5 6 1.5 9.5 5" />
        </svg>
      </button>
    </th>
  );
}

const Nothing = () => <span className={styles.muted}>–</span>;

function BackupCell({ backup, t }: { backup: Guest['backup']; t: Translate }) {
  if (backup === 'crit' || backup === 'warn') return <Status status={backup}>{t('backups.late')}</Status>;
  if (backup === 'ok') return t('backups.ok');
  return <span className={styles.muted}>{t(backup ? 'backups.unknown' : 'backups.none')}</span>;
}

function GuestRow({ guest, withBackup, locale }: { guest: Guest; withBackup: boolean; locale: Locale }) {
  const t = translator(locale);
  const { entity, id, running, backup } = guest;
  const { cpuPct, memUsed, memTotal, uptimeS } = entity.attrs;
  const memPct = percent(memUsed, memTotal);
  return (
    <tr>
      <th scope="row">
        <span className={styles.name}>
          {entity.name} {running ? null : <Status status={stateColor(entity)}>{stateText(entity, t)}</Status>}
        </span>
      </th>
      <td data-column="id">
        <span className={styles.muted}>{id}</span>
      </td>
      <td>{typeof cpuPct === 'number' ? <Meter label={t('usage.cpu')} pct={cpuPct} inTable /> : <Nothing />}</td>
      <td>
        {memPct === null ? (
          <Nothing />
        ) : (
          <span className={styles.mem}>
            <Meter label={t('usage.mem')} pct={memPct} inTable />
            <span className={styles.detail}>{usedOf(memUsed, memTotal, locale)}</span>
          </span>
        )}
      </td>
      <td data-column="uptime">{typeof uptimeS === 'number' ? formatDuration(uptimeS, locale) : <Nothing />}</td>
      {withBackup ? (
        <td data-column="backup">
          <BackupCell backup={backup} t={t} />
        </td>
      ) : null}
    </tr>
  );
}

function GuestTable({ guests, locale }: { guests: readonly Guest[]; locale: Locale }) {
  const t = translator(locale);
  const [text, setText] = useState('');
  const [show, setShow] = useState<Show>('all');
  const [sort, setSort] = useState<Sort>({ column: 'name', descending: false });
  const running = guests.filter((guest) => guest.running).length;
  const shown = guests.filter((guest) => matches(guest, text, show));
  // Without anything that makes backups, "none" in every row would say nothing.
  const withBackup = guests.some(({ backup }) => backup !== undefined);
  const head = { sort, onSort: setSort };
  return (
    <Section>
      <FieldGrid>
        <TextField label={t('guests.search')} type="search" value={text} onChange={setText} />
        <Choice
          label={t('guests.show')}
          value={show}
          options={[
            ['all', t('guests.all', { count: guests.length })],
            ['running', t('guests.running', { count: running })],
            ['notRunning', t('guests.notRunning', { count: guests.length - running })],
          ]}
          onChange={setShow}
        />
      </FieldGrid>
      <Note role="status">
        {shown.length === 0 ? t('guests.noMatch') : t('guests.shown', { shown: shown.length, total: guests.length })}
      </Note>
      {shown.length > 0 ? (
        <div className={styles.table}>
          <Table aria-label={t('guests.table')}>
            <thead>
              <tr>
                <ColumnHead column="name" {...head}>
                  {t('column.name')}
                </ColumnHead>
                <ColumnHead column="id" {...head}>
                  {t('column.id')}
                </ColumnHead>
                <ColumnHead column="cpu" {...head}>
                  {t('usage.cpu')}
                </ColumnHead>
                <ColumnHead column="mem" {...head}>
                  {t('usage.mem')}
                </ColumnHead>
                <ColumnHead column="uptime" {...head}>
                  {t('column.uptime')}
                </ColumnHead>
                {withBackup ? (
                  <ColumnHead column="backup" {...head}>
                    {t('column.backup')}
                  </ColumnHead>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {sorted(shown, sort, locale).map((guest) => (
                <GuestRow key={guest.entity.id} guest={guest} withBackup={withBackup} locale={locale} />
              ))}
            </tbody>
          </Table>
        </div>
      ) : null}
    </Section>
  );
}

/** All guests in one table, to sort and to filter. What can be done with them stays with the widget. */
export default function GuestsPage({ instanceId, data, locale }: PageProps) {
  const t = translator(locale);
  const entities = useQuery({
    queryKey: queryKeys.entities(instanceId, 'Guest'),
    queryFn: () => data.entities(instanceId, 'Guest'),
  });
  // An extra: without it only the column of the backups is missing.
  const links = useQuery({ queryKey: queryKeys.entityLinks(instanceId), queryFn: () => data.links(instanceId) });
  if (entities.isPending) return <Note>{t('widget.loading')}</Note>;
  if (entities.isError) return <Note tone="crit">{t('widget.error')}</Note>;
  if (entities.data.length === 0) return <Note>{t('widget.empty')}</Note>;
  const linksOf = Map.groupBy(links.data ?? [], (link) => link.entityId);
  const guests = entities.data.map((entity) => ({
    entity,
    id: guestId(entity, t),
    running: isRunning(entity),
    backup: backupStatus(linksOf.get(entity.id) ?? []),
  }));
  return <GuestTable guests={guests} locale={locale} />;
}
