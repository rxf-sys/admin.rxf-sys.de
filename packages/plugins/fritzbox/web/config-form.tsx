import { FieldGrid, Form, Note, SelectField, Steps, TextField } from '@rxf/ui';
import type { ConfigFormProps, PluginConfig } from '@rxf/web-sdk';
import { useEffect, useState } from 'react';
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
  const field = (key: 'host' | 'username' | 'password', hint?: string) => (
    <TextField
      label={t(`form.${key}`)}
      hint={hint}
      value={state[key]}
      error={touched ? errors[key] : undefined}
      type={key === 'password' ? 'password' : 'text'}
      autoComplete="off"
      spellCheck={false}
      onChange={(text) => set({ [key]: text })}
    />
  );

  return (
    <Form>
      <details>
        <summary>{t('form.guide')}</summary>
        <Steps>
          <li>{t('form.step1')}</li>
          <li>{t('form.step2')}</li>
          <li>{t('form.step3')}</li>
          <li>{t('form.step4')}</li>
        </Steps>
      </details>
      <Note>{t('form.note')}</Note>
      {field('host', t('form.hostHelp'))}
      <FieldGrid>
        {field('username')}
        {field('password', value === null ? undefined : t('form.keep'))}
      </FieldGrid>
      <SelectField
        label={t('form.tls')}
        hint={state.tlsMode === 'off' ? t('form.tlsOffHelp') : undefined}
        value={state.tlsMode}
        options={[
          ['tofu', t('form.tlsTofu')],
          ['off', t('form.tlsOff')],
        ]}
        onChange={(tlsMode) => set({ tlsMode })}
      />
    </Form>
  );
}
