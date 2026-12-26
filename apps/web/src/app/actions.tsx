import {
  type ActionRunResponse,
  type ActionSummary,
  actionListResponse,
  actionRunResponse,
  type InstanceListResponse,
  queryKeys,
  type Role,
} from '@rxf/contracts';
import type { ActionAccess } from '@rxf/web-sdk';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { getJson, sendJson } from '../api.ts';
import { localized, t } from '../i18n.ts';
import { useSession } from '../session.ts';
import { errorText } from '../ui/errors.ts';
import { FormError } from '../ui/Field.tsx';
import { useElevated } from '../ui/reauth.tsx';
import ui from '../ui/ui.module.css';
import styles from './actions.module.css';

const RANK: Record<Role, number> = { viewer: 1, operator: 2, admin: 3 };
const POLL_MS = 500;
/** A run may take up to 5 minutes (ADR 0003); a little more covers the last poll. */
const WAIT_MAX_MS = 5 * 60_000 + 15_000;

type Target = { entityId: number; name: string } | null;
type Start = (
  instanceId: string,
  action: ActionSummary,
  target: Target,
  confirm?: string,
) => Promise<ActionRunResponse | null>;

interface Request {
  instanceId: string;
  action: ActionSummary;
  target: Target;
  resolve: (run: ActionRunResponse | null) => void;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Polls the run until it is done; the stream's `action` events keep open views fresh as well. */
async function waitFor(runId: string, onProgress: (run: ActionRunResponse) => void): Promise<ActionRunResponse> {
  const deadline = Date.now() + WAIT_MAX_MS;
  for (;;) {
    const run = await getJson(`/api/action-runs/${runId}`, actionRunResponse);
    onProgress(run);
    if (run.status !== 'running' || Date.now() > deadline) return run;
    await sleep(POLL_MS);
  }
}

const ActionContext = createContext<ActionAccess | null>(null);

/**
 * Runs plugin actions for widgets (ADR 0003): low-risk actions start right away, medium asks first, high
 * also wants the target's name typed and a fresh re-authentication (the server checks all of it again).
 */
export function ActionsProvider({ children }: { children: ReactNode }) {
  const session = useSession();
  const role: Role | null = session.data?.authenticated ? session.data.user.role : null;
  const elevated = useElevated();
  const [request, setRequest] = useState<Request | null>(null);

  const start = useCallback<Start>(
    async (instanceId, action, target, confirm) => {
      const body = { ...(target ? { entityId: target.entityId } : {}), ...(confirm ? { confirm } : {}) };
      return elevated(() =>
        sendJson('POST', `/api/instances/${instanceId}/actions/${action.id}/run`, actionRunResponse, body),
      );
    },
    [elevated],
  );

  const access = useMemo<ActionAccess>(
    () => ({
      async available(instanceId) {
        if (!role) return [];
        const { actions } = await getJson(`/api/instances/${instanceId}/actions`, actionListResponse);
        return actions.filter((action) => action.enabled && RANK[role] >= RANK[action.role]);
      },
      async run(instanceId, action, target) {
        if (action.risk !== 'low') {
          return new Promise((resolve) => setRequest({ instanceId, action, target, resolve }));
        }
        const started = await start(instanceId, action, target);
        return started ? waitFor(started.id, () => {}) : null;
      },
    }),
    [role, start],
  );

  return (
    <ActionContext.Provider value={access}>
      {children}
      {request ? (
        <ActionDialog
          request={request}
          start={start}
          onClose={(run) => {
            request.resolve(run);
            setRequest(null);
          }}
        />
      ) : null}
    </ActionContext.Provider>
  );
}

export function useActionAccess(): ActionAccess {
  const access = useContext(ActionContext);
  if (!access) throw new Error('useActionAccess needs an ActionsProvider');
  return access;
}

function ActionDialog({
  request,
  start,
  onClose,
}: {
  request: Request;
  start: Start;
  onClose: (run: ActionRunResponse | null) => void;
}) {
  const { action, target, instanceId } = request;
  const dialog = useRef<HTMLDialogElement>(null);
  const [typed, setTyped] = useState('');
  const [run, setRun] = useState<ActionRunResponse | null>(null);
  const queryClient = useQueryClient();
  // The dashboard has the instance list loaded already; without a target the instance's name is typed.
  const instanceName =
    queryClient.getQueryData<InstanceListResponse>(queryKeys.instances)?.instances.find((i) => i.id === instanceId)
      ?.name ?? '';
  const expected = target?.name ?? instanceName;
  const execute = useMutation({
    mutationFn: async () => {
      const started = await start(instanceId, action, target, action.risk === 'high' ? typed : undefined);
      if (!started) return null;
      setRun(started);
      return waitFor(started.id, setRun);
    },
  });

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  const done = run !== null && run.status !== 'running';
  const busy = execute.isPending || (run !== null && run.status === 'running');
  const canRun = action.risk !== 'high' || typed === expected;

  return (
    <dialog
      ref={dialog}
      className={ui.dialog}
      aria-labelledby="action-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose(run);
      }}
    >
      <form
        className={ui.dialogBody}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (done) onClose(run);
          else if (canRun && !busy) execute.mutate();
        }}
      >
        <div className={ui.field}>
          <h2 id="action-title" className={ui.cardTitle}>
            {t('action.confirmTitle', { label: localized(action.label) })}
          </h2>
          {target ? <p className={ui.muted}>{t('action.target', { name: target.name })}</p> : null}
          {action.description ? <p>{localized(action.description)}</p> : null}
        </div>
        <p className={styles.warning} data-risk={action.risk}>
          {action.risk === 'high' ? t('action.warnHigh') : t('action.warnMedium')}
          {action.cutsAccess ? ` ${t('action.cutsAccess')}` : ''}
        </p>
        {action.risk === 'high' && !run ? (
          <div className={ui.field}>
            <label className={ui.label} htmlFor="action-confirm">
              {t('action.typeName', { name: expected })}
            </label>
            <input
              id="action-confirm"
              className={ui.input}
              value={typed}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setTyped(event.target.value)}
            />
          </div>
        ) : null}
        <FormError message={execute.isError ? errorText(execute.error) : null} />
        {run ? <RunStatus run={run} /> : null}
        <div className={ui.actions}>
          {done ? (
            <button type="submit" className={`${ui.btn} ${ui.primary}`}>
              {t('action.close')}
            </button>
          ) : (
            <>
              <button type="button" className={`${ui.btn} ${ui.ghost}`} disabled={busy} onClick={() => onClose(null)}>
                {t('action.cancel')}
              </button>
              <button type="submit" className={`${ui.btn} ${ui.primary}`} disabled={!canRun || busy}>
                {t('action.run')}
              </button>
            </>
          )}
        </div>
      </form>
    </dialog>
  );
}

