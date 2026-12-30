import { FieldGrid, Form, SelectField, Steps, TextArea, TextField } from '@rxf/ui';
import type { ConfigFormProps, PluginConfig } from '@rxf/web-sdk';
import { useEffect, useState } from 'react';
import { translator } from './i18n.ts';

const HOSTNAME = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i;
const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;
const TOKEN_ID = /^[A-Za-z0-9._-]+@[A-Za-z0-9._-]+![A-Za-z0-9._-]+$/;

type TlsMode = 'tofu' | 'system' | 'ca';

interface FormState {
  host: string;
  port: string;
  tokenId: string;
  tokenSecret: string;
  tlsMode: TlsMode;
  caPem: string;
  overdueHours: string;
}

function fromConfig(value: PluginConfig | null): FormState {
  const str = (key: string) => (typeof value?.[key] === 'string' ? (value[key] as string) : '');
  const mode = value?.tlsMode;
  return {
    host: str('host'),
    port: typeof value?.port === 'number' ? String(value.port) : '',
    tokenId: str('tokenId'),
    // Secrets never come back from the server (ADR 0006); empty keeps the stored one.
    tokenSecret: '',
    tlsMode: mode === 'system' || mode === 'ca' ? mode : 'tofu',
    caPem: str('caPem'),
    overdueHours: typeof value?.overdueHours === 'number' ? String(value.overdueHours) : '',
  };
}

function toConfig(state: FormState): PluginConfig {
  return {
    host: state.host.trim(),
    ...(state.port.trim() ? { port: Number(state.port) } : {}),
    tokenId: state.tokenId.trim(),
    ...(state.tokenSecret.trim() ? { tokenSecret: state.tokenSecret.trim() } : {}),
    tlsMode: state.tlsMode,
    ...(state.tlsMode === 'ca' ? { caPem: state.caPem.trim() } : {}),
    ...(state.overdueHours.trim() ? { overdueHours: Number(state.overdueHours) } : {}),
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
  if (!TOKEN_ID.test(state.tokenId.trim())) errors.tokenId = t('form.errorTokenId');
  if (isNew && !state.tokenSecret.trim()) errors.tokenSecret = t('form.errorSecret');
  if (state.tlsMode === 'ca' && !state.caPem.includes('BEGIN CERTIFICATE')) errors.caPem = t('form.errorCa');
  const hours = state.overdueHours.trim();
  if (hours && !(/^\d+$/.test(hours) && Number(hours) >= 1 && Number(hours) <= 2000)) {
    errors.overdueHours = t('form.errorHours');
  }
  return errors;
}

export default function PbsConfigForm({ value, onChange, locale }: ConfigFormProps) {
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
  const error = (key: keyof FormState) => (touched ? errors[key] : undefined);

  return (
    <Form>
      <details>
        <summary>{t('form.guide')}</summary>
        <Steps>
          <li>
            <code>{t('form.step1')}</code>
          </li>
          <li>
            <code>{t('form.step2')}</code>
          </li>
          <li>{t('form.step3')}</li>
        </Steps>
      </details>
      <FieldGrid>
        <TextField
          label={t('form.host')}
          hint={t('form.hostHelp')}
          value={state.host}
          error={error('host')}
          placeholder="192.168.2.20"
          onChange={(host) => set({ host })}
        />
        <TextField
          label={t('form.port')}
          value={state.port}
          error={error('port')}
          placeholder="8007"
          type="number"
          onChange={(port) => set({ port })}
        />
        <TextField
          label={t('form.tokenId')}
          hint={t('form.tokenIdHelp')}
          value={state.tokenId}
          error={error('tokenId')}
          onChange={(tokenId) => set({ tokenId })}
        />
        <TextField
          label={t('form.tokenSecret')}
          hint={value === null ? undefined : t('form.tokenSecretKeep')}
          value={state.tokenSecret}
          error={error('tokenSecret')}
          type="password"
          autoComplete="off"
          onChange={(tokenSecret) => set({ tokenSecret })}
        />
      </FieldGrid>
      <SelectField
        label={t('form.tls')}
        value={state.tlsMode}
        options={[
          ['tofu', t('form.tlsTofu')],
          ['system', t('form.tlsSystem')],
          ['ca', t('form.tlsCa')],
        ]}
        onChange={(tlsMode) => set({ tlsMode })}
      />
      {state.tlsMode === 'ca' ? (
        <TextArea
          label={t('form.caPem')}
          hint={t('form.caPemHelp')}
          value={state.caPem}
          error={error('caPem')}
          onChange={(caPem) => set({ caPem })}
        />
      ) : null}
      <TextField
        label={t('form.overdueHours')}
        hint={t('form.overdueHoursHelp')}
        value={state.overdueHours}
        error={error('overdueHours')}
        placeholder="26"
        type="number"
        onChange={(overdueHours) => set({ overdueHours })}
      />
    </Form>
  );
}
