import type { ConfigFormProps, PluginConfig } from '@rxf/web-sdk';
import { useEffect, useId, useState } from 'react';
import { translator } from './i18n.ts';
import styles from './pbs.module.css';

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
  const error = (key: keyof FormState) => (touched ? errors[key] : undefined);

  return (
    <div className={styles.form}>
      <details>
        <summary>{t('form.guide')}</summary>
        <ol className={styles.steps}>
          <li>
            <code>{t('form.step1')}</code>
          </li>
          <li>
            <code>{t('form.step2')}</code>
          </li>
          <li>{t('form.step3')}</li>
        </ol>
      </details>
      <div className={styles.grid}>
        <TextField
          id={`${id}-host`}
          label={t('form.host')}
          hint={t('form.hostHelp')}
          value={state.host}
          error={error('host')}
          placeholder="192.168.2.20"
          onChange={(host) => set({ host })}
        />
        <TextField
          id={`${id}-port`}
          label={t('form.port')}
          value={state.port}
          error={error('port')}
          placeholder="8007"
          type="number"
          onChange={(port) => set({ port })}
        />
        <TextField
          id={`${id}-token`}
          label={t('form.tokenId')}
          hint={t('form.tokenIdHelp')}
          value={state.tokenId}
          error={error('tokenId')}
          onChange={(tokenId) => set({ tokenId })}
        />
        <TextField
          id={`${id}-secret`}
          label={t('form.tokenSecret')}
          {...(value === null ? {} : { hint: t('form.tokenSecretKeep') })}
          value={state.tokenSecret}
          error={error('tokenSecret')}
          type="password"
          autoComplete="off"
          onChange={(tokenSecret) => set({ tokenSecret })}
        />
      </div>
      <div className={styles.field}>
        <label className={styles.label} htmlFor={`${id}-tls`}>
          {t('form.tls')}
        </label>
        <select
          id={`${id}-tls`}
          className={styles.input}
          value={state.tlsMode}
          onChange={(event) => set({ tlsMode: event.target.value as TlsMode })}
        >
          <option value="tofu">{t('form.tlsTofu')}</option>
          <option value="system">{t('form.tlsSystem')}</option>
          <option value="ca">{t('form.tlsCa')}</option>
        </select>
      </div>
      {state.tlsMode === 'ca' ? (
        <div className={styles.field}>
          <label className={styles.label} htmlFor={`${id}-ca`}>
            {t('form.caPem')}
          </label>
          <textarea
            id={`${id}-ca`}
            className={`${styles.input} ${styles.textarea}`}
            value={state.caPem}
            spellCheck={false}
            aria-invalid={error('caPem') ? true : undefined}
            aria-describedby={`${id}-ca-hint`}
            onChange={(event) => set({ caPem: event.target.value })}
          />
          <span id={`${id}-ca-hint`} className={styles.help}>
            {error('caPem') ?? t('form.caPemHelp')}
          </span>
        </div>
      ) : null}
      <TextField
        id={`${id}-hours`}
        label={t('form.overdueHours')}
        hint={t('form.overdueHoursHelp')}
        value={state.overdueHours}
        error={error('overdueHours')}
        placeholder="26"
        type="number"
        onChange={(overdueHours) => set({ overdueHours })}
      />
    </div>
  );
}

function TextField(props: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  error?: string | undefined;
  hint?: string;
  type?: string;
  placeholder?: string;
  autoComplete?: string;
}) {
  const described = [props.hint ? `${props.id}-hint` : '', props.error ? `${props.id}-error` : '']
    .filter(Boolean)
    .join(' ');
  return (
    <div className={styles.field}>
      <label className={styles.label} htmlFor={props.id}>
        {props.label}
      </label>
      <input
        id={props.id}
        className={styles.input}
        type={props.type ?? 'text'}
        value={props.value}
        placeholder={props.placeholder}
        autoComplete={props.autoComplete}
        aria-invalid={props.error ? true : undefined}
        aria-describedby={described || undefined}
        onChange={(event) => props.onChange(event.target.value)}
      />
      {props.hint ? (
        <span id={`${props.id}-hint`} className={styles.help}>
          {props.hint}
        </span>
      ) : null}
      {props.error ? (
        <span id={`${props.id}-error`} className={styles.error}>
          {props.error}
        </span>
      ) : null}
    </div>
  );
}
