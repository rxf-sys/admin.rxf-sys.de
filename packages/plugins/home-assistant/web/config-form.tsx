import { Form, Note, Steps, TextField } from '@rxf/ui';
import type { ConfigFormProps, PluginConfig } from '@rxf/web-sdk';
import { useEffect, useState } from 'react';
import { EntityPicker } from './entity-picker.tsx';
import { translator } from './i18n.ts';

interface FormState {
  url: string;
  token: string;
  entities: string[];
}

function fromConfig(value: PluginConfig | null): FormState {
  return {
    url: typeof value?.url === 'string' ? value.url : '',
    // Secrets never come back from the server (ADR 0006); empty keeps the stored one.
    token: '',
    entities: Array.isArray(value?.entities) ? value.entities.filter((id) => typeof id === 'string') : [],
  };
}

function toConfig(state: FormState): PluginConfig {
  return {
    url: state.url.trim().replace(/\/$/, ''),
    ...(state.token.trim() ? { token: state.token.trim() } : {}),
    entities: state.entities,
  };
}

type Errors = Partial<Record<'url' | 'token', string>>;

/** Mirrors the server schema closely enough to guide; the server validates for real. */
function validate(state: FormState, isNew: boolean, t: ReturnType<typeof translator>): Errors {
  const errors: Errors = {};
  if (!/^https?:\/\/[^\s/?#@]+\/?$/i.test(state.url.trim()) || !URL.canParse(state.url.trim())) {
    errors.url = t('form.errorUrl');
  }
  const token = state.token.trim();
  if ((isNew || token) && !/^[\w.-]{20,1000}$/.test(token)) errors.token = t('form.errorToken');
  return errors;
}

export default function HomeAssistantConfigForm({ value, onChange, locale, loadOptions }: ConfigFormProps) {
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
  const field = (key: 'url' | 'token', hint?: string) => (
    <TextField
      label={t(`form.${key}`)}
      hint={hint}
      value={state[key]}
      error={touched ? errors[key] : undefined}
      type={key === 'token' ? 'password' : 'text'}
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
        </Steps>
      </details>
      <Note>{t('form.note')}</Note>
      {field('url', /^http:/i.test(state.url.trim()) ? t('form.httpHint') : t('form.urlHelp'))}
      {field('token', value === null ? undefined : t('form.keep'))}
      <EntityPicker
        chosen={state.entities}
        onChange={(entities) => set({ entities })}
        locale={locale}
        {...(loadOptions ? { loadOptions } : {})}
      />
    </Form>
  );
}
