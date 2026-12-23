import type { ConfigFormProps, PluginConfig } from '@rxf/web-sdk';
import { useEffect, useId, useState } from 'react';
import styles from './cf.module.css';
import { translator } from './i18n.ts';

interface FormState {
  accountId: string;
  apiToken: string;
  actionToken: string;
  certWarnDays: string;
}

function fromConfig(value: PluginConfig | null): FormState {
  return {
    accountId: typeof value?.accountId === 'string' ? value.accountId : '',
    // Secrets never come back from the server (ADR 0006); empty keeps the stored one.
    apiToken: '',
    actionToken: '',
    certWarnDays: typeof value?.certWarnDays === 'number' ? String(value.certWarnDays) : '',
  };
}

function toConfig(state: FormState): PluginConfig {
  return {
    accountId: state.accountId.trim().toLowerCase(),
    ...(state.apiToken.trim() ? { apiToken: state.apiToken.trim() } : {}),
    ...(state.actionToken.trim() ? { actionToken: state.actionToken.trim() } : {}),
    ...(state.certWarnDays.trim() ? { certWarnDays: Number(state.certWarnDays) } : {}),
  };
}

type Errors = Partial<Record<keyof FormState, string>>;

function validate(state: FormState, isNew: boolean, t: ReturnType<typeof translator>): Errors {
  const errors: Errors = {};
  if (!/^[0-9a-f]{32}$/i.test(state.accountId.trim())) errors.accountId = t('form.errorAccount');
  const token = state.apiToken.trim();
  if ((isNew || token) && token.length < 20) errors.apiToken = t('form.errorToken');
  const days = state.certWarnDays.trim();
  if (days && !(/^\d+$/.test(days) && Number(days) >= 1 && Number(days) <= 90))
    errors.certWarnDays = t('form.errorDays');
  return errors;
}

export default function CloudflareConfigForm({ value, onChange, locale }: ConfigFormProps) {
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
  const field = (
    key: keyof FormState,
    label: string,
    extra: { hint?: string; secret?: boolean; type?: string } = {},
  ) => {
    const error = touched ? errors[key] : undefined;
    const hint = extra.hint ?? (extra.secret && value !== null ? t('form.keep') : undefined);
    const fieldId = `${id}-${key}`;
    return (
      <div className={styles.field}>
        <label className={styles.label} htmlFor={fieldId}>
          {label}
        </label>
        <input
          id={fieldId}
          className={styles.input}
          type={extra.secret ? 'password' : (extra.type ?? 'text')}
          autoComplete="off"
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
        <p className={styles.help}>{t('form.rights')}</p>
      </details>
      {field('accountId', t('form.accountId'), { hint: t('form.accountIdHelp') })}
      {field('apiToken', t('form.apiToken'), { secret: true })}
      {field('actionToken', t('form.actionToken'), {
        secret: true,
        hint: t(value === null ? 'form.actionTokenHelp' : 'form.actionTokenKeep'),
      })}
      {field('certWarnDays', t('form.certWarnDays'), { type: 'number' })}
    </div>
  );
}
