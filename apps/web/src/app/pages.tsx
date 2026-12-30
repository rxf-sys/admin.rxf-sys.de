import { backupCodesResponse, passkeyListResponse, sessionListResponse } from '@rxf/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import * as z from 'zod/mini';
import { getJson, okResponse, sendJson } from '../api.ts';
import { currentLocale, formatDateTime, storeLocale, t } from '../i18n.ts';
import { passkeysSupported, registerPasskey } from '../passkeys.ts';
import { useSession } from '../session.ts';
import { BackupCodes } from '../ui/BackupCodes.tsx';
import { errorText } from '../ui/errors.ts';
import { Field, FormError, PasswordField } from '../ui/Field.tsx';
import { useElevated } from '../ui/reauth.tsx';
import ui from '../ui/ui.module.css';
import { describeAgent } from './agent.ts';
import styles from './app.module.css';

const revokedResponse = z.object({ revoked: z.number() });

function SessionList() {
  const queryClient = useQueryClient();
  const sessions = useQuery({
    queryKey: ['sessions'],
    queryFn: () => getJson('/api/auth/sessions', sessionListResponse),
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['sessions'] });
  const revoke = useMutation({
    mutationFn: (id: string) => sendJson('DELETE', `/api/auth/sessions/${id}`, okResponse),
    onSettled: refresh,
  });
  const revokeOthers = useMutation({
    mutationFn: () => sendJson('POST', '/api/auth/sessions/revoke-others', revokedResponse),
    onSettled: refresh,
  });
  const failure = revoke.error ?? revokeOthers.error;

  return (
    <section className={ui.card} aria-labelledby="sessions-title">
      <div className={ui.field}>
        <h2 id="sessions-title" className={ui.cardTitle}>
          {t('security.sessions')}
        </h2>
        <p className={ui.muted}>{t('security.sessionsIntro')}</p>
      </div>
      <FormError message={failure ? errorText(failure) : null} />
      {revokeOthers.isSuccess ? (
        <p className={`${ui.callout} ${ui.ok}`} role="status">
          {t('security.othersRevoked', { count: revokeOthers.data.revoked })}
        </p>
      ) : null}
      {sessions.data ? (
        <ul className={styles.list}>
          {sessions.data.sessions.map((session) => {
            const device = session.userAgent ? describeAgent(session.userAgent) : t('security.unknownDevice');
            return (
              <li key={session.id} className={styles.row}>
                <div className={styles.rowMain}>
                  <span className={styles.rowTitle}>
                    {device}
                    {session.current ? <span className={styles.badge}>{t('security.current')}</span> : null}
                  </span>
                  <span className={styles.rowMeta}>
                    {session.ip ?? t('security.unknownIp')} ·{' '}
                    {t('security.lastSeen', { time: formatDateTime(session.lastSeenAt) })}
                  </span>
                </div>
                {session.current ? null : (
                  <button
                    type="button"
                    className={`${ui.btn} ${ui.outline} ${ui.small}`}
                    aria-label={t('security.revokeNamed', { device })}
                    disabled={revoke.isPending}
                    onClick={() => revoke.mutate(session.id)}
                  >
                    {t('security.revoke')}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className={ui.muted} role="status">
          {sessions.isError ? errorText(sessions.error) : t('app.loading')}
        </p>
      )}
      {sessions.data && sessions.data.sessions.length > 1 ? (
        <div className={ui.actions}>
          <button
            type="button"
            className={`${ui.btn} ${ui.outline}`}
            disabled={revokeOthers.isPending}
            onClick={() => revokeOthers.mutate()}
          >
            {t('security.revokeOthers')}
          </button>
        </div>
      ) : null}
    </section>
  );
}

function ChangePassword() {
  const elevated = useElevated();
  const [password, setPassword] = useState('');
  const change = useMutation({
    gcTime: 0,
    mutationFn: () => elevated(() => sendJson('POST', '/api/auth/password', okResponse, { password })),
    onSuccess: (result) => {
      if (result) setPassword('');
    },
  });
  return (
    <section className={ui.card} aria-labelledby="password-title">
      <div className={ui.field}>
        <h2 id="password-title" className={ui.cardTitle}>
          {t('security.password')}
        </h2>
        <p className={ui.muted}>{t('security.passwordIntro')}</p>
      </div>
      <FormError message={change.isError ? errorText(change.error) : null} />
      {change.data ? (
        <p className={`${ui.callout} ${ui.ok}`} role="status">
          {t('security.passwordChanged')}
        </p>
      ) : null}
      <form
        className={ui.form}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          change.mutate();
        }}
      >
        <PasswordField
          label={t('security.passwordNew')}
          hint={t('security.passwordHint')}
          value={password}
          autoComplete="new-password"
          onChange={(event) => setPassword(event.target.value)}
        />
        <div className={ui.actions}>
          <button type="submit" className={`${ui.btn} ${ui.outline}`} disabled={change.isPending || password === ''}>
            {t('security.passwordSubmit')}
          </button>
        </div>
      </form>
    </section>
  );
}

function BackupCodeRenewal() {
  const elevated = useElevated();
  const [codes, setCodes] = useState<string[] | null>(null);
  const renew = useMutation({
    // The answer holds the new codes; they must not linger in the mutation cache.
    gcTime: 0,
    mutationFn: () => elevated(() => sendJson('POST', '/api/auth/backup-codes', backupCodesResponse)),
    onSuccess: (result) => {
      if (result) setCodes(result.backupCodes);
    },
  });
  return (
    <section className={ui.card} aria-labelledby="backup-title">
      <div className={ui.field}>
        <h2 id="backup-title" className={ui.cardTitle}>
          {t('security.backupTitle')}
        </h2>
        <p className={ui.muted}>{codes ? t('enrol.backupIntro') : t('security.backupIntro')}</p>
      </div>
      <FormError message={renew.isError ? errorText(renew.error) : null} />
      {codes ? <BackupCodes codes={codes} /> : null}
      <div className={ui.actions}>
        <button
          type="button"
          className={`${ui.btn} ${ui.outline}`}
          disabled={renew.isPending}
          onClick={() => renew.mutate()}
        >
          {t('security.backupRenew')}
        </button>
      </div>
    </section>
  );
}

function Passkeys() {
  const queryClient = useQueryClient();
  const elevated = useElevated();
  const [name, setName] = useState(() => describeAgent(navigator.userAgent));
  const [codes, setCodes] = useState<string[] | null>(null);
  const list = useQuery({ queryKey: ['passkeys'], queryFn: () => getJson('/api/auth/passkeys', passkeyListResponse) });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['passkeys'] });
  const add = useMutation({
    // With the first passkey come backup codes; they must not linger in the mutation cache either.
    gcTime: 0,
    mutationFn: () => elevated(() => registerPasskey(name.trim())),
    onSuccess: (result) => {
      if (result?.backupCodes) setCodes(result.backupCodes);
    },
    onSettled: refresh,
  });
  const remove = useMutation({
    mutationFn: (id: string) => elevated(() => sendJson('DELETE', `/api/auth/passkeys/${id}`, okResponse)),
    onSettled: refresh,
  });
  const failure = add.error ?? remove.error;

  return (
    <section className={ui.card} aria-labelledby="passkeys-title">
      <div className={ui.field}>
        <h2 id="passkeys-title" className={ui.cardTitle}>
          {t('security.passkeys')}
        </h2>
        <p className={ui.muted}>{t('security.passkeysIntro')}</p>
      </div>
      <FormError message={failure ? errorText(failure) : null} />
      {codes ? <BackupCodes codes={codes} /> : null}
      {list.data && list.data.passkeys.length === 0 ? <p className={ui.muted}>{t('security.passkeyNone')}</p> : null}
      {list.data && list.data.passkeys.length > 0 ? (
        <ul className={styles.list}>
          {list.data.passkeys.map((passkey) => (
            <li key={passkey.id} className={styles.row}>
              <div className={styles.rowMain}>
                <span className={styles.rowTitle}>
                  {passkey.name}
                  {passkey.synced ? <span className={styles.badge}>{t('security.passkeySynced')}</span> : null}
                </span>
                <span className={styles.rowMeta}>
                  {passkey.lastUsedAt === null
                    ? t('security.passkeyUnused')
                    : t('security.passkeyUsed', { time: formatDateTime(passkey.lastUsedAt) })}
                </span>
              </div>
              <button
                type="button"
                className={`${ui.btn} ${ui.outline} ${ui.small}`}
                aria-label={t('security.passkeyRemove', { name: passkey.name })}
                disabled={remove.isPending}
                onClick={() => remove.mutate(passkey.id)}
              >
                {t('security.passkeyRemoveShort')}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {passkeysSupported() ? (
        <form
          className={ui.form}
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            add.mutate();
          }}
        >
          <Field
            label={t('security.passkeyName')}
            value={name}
            maxLength={60}
            onChange={(event) => setName(event.target.value)}
          />
          <div className={ui.actions}>
            <button type="submit" className={`${ui.btn} ${ui.outline}`} disabled={add.isPending || name.trim() === ''}>
              {t('security.passkeyAdd')}
            </button>
          </div>
        </form>
      ) : null}
    </section>
  );
}

/** Kept with the account and in this browser. Reloading is simpler than translating what is on screen, and asked for by a button. */
function LanguageChoice() {
  const session = useSession().data;
  const [locale, setLocale] = useState(currentLocale());
  const save = useMutation({
    mutationFn: async () => {
      await sendJson('PUT', '/api/auth/locale', okResponse, { locale });
      const kept = storeLocale(locale);
      if (kept) window.location.reload();
      return kept;
    },
  });
  // A language that only this browser knows can still be saved for the account.
  const saved = (session?.authenticated ? session.user.locale : null) ?? 'de';
  const id = useId();
  return (
    <section className={ui.card} aria-labelledby={`${id}-title`}>
      <div className={ui.field}>
        <h2 id={`${id}-title`} className={ui.cardTitle}>
          {t('language.title')}
        </h2>
        <p className={ui.muted}>{t('language.intro')}</p>
      </div>
      <FormError message={save.isError ? errorText(save.error) : save.data === false ? t('language.failed') : null} />
      <form
        className={ui.form}
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <div className={ui.field}>
          <label className={ui.label} htmlFor={`${id}-select`}>
            {t('language.label')}
          </label>
          <select
            id={`${id}-select`}
            className={ui.input}
            value={locale}
            onChange={(event) => setLocale(event.target.value === 'en' ? 'en' : 'de')}
          >
            <option value="de" lang="de">
              Deutsch
            </option>
            <option value="en" lang="en">
              English
            </option>
          </select>
        </div>
        <div className={ui.actions}>
          <button
            type="submit"
            className={`${ui.btn} ${ui.outline}`}
            disabled={save.isPending || (locale === currentLocale() && locale === saved)}
          >
            {t('language.save')}
          </button>
        </div>
      </form>
    </section>
  );
}

export function SecurityPage() {
  return (
    <>
      <h1>{t('security.title')}</h1>
      <SessionList />
      <ChangePassword />
      <Passkeys />
      <BackupCodeRenewal />
      <LanguageChoice />
    </>
  );
}
