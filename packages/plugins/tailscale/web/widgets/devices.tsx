import { type EntityResponse, queryKeys } from '@rxf/contracts';
import { List, Note, Row, Stack } from '@rxf/ui';
import type { Locale, WidgetProps } from '@rxf/web-sdk';
import { useQuery } from '@tanstack/react-query';
import { KEY_WARN_DAYS } from '../../shared/key.ts';
import { translator } from '../i18n.ts';

type T = ReturnType<typeof translator>;

const format = { dateStyle: 'medium', timeStyle: 'short' } as const;
const dates = { de: new Intl.DateTimeFormat('de-DE', format), en: new Intl.DateTimeFormat('en-GB', format) };

const RANK: Partial<Record<EntityResponse['status'], number>> = { crit: 0, warn: 1 };

/** Problems first, then what is online, each by name. */
function order(a: EntityResponse, b: EntityResponse): number {
  const rank = (entity: EntityResponse) => RANK[entity.status] ?? (entity.attrs.online === true ? 2 : 3);
  return rank(a) - rank(b) || a.name.localeCompare(b.name);
}

function keyText({ attrs }: EntityResponse, t: T): string | null {
  const days = attrs.keyDaysLeft;
  if (typeof days !== 'number') return null;
  if (days < 0) return t('key.ended');
  if (days >= KEY_WARN_DAYS) return null;
  return days === 0 ? t('key.today') : t('key.ending', { days });
}

function details(device: EntityResponse, t: T, locale: Locale): string {
  if (device.attrs.missing === true) return t('device.missing');
  const { os, version, external, online, lastSeenAt, updateAvailable } = device.attrs;
  return [
    device.statusReason === 'TAILNET_LOCK' ? t('device.lock') : null,
    device.statusReason === 'NOT_AUTHORIZED' ? t('device.notAuthorized') : null,
    keyText(device, t),
    os,
    version,
    updateAvailable === true ? t('device.update') : null,
    external === true ? t('device.external') : null,
    online !== true && typeof lastSeenAt === 'number'
      ? t('device.lastSeen', { date: dates[locale].format(lastSeenAt) })
      : null,
  ]
    .filter((part) => typeof part === 'string' && part !== '')
    .join(' · ');
}

function DeviceRow({ device, t, locale }: { device: EntityResponse; t: T; locale: Locale }) {
  const { online, missing } = device.attrs;
  const state = missing === true ? 'missing' : online === true ? 'online' : online === false ? 'offline' : 'unknown';
  return (
    <Row
      // A device that is switched off is no problem, but it is not there either.
      status={device.status === 'ok' && state === 'offline' ? 'unknown' : device.status}
      state={t(`state.${state}`)}
      title={device.name}
      sub={details(device, t, locale)}
    />
  );
}

/** The devices of the tailnet with version, key expiry and when they were last online. */
export default function DevicesWidget({ instanceId, data, locale }: WidgetProps) {
  const t = translator(locale);
  const devices = useQuery({
    queryKey: queryKeys.entities(instanceId, 'Client'),
    queryFn: () => data.entities(instanceId, 'Client'),
  });
  if (devices.isPending) return <Note>{t('widget.loading')}</Note>;
  if (devices.isError) return <Note tone="crit">{t('widget.error')}</Note>;
  if (devices.data.length === 0) return <Note>{t('widget.empty')}</Note>;
  const present = devices.data.filter(({ attrs }) => attrs.missing !== true).length;
  const online = devices.data.filter(({ attrs }) => attrs.online === true).length;
  const updates = devices.data.filter(({ attrs }) => attrs.updateAvailable === true).length;
  return (
    <Stack>
      <Note>
        {[
          t('devices.summary', { online, total: present }),
          updates > 0 ? t('devices.updates', { count: updates }) : null,
        ]
          .filter(Boolean)
          .join(' · ')}
      </Note>
      <List>
        {devices.data.toSorted(order).map((device) => (
          <DeviceRow key={device.id} device={device} t={t} locale={locale} />
        ))}
      </List>
    </Stack>
  );
}
