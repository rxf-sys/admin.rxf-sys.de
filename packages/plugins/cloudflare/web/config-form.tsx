import { Form, Note, TextField } from '@rxf/ui';
import type { ConfigFormProps, PluginConfig } from '@rxf/web-sdk';
import { useEffect, useState } from 'react';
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
  const [state, setState] = useState(() => fromConfig(value));
  const [touched, setTouched] = useState(false);
  const errors = validate(state, value === null, t);
  const valid = Object.keys(errors).length === 0;

  useEffect(() => {
    onChange(toConfig(state), valid);
  }, [state, valid, onChange]);

  const field = (key: keyof FormState, hint?: string, type = 'text') => (
    <TextField
      label={t(`form.${key}`)}
      hint={hint}
      value={state[key]}
      error={touched ? errors[key] : undefined}
      type={type}
      autoComplete="off"
      onChange={(text) => {
        setTouched(true);
        setState((s) => ({ ...s, [key]: text }));
      }}
    />
  );

  return (
    <Form>
      <details>
        <summary>{t('form.guide')}</summary>
        <Note>{t('form.rights')}</Note>
      </details>
      {field('accountId', t('form.accountIdHelp'))}
      {field('apiToken', value === null ? undefined : t('form.keep'), 'password')}
      {field('actionToken', t(value === null ? 'form.actionTokenHelp' : 'form.actionTokenKeep'), 'password')}
      {field('certWarnDays', undefined, 'number')}
    </Form>
  );
}
