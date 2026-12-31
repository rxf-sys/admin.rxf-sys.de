import {
  type AccountResponse,
  accountCredentialsResponse,
  accountListResponse,
  accountResponse,
  queryKeys,
  type Role,
  roles,
} from '@rxf/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { getJson, sendJson } from '../api.ts';
import { t } from '../i18n.ts';
import { useSession } from '../session.ts';
import { errorText } from '../ui/errors.ts';
import { Field, FormError } from '../ui/Field.tsx';
import { useElevated } from '../ui/reauth.tsx';
import ui from '../ui/ui.module.css';
import styles from './app.module.css';

type Change = 'role' | 'disable' | 'enable' | 'password' | 'mfa';
type Outcome = { text: string; password?: string };

function RoleField({ value, onChange }: { value: Role; onChange: (role: Role) => void }) {
  const id = useId();
  return (
    <div className={ui.field}>
      <label className={ui.label} htmlFor={id}>
        {t('accounts.role')}
      </label>
      <select
        id={id}
        className={ui.input}
        value={value}
        aria-describedby={`${id}-hint`}
        onChange={(event) => onChange(event.target.value as Role)}
      >
        {roles.map((role) => (
          <option key={role} value={role}>
            {t(`accounts.role.${role}`)}
          </option>
        ))}
      </select>
      <span id={`${id}-hint`} className={ui.hint}>
        {t(`accounts.roleHint.${value}`)}
      </span>
    </div>
  );
}

/** Every change signs the account out, so each one is explained and confirmed first. */
function ChangeDialog({
  account,
  change,
  onClose,
  onDone,
}: {
  account: AccountResponse;
  change: Change;
  onClose: () => void;
  onDone: (outcome: Outcome) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [role, setRole] = useState(account.role);
  const elevated = useElevated();
  const queryClient = useQueryClient();
  const name = account.username;
  const url = `/api/users/${account.id}`;

  async function send(): Promise<Outcome> {
    if (change === 'password') {
      const { password } = await sendJson('POST', `${url}/reset-password`, accountCredentialsResponse);
      return { text: t('accounts.done.password', { name }), password };
    }
    if (change === 'mfa') await sendJson('POST', `${url}/reset-2fa`, accountResponse);
    else if (change === 'role') await sendJson('PATCH', url, accountResponse, { role });
    else await sendJson('PATCH', url, accountResponse, { status: change === 'enable' ? 'active' : 'disabled' });
    return { text: t(`accounts.done.${change}`, { name }) };
  }

  const save = useMutation({
    // A password in the mutation cache would outlive the page that shows it.
    gcTime: 0,
    mutationFn: () => elevated(send),
    onSuccess: (outcome) => {
      if (!outcome) return;
      // Show the outcome first: a slow or failing refresh must not hold back a password that is already valid.
      onDone(outcome);
      void queryClient.invalidateQueries({ queryKey: queryKeys.accounts });
    },
  });
  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  const unchanged = change === 'role' && role === account.role;
  return (
    <dialog
      ref={dialog}
      className={ui.dialog}
      aria-labelledby="change-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!save.isPending) onClose();
      }}
    >
      <form
        className={ui.dialogBody}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (!unchanged && !save.isPending) save.mutate();
        }}
      >
        <div className={ui.field}>
          <h2 id="change-title" className={ui.cardTitle}>
            {t(`accounts.title.${change}`, { name })}
          </h2>
          <p>{t(`accounts.intro.${change}`)}</p>
        </div>
        {change === 'role' ? <RoleField value={role} onChange={setRole} /> : null}
        <FormError message={save.isError ? errorText(save.error) : null} />
        <div className={ui.actions}>
          <button type="button" className={`${ui.btn} ${ui.ghost}`} disabled={save.isPending} onClick={onClose}>
            {t('accounts.cancel')}
          </button>
          <button type="submit" className={`${ui.btn} ${ui.primary}`} disabled={unchanged || save.isPending}>
            {t(`accounts.confirm.${change}`)}
          </button>
        </div>
      </form>
    </dialog>
  );
}

