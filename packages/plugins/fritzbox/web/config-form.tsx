import type { ConfigFormProps, PluginConfig } from '@rxf/web-sdk';
import { useEffect, useId, useState } from 'react';
import styles from './fritz.module.css';
import { translator } from './i18n.ts';

const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;
const USERNAME = /^[ !#-9;-[\]-~]{1,64}$/;

type TlsMode = 'tofu' | 'off';

interface FormState {
  host: string;
  username: string;
  password: string;
  tlsMode: TlsMode;
}

function fromConfig(value: PluginConfig | null): FormState {
  const str = (key: string) => (typeof value?.[key] === 'string' ? (value[key] as string) : '');
  return {
    host: str('host'),
    username: str('username'),
    // Secrets never come back from the server (ADR 0006); empty keeps the stored one.
    password: '',
    tlsMode: value?.tlsMode === 'off' ? 'off' : 'tofu',
  };
}

function toConfig(state: FormState): PluginConfig {
  return {
    host: state.host.trim(),
    username: state.username.trim(),
    // Not trimmed: a space can be part of a password.
    ...(state.password ? { password: state.password } : {}),
    tlsMode: state.tlsMode,
  };
}

type Errors = Partial<Record<keyof FormState, string>>;

/** Mirrors the server schema closely enough to guide; the server validates for real. */
function validate(state: FormState, isNew: boolean, t: ReturnType<typeof translator>): Errors {
  const errors: Errors = {};
  const host = state.host.trim();
  if (!(IPV4.test(host) || (host.includes(':') && /^[0-9a-f:.]+$/i.test(host)))) errors.host = t('form.errorHost');
  if (!USERNAME.test(state.username.trim())) errors.username = t('form.errorUsername');
  if ((isNew || state.password) && state.password.length < 8) errors.password = t('form.errorPassword');
  return errors;
}

export default function FritzConfigForm({ value, onChange, locale }: ConfigFormProps) {
  const t = translator(locale);
  const id = useId();
  const [state, setState] = useState(() => fromConfig(value));
  const [touched, setTouched] = useState(false);
  const errors = validate(state, value === null, t);
  const valid = Object.keys(errors).length === 0;

  useEffect(() => {
    onChange(toConfig(state), valid);
  }, [state, valid, onChange]);

  const set = (patch: Partial<FormState>) => {
    setTouched(true);
    setState((s) => ({ ...s, ...patch }));
  };
  const field = (key: 'host' | 'username' | 'password', hint?: string) => {
    const error = touched ? errors[key] : undefined;
    const fieldId = `${id}-${key}`;
    return (
      <div className={styles.field}>
        <label className={styles.label} htmlFor={fieldId}>
          {t(`form.${key}`)}
        </label>
        <input
          id={fieldId}
          className={styles.input}
          type={key === 'password' ? 'password' : 'text'}
          autoComplete="off"
          spellCheck={false}
          value={state[key]}
          aria-invalid={error ? true : undefined}
          aria-describedby={hint || error ? `${fieldId}-note` : undefined}
          onChange={(event) => set({ [key]: event.target.value })}
        />
        {hint || error ? (
          <span id={`${fieldId}-note`} className={error ? styles.error : styles.help}>
            {error ?? hint}
          </span>
        ) : null}
      </div>
    );
  };

  return (
    <div className={styles.form}>
      <details>
        <summary>{t('form.guide')}</summary>
        <ol className={styles.steps}>
          <li>{t('form.step1')}</li>
          <li>{t('form.step2')}</li>
          <li>{t('form.step3')}</li>
          <li>{t('form.step4')}</li>
        </ol>
      </details>
      <p className={styles.help}>{t('form.note')}</p>
      {field('host', t('form.hostHelp'))}
      <div className={styles.grid}>
        {field('username')}
        {field('password', value === null ? undefined : t('form.keep'))}
      </div>
      <div className={styles.field}>
        <label className={styles.label} htmlFor={`${id}-tls`}>
          {t('form.tls')}
        </label>
        <select
          id={`${id}-tls`}
          className={styles.input}
          value={state.tlsMode}
          aria-describedby={state.tlsMode === 'off' ? `${id}-tls-note` : undefined}
          onChange={(event) => set({ tlsMode: event.target.value === 'off' ? 'off' : 'tofu' })}
        >
          <option value="tofu">{t('form.tlsTofu')}</option>
          <option value="off">{t('form.tlsOff')}</option>
        </select>
        {state.tlsMode === 'off' ? (
          <span id={`${id}-tls-note`} className={styles.help}>
            {t('form.tlsOffHelp')}
          </span>
        ) : null}
      </div>
    </div>
  );
}
