import type { ConfigFormProps, Locale } from '@rxf/web-sdk';
import { useId, useState } from 'react';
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
  const id = useId();
  const [{ state, options }, setChoices] = useState<Choices>({ state: 'idle', options: [] });
  const [search, setSearch] = useState('');
  const [onlyChosen, setOnlyChosen] = useState(false);

  if (!loadOptions) {
    return (
      <fieldset className={styles.picker}>
        <legend className={styles.label}>{t('form.entities')}</legend>
        <p className={styles.help}>{t('form.saveFirst')}</p>
      </fieldset>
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
    <fieldset className={styles.picker}>
      <legend className={styles.label}>{t('form.entities')}</legend>
      <p className={styles.help}>{t('form.visible')}</p>
      {state === 'idle' || state === 'failed' ? (
        <button type="button" className={styles.button} onClick={load}>
          {t('form.load')}
        </button>
      ) : null}
      <div className={styles.filter}>
        <div className={styles.field}>
          <label className={styles.label} htmlFor={`${id}-search`}>
            {t('form.search')}
          </label>
          <input
            id={`${id}-search`}
            type="search"
            className={styles.input}
            autoComplete="off"
            spellCheck={false}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => {
              // Enter belongs to the search here and must not save the form.
              if (event.key === 'Enter') event.preventDefault();
            }}
          />
        </div>
        <label className={styles.check}>
          <input type="checkbox" checked={onlyChosen} onChange={(event) => setOnlyChosen(event.target.checked)} />
          {t('form.onlyChosen')}
        </label>
      </div>
      <p className={styles.help} role="status">
        {t('form.chosen', { count: chosen.length, max: MAX_ENTITIES })}
      </p>
      {state === 'loading' ? <p className={styles.help}>{t('form.loading')}</p> : null}
      {state === 'failed' ? <p className={styles.error}>{t('form.loadError')}</p> : null}
      {state === 'ready' && found.length === 0 && !canAdd ? <p className={styles.help}>{t('form.none')}</p> : null}
      {canAdd ? (
        <button type="button" className={styles.button} onClick={() => onChange([...chosen, wanted])}>
          {t('form.add', { id: wanted })}
        </button>
      ) : null}
      {found.length > 0 ? (
        <ul className={styles.options}>
          {found.slice(0, SHOWN).map(({ value, label }) => {
            const checked = chosen.includes(value);
            return (
              <li key={value}>
                <label className={styles.option}>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={full && !checked}
                    onChange={() => onChange(checked ? chosen.filter((other) => other !== value) : [...chosen, value])}
                  />
                  <span className={styles.name}>
                    <span className={styles.title}>{label}</span>
                    {label === value ? null : <span className={styles.sub}>{value}</span>}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      ) : null}
      {found.length > SHOWN ? <p className={styles.help}>{t('form.more', { count: found.length - SHOWN })}</p> : null}
    </fieldset>
  );
}
