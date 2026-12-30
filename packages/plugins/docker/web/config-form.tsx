import { Checkbox, FieldGrid, Form, Note, TextArea, TextField } from '@rxf/ui';
import type { ConfigFormProps, PluginConfig } from '@rxf/web-sdk';
import { useEffect, useState } from 'react';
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
  const error = (key: keyof Errors) => (touched ? errors[key] : undefined);

  return (
    <Form>
      <details>
        <summary>{t('form.guide')}</summary>
        <Note>{t('form.guideText')}</Note>
      </details>
      <FieldGrid>
        <TextField
          label={t('form.host')}
          hint={t('form.hostHelp')}
          value={state.host}
          error={error('host')}
          autoComplete="off"
          onChange={(host) => set({ host })}
        />
        <TextField
          label={t('form.port')}
          value={state.port}
          error={error('port')}
          type="number"
          placeholder="2375"
          onChange={(port) => set({ port })}
        />
      </FieldGrid>
      <Checkbox
        label={t('form.includeStopped')}
        checked={state.includeStopped}
        onChange={(includeStopped) => set({ includeStopped })}
      />
      <Checkbox label={t('form.stats')} checked={state.stats} onChange={(stats) => set({ stats })} />
      <TextArea
        label={t('form.protected')}
        hint={t('form.protectedHelp')}
        value={state.protectedText}
        error={error('protectedText')}
        onChange={(protectedText) => set({ protectedText })}
      />
    </Form>
  );
}
