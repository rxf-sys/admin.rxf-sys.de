import { FieldGrid, Form, Note, SelectField, TextField } from '@rxf/ui';
import type { ConfigFormProps, PluginConfig } from '@rxf/web-sdk';
import { useEffect, useState } from 'react';
import * as z from 'zod/mini';
import { translator } from './i18n.ts';

interface FormState {
  host: string;
  security: 'starttls' | 'tls';
  port: string;
  username: string;
  password: string;
  from: string;
  to: string;
}

const PORTS = { starttls: '587', tls: '465' } as const;
const email = z.email().check(z.maxLength(254));

function fromConfig(value: PluginConfig | null): FormState {
  const text = (key: string) => (typeof value?.[key] === 'string' ? value[key] : '');
  return {
    host: text('host'),
    security: value?.security === 'tls' ? 'tls' : 'starttls',
    port: typeof value?.port === 'number' ? String(value.port) : PORTS.starttls,
    username: text('username'),
    // Secrets never come back from the server (ADR 0006); empty keeps the stored one.
    password: '',
    from: text('from'),
    to: Array.isArray(value?.to) ? value.to.join(', ') : '',
  };
}

const recipients = (to: string) =>
  to
    .split(/[,;\s]+/)
    .map((entry) => entry.trim())
    .filter(Boolean);

function toConfig(state: FormState): PluginConfig {
  return {
    host: state.host.trim().toLowerCase(),
    port: Number(state.port),
    security: state.security,
    ...(state.username.trim() ? { username: state.username.trim() } : {}),
    ...(state.password ? { password: state.password } : {}),
    from: state.from.trim(),
    to: recipients(state.to),
  };
}

type Errors = Partial<Record<keyof FormState, string>>;

/** `hadLogin`: the stored config has a user name, so it has a password, too. */
function validate(state: FormState, hadLogin: boolean, t: ReturnType<typeof translator>): Errors {
  const errors: Errors = {};
  if (!/^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/i.test(state.host.trim())) errors.host = t('form.errorHost');
  const port = Number(state.port);
  if (!/^\d+$/.test(state.port) || port < 1 || port > 65_535) errors.port = t('form.errorPort');
  if (state.username.trim() && !state.password && !hadLogin) errors.password = t('form.errorPassword');
  if (!email.safeParse(state.from.trim()).success) errors.from = t('form.errorFrom');
  const to = recipients(state.to);
  if (to.length < 1 || to.length > 10 || !to.every((entry) => email.safeParse(entry).success)) {
    errors.to = t('form.errorTo');
  }
  return errors;
}

export default function EmailConfigForm({ value, onChange, locale }: ConfigFormProps) {
  const t = translator(locale);
  const [state, setState] = useState(() => fromConfig(value));
  const [touched, setTouched] = useState<ReadonlySet<keyof FormState>>(new Set());
  const hadLogin = typeof value?.username === 'string';
  const errors = validate(state, hadLogin, t);
  const valid = Object.keys(errors).length === 0;

  useEffect(() => {
    onChange(toConfig(state), valid);
  }, [state, valid, onChange]);

  const field = (
    key: Exclude<keyof FormState, 'security'>,
    extra: { hint?: string; type?: string; inputMode?: 'numeric' } = {},
  ) => (
    <TextField
      {...extra}
      label={t(`form.${key}`)}
      value={state[key]}
      error={touched.has(key) ? errors[key] : undefined}
      autoComplete={key === 'password' ? 'new-password' : 'off'}
      onChange={(text) => setState((s) => ({ ...s, [key]: text }))}
      onBlur={() => setTouched((s) => new Set([...s, key]))}
    />
  );

  return (
    <Form>
      {field('host')}
      <FieldGrid>
        <SelectField
          label={t('form.security')}
          value={state.security}
          options={[
            ['starttls', t('form.security.starttls')],
            ['tls', t('form.security.tls')],
          ]}
          // A port someone chose on purpose stays.
          onChange={(security) =>
            setState((s) => ({ ...s, security, port: s.port === PORTS[s.security] ? PORTS[security] : s.port }))
          }
        />
        {field('port', { inputMode: 'numeric' })}
      </FieldGrid>
      {field('username', { hint: t('form.usernameHelp') })}
      {field('password', { type: 'password', hint: t(hadLogin ? 'form.keep' : 'form.passwordHelp') })}
      {field('from', { type: 'email' })}
      {field('to', { hint: t('form.toHelp') })}
      <Note>{t('form.test')}</Note>
    </Form>
  );
}