function AccountRow({
  account,
  own,
  onChange,
}: {
  account: AccountResponse;
  own: boolean;
  onChange: (change: Change) => void;
}) {
  const active = account.status === 'active';
  const changes: Change[] = [
    'role',
    active ? 'disable' : 'enable',
    'password',
    ...(account.mfa ? ['mfa' as const] : []),
  ];
  return (
    <li className={styles.row}>
      <div className={styles.rowMain}>
        <span className={styles.rowTitle}>
          {account.username}
          {own ? <span className={styles.badge}>{t('accounts.own')}</span> : null}
        </span>
        <span className={styles.rowMeta}>
          {[
            t(`accounts.role.${account.role}`),
            t(active ? 'accounts.active' : 'accounts.disabled'),
            t(account.mfa ? 'accounts.mfaDone' : 'accounts.mfaMissing'),
          ].join(' · ')}
        </span>
      </div>
      {own ? null : (
        <div className={ui.actions}>
          {changes.map((change) => (
            <button
              key={change}
              type="button"
              className={`${ui.btn} ${ui.outline} ${ui.small}`}
              aria-label={t(`accounts.title.${change}`, { name: account.username })}
              onClick={() => onChange(change)}
            >
              {t(`accounts.action.${change}`)}
            </button>
          ))}
        </div>
      )}
    </li>
  );
}

function CreateAccount({ onDone }: { onDone: (outcome: Outcome) => void }) {
  const [username, setUsername] = useState('');
  const [role, setRole] = useState<Role>('viewer');
  const elevated = useElevated();
  const queryClient = useQueryClient();
  const create = useMutation({
    gcTime: 0,
    mutationFn: () => elevated(() => sendJson('POST', '/api/users', accountCredentialsResponse, { username, role })),
    onSuccess: (created) => {
      if (!created) return;
      onDone({ text: t('accounts.done.create', { name: created.user.username }), password: created.password });
      setUsername('');
      setRole('viewer');
      create.reset();
      void queryClient.invalidateQueries({ queryKey: queryKeys.accounts });
    },
  });
  return (
    <section className={ui.card} aria-labelledby="create-title">
      <h2 id="create-title" className={ui.cardTitle}>
        {t('accounts.create')}
      </h2>
      <form
        className={ui.form}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          create.mutate();
        }}
      >
        <Field
          label={t('accounts.username')}
          hint={t('setup.usernameHint')}
          value={username}
          maxLength={64}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          onChange={(event) => setUsername(event.target.value)}
        />
        <RoleField value={role} onChange={setRole} />
        <FormError message={create.isError ? errorText(create.error) : null} />
        <div className={ui.actions}>
          <button type="submit" className={`${ui.btn} ${ui.primary}`} disabled={create.isPending || username === ''}>
            {t('accounts.createSubmit')}
          </button>
        </div>
      </form>
    </section>
  );
}

/** Accounts for others (admins only): create, change the role, disable, reset password and second factor. */
export function AccountsPage() {
  const session = useSession();
  const ownId = session.data?.authenticated ? session.data.user.id : null;
  const accounts = useQuery({
    queryKey: queryKeys.accounts,
    queryFn: () => getJson('/api/users', accountListResponse),
  });
  const [changing, setChanging] = useState<{ account: AccountResponse; change: Change } | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const status = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (outcome) status.current?.focus();
  }, [outcome]);

  return (
    <>
      <section className={ui.card} aria-labelledby="accounts-title">
        <div className={ui.field}>
          <h2 id="accounts-title" className={ui.cardTitle}>
            {t('accounts.title')}
          </h2>
          <p className={ui.muted}>{t('accounts.intro')}</p>
        </div>
        <FormError message={accounts.isError ? errorText(accounts.error) : null} />
        <div ref={status} role="status" tabIndex={-1} hidden={!outcome} className={`${ui.callout} ${ui.ok}`}>
          {outcome ? (
            <div className={ui.field}>
              <p>{outcome.text}</p>
              {outcome.password ? (
                <>
                  <code className={ui.secret}>{outcome.password}</code>
                  <p>{t('accounts.passwordOnce')}</p>
                  <div className={ui.actions}>
                    <button
                      type="button"
                      className={`${ui.btn} ${ui.outline} ${ui.small}`}
                      onClick={() => setOutcome(null)}
                    >
                      {t('accounts.passwordHide')}
                    </button>
                  </div>
                </>
              ) : null}
            </div>
          ) : null}
        </div>
        {accounts.isPending ? <p className={ui.muted}>{t('app.loading')}</p> : null}
        {accounts.data ? (
          <ul className={styles.list}>
            {accounts.data.users.map((account) => (
              <AccountRow
                key={account.id}
                account={account}
                own={account.id === ownId}
                onChange={(change) => {
                  setOutcome(null);
                  setChanging({ account, change });
                }}
              />
            ))}
          </ul>
        ) : null}
      </section>
      <CreateAccount onDone={setOutcome} />
      {changing ? (
        <ChangeDialog
          {...changing}
          onClose={() => setChanging(null)}
          onDone={(done) => {
            setChanging(null);
            setOutcome(done);
          }}
        />
      ) : null}
    </>
  );
}
