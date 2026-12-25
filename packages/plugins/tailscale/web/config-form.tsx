import type { ConfigFormProps, PluginConfig } from '@rxf/web-sdk';
import { useEffect, useId, useState } from 'react';
import { translator } from './i18n.ts';
import styles from './ts.module.css';

interface FormState {
  clientId: string;
  clientSecret: string;
  watched: string;
}

const REF = /^(?:tag:)?[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/;

const refsOf = (text: string) => [
  ...new Set(
    text
      .split(/[\n,]/)
      .map((line) => line.trim())
      .filter(Boolean),
  ),
];

function fromConfig(value: PluginConfig | null): FormState {
  const watched = Array.isArray(value?.watched) ? (value.watched as unknown[]) : [];
  return {
    clientId: typeof value?.clientId === 'string' ? value.clientId : '',
    // Secrets never come back from the server (ADR 0006); empty keeps the stored one.
    clientSecret: '',
    watched: watched.filter((entry) => typeof entry === 'string').join('\n'),
  };
}

function toConfig(state: FormState): PluginConfig {
  const secret = state.clientSecret.trim();
  return {
    clientId: state.clientId.trim(),
    ...(secret ? { clientSecret: secret } : {}),
    watched: refsOf(state.watched),
  };
}

type Errors = Partial<Record<keyof FormState, string>>;

function validate(state: FormState, isNew: boolean, t: ReturnType<typeof translator>): Errors {
  const errors: Errors = {};
  if (!/^[A-Za-z0-9_-]{5,100}$/.test(state.clientId.trim())) errors.clientId = t('form.errorId');
  const secret = state.clientSecret.trim();
  if ((isNew || secret) && secret.length < 20) errors.clientSecret = t('form.errorSecret');
  const bad = refsOf(state.watched).find((ref) => !REF.test(ref));
  if (bad) errors.watched = t('form.errorWatched', { value: bad.slice(0, 40) });
  return errors;
}

export default function TailscaleConfigForm({ value, onChange, locale }: ConfigFormProps) {
  const t = translator(locale);
  const id = useId();
  const [state, setState] = useState(() => fromConfig(value));
  const [touched, setTouched] = useState(false);
  const errors = validate(state, value === null, t);
  const valid = Object.keys(errors).length === 0;

  useEffect(() => {
    onChange(toConfig(state), valid);
  }, [state, valid, onChange]);

  const field = (key: keyof FormState, label: string, hint?: string) => {
    const error = touched ? errors[key] : undefined;
    const fieldId = `${id}-${key}`;
    const shared = {
      id: fieldId,
      value: state[key],
      spellCheck: false,
      'aria-invalid': error ? true : undefined,
      'aria-describedby': hint || error ? `${fieldId}-note` : undefined,
      onChange: (event: { target: { value: string } }) => {
        const next = event.target.value;
        setTouched(true);
        setState((s) => ({ ...s, [key]: next }));
      },
    };
    return (
      <div className={styles.field}>
        <label className={styles.label} htmlFor={fieldId}>
          {label}
        </label>
        {key === 'watched' ? (
          <textarea className={`${styles.input} ${styles.textarea}`} {...shared} />
        ) : (
          <input
            className={styles.input}
            type={key === 'clientSecret' ? 'password' : 'text'}
            autoComplete="off"
            {...shared}
          />
        )}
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
      {field('clientId', t('form.clientId'))}
      {field('clientSecret', t('form.clientSecret'), value === null ? undefined : t('form.keep'))}
      {field('watched', t('form.watched'), t('form.watchedHelp'))}
    </div>
  );
}
