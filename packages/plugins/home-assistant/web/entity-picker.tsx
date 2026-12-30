import { Button, Checkbox, FieldSet, Note, TextField } from '@rxf/ui';
import type { ConfigFormProps, Locale } from '@rxf/web-sdk';
import { useState } from 'react';
import styles from './ha.module.css';
import { translator } from './i18n.ts';

const MAX_ENTITIES = 200;
const SHOWN = 100;
/** As on the server (server/config.ts). */
const ENTITY_ID = /^(?!_)(?![a-z0-9_]*__[a-z0-9_]*\.)[a-z0-9_]+(?<!_)\.(?!_)[a-z0-9_]+(?<!_)$/;

type Option = { value: string; label: string };
interface Choices {
  state: 'idle' | 'loading' | 'ready' | 'failed';
  options: Option[];
}

/** A searchable list of what Home Assistant offers. An id that is not in it can be added by typing it. */
export function EntityPicker({
  chosen,
  onChange,
  locale,
  loadOptions,
}: {
  chosen: readonly string[];
  onChange: (chosen: string[]) => void;
  locale: Locale;
  loadOptions?: NonNullable<ConfigFormProps['loadOptions']>;
}) {
  const t = translator(locale);
  const [{ state, options }, setChoices] = useState<Choices>({ state: 'idle', options: [] });
  const [search, setSearch] = useState('');
  const [onlyChosen, setOnlyChosen] = useState(false);

  if (!loadOptions) {
    return (
      <FieldSet legend={t('form.entities')}>
        <Note>{t('form.saveFirst')}</Note>
      </FieldSet>
    );
  }

  // Only on request: with a wrong token each attempt is a failed sign-in in Home Assistant.
  const load = () => {
    setChoices({ state: 'loading', options: [] });
    loadOptions('entities').then(
      (loaded) => setChoices({ state: 'ready', options: loaded }),
      () => setChoices({ state: 'failed', options: [] }),
    );
  };

  const listed = new Set(options.map((option) => option.value));
  // Chosen earlier, but renamed or deleted since, or the list did not load: still there to be taken off.
  const all = [...chosen.filter((value) => !listed.has(value)).map((value) => ({ value, label: value })), ...options];
  const wanted = search.trim().toLowerCase();
  const found = all.filter(
    ({ value, label }) =>
      (!onlyChosen || chosen.includes(value)) && (value.includes(wanted) || label.toLowerCase().includes(wanted)),
  );
  const full = chosen.length >= MAX_ENTITIES;
  const canAdd = ENTITY_ID.test(wanted) && !all.some(({ value }) => value === wanted) && state !== 'loading' && !full;

  return (
    <FieldSet legend={t('form.entities')}>
      <Note>{t('form.visible')}</Note>
      {state === 'idle' || state === 'failed' ? <Button onClick={load}>{t('form.load')}</Button> : null}
      <div className={styles.filter}>
        <div className={styles.search}>
          <TextField
            label={t('form.search')}
            type="search"
            autoComplete="off"
            spellCheck={false}
            value={search}
            onChange={setSearch}
            onKeyDown={(event) => {
              // Enter belongs to the search here and must not save the form.
              if (event.key === 'Enter') event.preventDefault();
            }}
          />
        </div>
        <div className={styles.only}>
          <Checkbox label={t('form.onlyChosen')} checked={onlyChosen} onChange={setOnlyChosen} />
        </div>
      </div>
      <Note role="status">{t('form.chosen', { count: chosen.length, max: MAX_ENTITIES })}</Note>
      {state === 'loading' ? <Note>{t('form.loading')}</Note> : null}
      {state === 'failed' ? <Note tone="crit">{t('form.loadError')}</Note> : null}
      {state === 'ready' && found.length === 0 && !canAdd ? <Note>{t('form.none')}</Note> : null}
      {canAdd ? <Button onClick={() => onChange([...chosen, wanted])}>{t('form.add', { id: wanted })}</Button> : null}
      {found.length > 0 ? (
        <ul className={styles.options}>
          {found.slice(0, SHOWN).map(({ value, label }) => {
            const checked = chosen.includes(value);
            return (
              <li key={value}>
                <Checkbox
                  label={label}
                  hint={label === value ? undefined : value}
                  checked={checked}
                  disabled={full && !checked}
                  onChange={() => onChange(checked ? chosen.filter((other) => other !== value) : [...chosen, value])}
                />
              </li>
            );
          })}
        </ul>
      ) : null}
      {found.length > SHOWN ? <Note>{t('form.more', { count: found.length - SHOWN })}</Note> : null}
    </FieldSet>
  );
}