/** Progress while running, then the outcome in words (never colour alone). */
function RunStatus({ run }: { run: ActionRunResponse }) {
  if (run.status === 'running') {
    return (
      <div className={styles.status} role="status">
        <progress className={styles.progress} max={100} value={run.progress} />
        <span>{t('action.running', { progress: run.progress })}</span>
      </div>
    );
  }
  return (
    <p className={styles.status} role="status" data-status={run.status}>
      {run.status === 'succeeded' ? t('action.succeeded') : t('action.failed', { code: run.errorCode ?? '' })}
      {run.message ? `: ${run.message}` : ''}
    </p>
  );
}

/** Admin dialog: which actions of an instance are enabled (server: admin plus re-authentication). */
export function ManageActions({ instanceId, name }: { instanceId: string; name: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const queryClient = useQueryClient();
  const elevated = useElevated();
  const actions = useQuery({
    queryKey: queryKeys.actions(instanceId),
    queryFn: () => getJson(`/api/instances/${instanceId}/actions`, actionListResponse),
    enabled: open,
  });
  const save = useMutation({
    mutationFn: () =>
      elevated(() =>
        sendJson('PUT', `/api/instances/${instanceId}/actions`, actionListResponse, { enabled: [...selected] }),
      ),
    onSuccess: (result) => {
      if (!result) return;
      queryClient.setQueryData(queryKeys.actions(instanceId), result);
      // Widgets read the filtered list under a key below this one.
      void queryClient.invalidateQueries({ queryKey: queryKeys.availableActions(instanceId) });
      setOpen(false);
    },
  });

  useEffect(() => {
    if (actions.data) setSelected(new Set(actions.data.actions.filter((a) => a.enabled).map((a) => a.id)));
  }, [actions.data]);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) element.showModal();
    if (!open && element.open) element.close();
  }, [open]);

  return (
    <>
      <button type="button" className={`${ui.btn} ${ui.ghost} ${ui.small}`} onClick={() => setOpen(true)}>
        {t('action.manage')}
      </button>
      <dialog
        ref={dialog}
        className={ui.dialog}
        aria-labelledby={`manage-${instanceId}`}
        onCancel={(event) => {
          event.preventDefault();
          setOpen(false);
        }}
      >
        {open ? (
          <form
            className={ui.dialogBody}
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              save.mutate();
            }}
          >
            <div className={ui.field}>
              <h2 id={`manage-${instanceId}`} className={ui.cardTitle}>
                {t('action.manageTitle', { name })}
              </h2>
              <p className={ui.muted}>{t('action.manageIntro')}</p>
            </div>
            {actions.isPending ? <p className={ui.muted}>{t('app.loading')}</p> : null}
            {actions.data?.actions.length === 0 ? <p>{t('action.none')}</p> : null}
            <ul className={styles.list}>
              {actions.data?.actions.map((action) => (
                <li key={action.id}>
                  <label className={styles.option}>
                    <input
                      type="checkbox"
                      checked={selected.has(action.id)}
                      onChange={(event) => {
                        const next = new Set(selected);
                        if (event.target.checked) next.add(action.id);
                        else next.delete(action.id);
                        setSelected(next);
                      }}
                    />
                    <span>
                      <span className={styles.optionLabel}>{localized(action.label)}</span>
                      <span className={ui.muted}>
                        {t(`action.risk.${action.risk}`)} ·{' '}
                        {action.role === 'admin' ? t('action.roleAdmin') : t('action.roleOperator')}
                        {action.cutsAccess ? ` · ${t('action.cutsAccess')}` : ''}
                      </span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
            <FormError message={save.isError ? errorText(save.error) : null} />
            <div className={ui.actions}>
              <button type="button" className={`${ui.btn} ${ui.ghost}`} onClick={() => setOpen(false)}>
                {t('action.cancel')}
              </button>
              <button type="submit" className={`${ui.btn} ${ui.primary}`} disabled={save.isPending || !actions.data}>
                {t('action.save')}
              </button>
            </div>
          </form>
        ) : null}
      </dialog>
    </>
  );
}
