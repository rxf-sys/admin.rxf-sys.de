import { type InstanceSettings, instanceSettings, isTimeZone, queryKeys, retentionLimits } from '@rxf/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { getJson, sendJson } from '../api.ts';
import { t } from '../i18n.ts';
import { sessionKey } from '../session.ts';
import { errorText } from '../ui/errors.ts';
import { Field, FormError } from '../ui/Field.tsx';
import { useElevated } from '../ui/reauth.tsx';
import ui from '../ui/ui.module.css';
import styles from './app.module.css';

const tiers = ['raw', 'fiveMinutes', 'hourly'] as const;

function InstanceForm({ saved }: { saved: InstanceSettings }) {
  const elevated = useElevated();
  const queryClient = useQueryClient();
  const zoneId = useId();
  const [name, setName] = useState(saved.name);
  const [timeZone, setTimeZone] = useState(saved.timeZone ?? '');
  // Texts, so a field can be empty while someone types.
  const [days, setDays] = useState(() => ({
    raw: String(saved.retentionDays.raw),
    fiveMinutes: String(saved.retentionDays.fiveMinutes),
    hourly: String(saved.retentionDays.hourly),
  }));
  const next = instanceSettings.safeParse({
    name,
    timeZone: timeZone === '' ? null : timeZone,
    retentionDays: { raw: Number(days.raw), fiveMinutes: Number(days.fiveMinutes), hourly: Number(days.hourly) },
  });
  const save = useMutation({
    mutationFn: (settings: InstanceSettings) =>
      elevated(() => sendJson('PUT', '/api/settings', instanceSettings, settings)),
    onSuccess: async (stored) => {
      if (!stored) return;
      setName(stored.name);
      queryClient.setQueryData(queryKeys.settings, stored);
      // The shell takes name and time zone from the session.
      await queryClient.invalidateQueries({ queryKey: sessionKey });
    },
  });
  const zones = Intl.supportedValuesOf('timeZone');
  const shorter = next.success && tiers.some((tier) => next.data.retentionDays[tier] < saved.retentionDays[tier]);
  const edited = <T,>(set: (value: T) => void) => {
    return (value: T) => {
      save.reset();
      set(value);
    };
  };

  return (
    <form
      className={ui.form}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (next.success) save.mutate(next.data);
      }}
    >
      <Field
        label={t('instance.name')}
        hint={t('instance.nameHint')}
        value={name}
        maxLength={40}
        autoComplete="off"
        onChange={(event) => edited(setName)(event.target.value)}
      />
      <div className={ui.field}>
        <label className={ui.label} htmlFor={zoneId}>
          {t('instance.timeZone')}
        </label>
        <select
          id={zoneId}
          className={ui.input}
          value={timeZone}
          onChange={(event) => edited(setTimeZone)(event.target.value)}
        >
          <option value="">{t('instance.timeZoneDevice')}</option>
          {(timeZone === '' || zones.includes(timeZone) ? zones : [timeZone, ...zones]).map((zone) => (
            <option key={zone}>{zone}</option>
          ))}
        </select>
        {timeZone !== '' && !isTimeZone(timeZone) ? (
          <span className={ui.hint}>{t('instance.timeZoneUnknown')}</span>
        ) : null}
      </div>
      <fieldset className={styles.fieldset}>
        <legend className={ui.label}>{t('instance.retention')}</legend>
        <p className={ui.muted}>{t('instance.retentionIntro')}</p>
        <div className={styles.filters}>
          {tiers.map((tier) => (
            <Field
              key={tier}
              label={t(`instance.retention.${tier}`)}
              hint={t('instance.retentionRange', retentionLimits[tier])}
              type="number"
              inputMode="numeric"
              {...retentionLimits[tier]}
              value={days[tier]}
              onChange={(event) => edited(setDays)({ ...days, [tier]: event.target.value })}
            />
          ))}
        </div>
      </fieldset>
      {shorter ? <p className={ui.callout}>{t('instance.shorter')}</p> : null}
      <FormError message={save.isError ? errorText(save.error) : null} />
      {save.data ? (
        <p className={`${ui.callout} ${ui.ok}`} role="status">
          {t('instance.saved')}
        </p>
      ) : null}
      <div className={ui.actions}>
        <button type="submit" className={`${ui.btn} ${ui.primary}`} disabled={!next.success || save.isPending}>
          {t('instance.save')}
        </button>
      </div>
    </form>
  );
}

/** Settings of the whole instance (admins only): name, time zone and how long time series are kept. */
export function InstancePage() {
  const settings = useQuery({
    queryKey: queryKeys.settings,
    queryFn: () => getJson('/api/settings', instanceSettings),
  });
  return (
    <section className={ui.card} aria-labelledby="instance-title">
      <div className={ui.field}>
        <h2 id="instance-title" className={ui.cardTitle}>
          {t('instance.title')}
        </h2>
        <p className={ui.muted}>{t('instance.intro')}</p>
      </div>
      <FormError message={settings.isError ? errorText(settings.error) : null} />
      {settings.data ? <InstanceForm saved={settings.data} /> : null}
    </section>
  );
}
