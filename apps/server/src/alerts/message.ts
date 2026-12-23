import type { AlertEventResponse } from '@rxf/contracts';
import { coreDe, createTranslator } from '@rxf/i18n';
import type { ChannelMessage } from '@rxf/sdk';

/** German is the only language until the language setting arrives, like in the web app. */
const LOCALE = 'de-DE';
const t = createTranslator(coreDe, LOCALE);
/** More does not help anybody during a large outage; the dashboard has the rest. */
const MAX_LINES = 50;

type Event = Pick<
  AlertEventResponse,
  'ts' | 'type' | 'ruleName' | 'ruleOrigin' | 'severity' | 'instanceName' | 'targetName'
>;

export interface MessageFrame {
  /** Name of this instance; tells several dashboards apart. */
  name: string;
  timeZone: string | null;
  publicOrigin: string;
}

const MAX_NAME = 80;

/**
 * Names come from devices, and whoever may name a guest must not write our mails: one line, no characters that
 * hide or reorder text, a sensible length, and no address that a mail program turns into a link.
 */
function clean(text: string): string {
  const line = text
    .replace(/[\p{C}\p{Zl}\p{Zp}]+/gu, ' ')
    .replaceAll('://', ': //')
    .trim();
  return line.length > MAX_NAME ? `${line.slice(0, MAX_NAME - 1)}…` : line;
}

function ruleLabel({ ruleName, ruleOrigin }: Event): string {
  if (ruleName !== null) return clean(ruleName);
  const key = `alerts.rule.${ruleOrigin}`;
  return Object.hasOwn(coreDe, key) ? t(key as keyof typeof coreDe) : ruleOrigin;
}

const stateLabel = ({ type, severity }: Event) =>
  t(type === 'resolved' ? 'alerts.event.resolved' : `alerts.severity.${severity}`);

/** One message for everything that is waiting, so an outage of many targets does not send as many mails. */
export function alertMessage(events: readonly Event[], { name, timeZone, publicOrigin }: MessageFrame): ChannelMessage {
  // The reader's time zone is unknown here, so the time always names its own.
  const time = new Intl.DateTimeFormat(LOCALE, {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZoneName: 'short',
    ...(timeZone ? { timeZone } : {}),
  });
  const lines = events.slice(0, MAX_LINES).map((event) =>
    // An alert about the integration itself would name it twice.
    t(event.targetName === event.instanceName ? 'notify.lineInstance' : 'notify.line', {
      time: time.format(event.ts),
      state: stateLabel(event),
      target: clean(event.targetName),
      rule: ruleLabel(event),
      instance: clean(event.instanceName),
    }),
  );
  if (events.length > MAX_LINES) lines.push(t('notify.more', { count: events.length - MAX_LINES }));
  const [first] = events;
  const resolved = events.filter((event) => event.type === 'resolved').length;
  const title =
    first && events.length === 1
      ? t('notify.one', { state: stateLabel(first), target: clean(first.targetName), rule: ruleLabel(first) })
      : t('notify.many', { fired: events.length - resolved, resolved });
  return {
    title: `[${clean(name)}] ${title}`,
    text: `${lines.join('\n')}\n\n${t('notify.link', { url: `${publicOrigin}/alerts` })}\n`,
  };
}

export function testMessage({ name, publicOrigin }: MessageFrame): ChannelMessage {
  return {
    title: `[${clean(name)}] ${t('notify.testTitle')}`,
    text: `${t('notify.testText')}\n\n${t('notify.link', { url: `${publicOrigin}/alerts` })}\n`,
  };
}
