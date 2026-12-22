import type { ConfigFormProps, PluginConfig } from '@rxf/web-sdk';
import { useEffect, useId, useState } from 'react';
import styles from './docker.module.css';
import { translator } from './i18n.ts';

const HOSTNAME = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i;
const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;
const REF = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}(?:\/[A-Za-z0-9][A-Za-z0-9_.-]{0,127})?$/;
/** Mirrors DEFAULT_PROTECTED on the server; shown so the admin sees and can change the list. */
const DEFAULTS = ['socket-proxy', 'cloudflared', 'vaultwarden', 'rxf-admin-v2/server', 'rxf-admin-v2/web'];

interface FormState {
  host: string;
  port: string;
  includeStopped: boolean;
  stats: boolean;
  protectedText: string;
}

function fromConfig(value: PluginConfig | null): FormState {
  const list = Array.isArray(value?.protectedContainers) ? (value.protectedContainers as unknown[]) : DEFAULTS;
  return {
    host: typeof value?.host === 'string' ? value.host : '',
    port: typeof value?.port === 'number' ? String(value.port) : '',
    includeStopped: value?.includeStopped !== false,
    stats: value?.stats !== false,
    protectedText: list.filter((v): v is string => typeof v === 'string').join('\n'),
  };
}

const refsOf = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

function toConfig(state: FormState): PluginConfig {
  return {
    host: state.host.trim(),
    ...(state.port.trim() ? { port: Number(state.port) } : {}),
    includeStopped: state.includeStopped,
    stats: state.stats,
    protectedContainers: refsOf(state.protectedText),
  };
}

type Errors = Partial<Record<'host' | 'port' | 'protectedText', string>>;

/** Mirrors the server schema closely enough to guide; the server validates for real. */
function validate(state: FormState, t: ReturnType<typeof translator>): Errors {
  const errors: Errors = {};
  const host = state.host.trim();
  if (!(HOSTNAME.test(host) || IPV4.test(host) || (host.includes(':') && /^[0-9a-f:.]+$/i.test(host)))) {
    errors.host = t('form.errorHost');
  }
  const port = state.port.trim();
  if (port && !(/^\d+$/.test(port) && Number(port) >= 1 && Number(port) <= 65_535)) errors.port = t('form.errorPort');
  const bad = refsOf(state.protectedText).find((ref) => !REF.test(ref));
  if (bad) errors.protectedText = t('form.errorProtected', { value: bad.slice(0, 40) });
  return errors;
}

export default function DockerConfigForm({ value, onChange, locale }: ConfigFormProps) {
  const t = translator(locale);
  const id = useId();
  const [state, setState] = useState(() => fromConfig(value));
  const [touched, setTouched] = useState(false);
  const errors = validate(state, t);
  const valid = Object.keys(errors).length === 0;

  useEffect(() => {
    onChange(toConfig(state), valid);
  }, [state, valid, onChange]);

  const set = (patch: Partial<FormState>) => {
    setTouched(true);
    setState((s) => ({ ...s, ...patch }));
  };
  const note = (key: keyof Errors, hint?: string) => {
    const error = touched ? errors[key] : undefined;
    return hint || error ? (
      <span id={`${id}-${key}-note`} className={error ? styles.error : styles.help}>
        {error ?? hint}
      </span>
    ) : null;
  };
  const described = (key: keyof Errors, hint?: string) =>
    hint || (touched && errors[key]) ? `${id}-${key}-note` : undefined;

  return (
    <div className={styles.form}>
      <details>
        <summary>{t('form.guide')}</summary>
        <p className={styles.help}>{t('form.guideText')}</p>
      </details>
      <div className={styles.grid}>
        <div className={styles.field}>
          <label className={styles.label} htmlFor={`${id}-host`}>
            {t('form.host')}
          </label>
          <input
            id={`${id}-host`}
            className={styles.input}
            autoComplete="off"
            value={state.host}
            aria-invalid={touched && errors.host ? true : undefined}
            aria-describedby={described('host', t('form.hostHelp'))}
            onChange={(event) => set({ host: event.target.value })}
          />
          {note('host', t('form.hostHelp'))}
        </div>
        <div className={styles.field}>
          <label className={styles.label} htmlFor={`${id}-port`}>
            {t('form.port')}
          </label>
          <input
            id={`${id}-port`}
            className={styles.input}
            type="number"
            placeholder="2375"
            value={state.port}
            aria-invalid={touched && errors.port ? true : undefined}
            aria-describedby={described('port')}
            onChange={(event) => set({ port: event.target.value })}
          />
          {note('port')}
        </div>
      </div>
      <label className={styles.checkbox}>
        <input
          type="checkbox"
          checked={state.includeStopped}
          onChange={(event) => set({ includeStopped: event.target.checked })}
        />
        {t('form.includeStopped')}
      </label>
      <label className={styles.checkbox}>
        <input type="checkbox" checked={state.stats} onChange={(event) => set({ stats: event.target.checked })} />
        {t('form.stats')}
      </label>
      <div className={styles.field}>
        <label className={styles.label} htmlFor={`${id}-protected`}>
          {t('form.protected')}
        </label>
        <textarea
          id={`${id}-protected`}
          className={`${styles.input} ${styles.textarea}`}
          spellCheck={false}
          value={state.protectedText}
          aria-invalid={touched && errors.protectedText ? true : undefined}
          aria-describedby={described('protectedText', t('form.protectedHelp'))}
          onChange={(event) => set({ protectedText: event.target.value })}
        />
        {note('protectedText', t('form.protectedHelp'))}
      </div>
    </div>
  );
}
