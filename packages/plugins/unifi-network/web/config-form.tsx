import { FieldGrid, Form, Note, SelectField, TextField } from '@rxf/ui';
import type { ConfigFormProps, PluginConfig } from '@rxf/web-sdk';
import { useEffect, useState } from 'react';
import { translator } from './i18n.ts';

const HOSTNAME = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i;
const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;

type TlsMode = 'tofu' | 'system';

interface FormState {
  host: string;
  port: string;
  apiKey: string;
  site: string;
  tlsMode: TlsMode;
}

function fromConfig(value: PluginConfig | null): FormState {
  const str = (key: string) => (typeof value?.[key] === 'string' ? (value[key] as string) : '');
  return {
    host: str('host'),
    port: typeof value?.port === 'number' ? String(value.port) : '',
    // Secrets never come back from the server (ADR 0006); empty keeps the stored one.
    apiKey: '',
    site: str('site'),
    tlsMode: value?.tlsMode === 'system' ? 'system' : 'tofu',
  };
}

function toConfig(state: FormState): PluginConfig {
  return {
    host: state.host.trim(),
    ...(state.port.trim() ? { port: Number(state.port) } : {}),
    ...(state.apiKey.trim() ? { apiKey: state.apiKey.trim() } : {}),
    ...(state.site.trim() ? { site: state.site.trim() } : {}),
    tlsMode: state.tlsMode,
  };
}

type Errors = Partial<Record<keyof FormState, string>>;

/** Mirrors the server schema closely enough to guide; the server validates for real. */
function validate(state: FormState, isNew: boolean, t: ReturnType<typeof translator>): Errors {
  const errors: Errors = {};
  const host = state.host.trim();
  if (!(HOSTNAME.test(host) || IPV4.test(host) || (host.includes(':') && /^[0-9a-f:.]+$/i.test(host)))) {
    errors.host = t('form.errorHost');
  }
  const port = state.port.trim();
  if (port && !(/^\d+$/.test(port) && Number(port) >= 1 && Number(port) <= 65_535)) errors.port = t('form.errorPort');
  const key = state.apiKey.trim();
  if ((isNew || key) && (key.length < 10 || key.length > 200)) errors.apiKey = t('form.errorKey');
  return errors;
}

export default function UnifiConfigForm({ value, onChange, locale }: ConfigFormProps) {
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
  const field = (key: 'host' | 'port' | 'apiKey' | 'site', label: string, hint?: string) => (
    <TextField
      label={label}
      hint={hint}
      value={state[key]}
      error={touched ? errors[key] : undefined}
      type={key === 'apiKey' ? 'password' : key === 'port' ? 'number' : 'text'}
      autoComplete="off"
      onChange={(text) => set({ [key]: text })}
    />
  );

  return (
    <Form>
      <Note>{t('form.keyNote')}</Note>
      <FieldGrid>
        {field('host', t('form.host'), t('form.hostHelp'))}
        {field('port', t('form.port'))}
      </FieldGrid>
      {field('apiKey', t('form.apiKey'), value === null ? t('form.apiKeyHelp') : t('form.keep'))}
      {field('site', t('form.site'), t('form.siteHelp'))}
      <SelectField
        label={t('form.tls')}
        value={state.tlsMode}
        options={[
          ['tofu', t('form.tlsTofu')],
          ['system', t('form.tlsSystem')],
        ]}
        onChange={(tlsMode) => set({ tlsMode })}
      />
    </Form>
  );
}
