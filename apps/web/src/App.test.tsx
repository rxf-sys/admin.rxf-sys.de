import { focusManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App.tsx';
import { ActionsProvider, useActionAccess } from './app/actions.tsx';
import { FakeEventSource } from './fake-event-source.ts';
import { formatDateTime } from './i18n.ts';
import { createAppRouter } from './router.tsx';
import { ReauthProvider } from './ui/reauth.tsx';

// The WebAuthn ceremony itself is the browser's; the server-side checks are tested in apps/server.
const webauthn = vi.hoisted(() => ({
  supported: false,
  outcome: 'ok' as 'ok' | 'cancel' | 'known',
}));
vi.mock('@simplewebauthn/browser', () => {
  const answer = async () => {
    if (webauthn.outcome === 'cancel') throw Object.assign(new Error('closed'), { name: 'NotAllowedError' });
    if (webauthn.outcome === 'known')
      throw Object.assign(new Error('dup'), { code: 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED' });
    return { id: 'credential-1', response: {} };
  };
  return {
    browserSupportsWebAuthn: () => webauthn.supported,
    startRegistration: answer,
    startAuthentication: answer,
  };
});

type Handler = (body: unknown, init: RequestInit) => Response | Promise<Response>;

const routes = new Map<string, Handler>();
const calls: { key: string; body: unknown; headers: Record<string, string> }[] = [];

const json = (body: unknown, status = 200) => Response.json(body, { status });
const fail = (status: number, code: string, details?: Record<string, unknown>) =>
  json({ error: { code, message: code, ...(details ? { details } : {}) } }, status);

const signedIn = (mfa: 'done' | 'pending' | 'setup_required') => ({
  authenticated: true,
  user: { id: 1, username: 'robin', role: 'admin', locale: null as 'de' | 'en' | null },
  mfa,
  csrfToken: `csrf-${mfa}`,
  elevatedUntil: null,
  instance: { name: 'rxf-sys Control', timeZone: null as string | null },
});
const anonymous = (setupOpen: boolean) => ({ authenticated: false, setupOpen });

function on(method: string, path: string, handler: Handler | unknown) {
  routes.set(`${method} ${path}`, typeof handler === 'function' ? (handler as Handler) : () => json(handler));
}

beforeAll(() => {
  // jsdom has <dialog> without the modal API.
  const proto = HTMLDialogElement.prototype as HTMLDialogElement & { showModal: () => void };
  proto.showModal ??= function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  proto.close ??= function close(this: HTMLDialogElement) {
    this.open = false;
  };
});

beforeEach(() => {
  webauthn.supported = false;
  webauthn.outcome = 'ok';
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      readonly callback: IntersectionObserverCallback;
      constructor(callback: IntersectionObserverCallback) {
        this.callback = callback;
      }
      observe(target: Element) {
        this.callback([{ isIntersecting: true, target } as IntersectionObserverEntry], this as never);
      }
      disconnect() {}
    },
  );
  routes.clear();
  on('GET', '/api/alerts', { alerts: [] });
  on('GET', '/api/entities?status=warn,crit', { entities: [] });
  on('GET', '/api/board', { layout: null });
  calls.length = 0;
  FakeEventSource.opened = [];
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const key = `${init.method ?? 'GET'} ${input}`;
      const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ key, body, headers: (init.headers ?? {}) as Record<string, string> });
      const handler = routes.get(key);
      if (!handler) return fail(404, 'NOT_FOUND');
      return handler(body, init);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderAt(path: string, client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  render(
    <QueryClientProvider client={client}>
      <App router={router} />
    </QueryClientProvider>,
  );
  return router;
}

/** What finished requests leave in memory. The next person at this browser could read it with its developer tools. */
const remembered = (client: QueryClient) =>
  JSON.stringify(
    client
      .getMutationCache()
      .getAll()
      .map(({ state }) => state),
  );

const follow = async (name: string) => fireEvent.click(await screen.findByRole('link', { name }));
const submit = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

const callsOf = (key: string) => calls.filter((c) => c.key === key).length;
const liveStatus = () => within(screen.getByRole('banner')).getByRole('status').textContent;
/** What the server says or does on the newest connection. */
const stream = {
  greet: (connectionId = 'c'.repeat(22)) =>
    act(async () =>
      (FakeEventSource.opened.at(-1) as FakeEventSource).emit('hello', { connectionId, now: Date.now() }),
    ),
  fail: () => act(async () => (FakeEventSource.opened.at(-1) as FakeEventSource).fail()),
};
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

describe('session gate and first start', () => {
  it('walks from setup through enrolment and backup codes to the overview', async () => {
    let session: unknown = anonymous(true);
    on('GET', '/api/auth/session', () => json(session));
    on('POST', '/api/setup', () => {
      session = signedIn('setup_required');
      return json({ ok: true }, 201);
    });
    on('POST', '/api/auth/totp/enrol', { secret: 'JBSWY3DPEHPK3PXPJBSWY3DP', uri: 'otpauth://totp/x' });
    on('POST', '/api/auth/totp/confirm', () => {
      session = signedIn('done');
      return json({ backupCodes: ['AAAAA-BBBBB', 'CCCCC-DDDDD'] });
    });
    on('GET', '/api/instances', { instances: [] });

    const client = new QueryClient();
    const router = renderAt('/', client);
    expect(await screen.findByRole('heading', { level: 1, name: 'Ersteinrichtung' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/setup');

    type('Setup-Code', 'ABCDE-FGHIJ');
    type('Benutzername für das Admin-Konto', 'robin');
    type('Passwort', 'correct horse battery staple');
    submit('Admin-Konto anlegen');

    expect(await screen.findByText('JBSW Y3DP EHPK 3PXP JBSW Y3DP')).toBeTruthy();
    expect(calls.find((c) => c.key === 'POST /api/setup')?.body).toEqual({
      code: 'ABCDE-FGHIJ',
      username: 'robin',
      password: 'correct horse battery staple',
    });
    expect(screen.getByRole('link', { name: 'In der Authenticator-App öffnen' }).getAttribute('href')).toBe(
      'otpauth://totp/x',
    );
    // The enrolment request carries the CSRF token of the new session.
    expect(calls.find((c) => c.key === 'POST /api/auth/totp/enrol')?.headers['x-csrf-token']).toBe(
      'csrf-setup_required',
    );

    type('Code aus der App', '123456');
    submit('Einrichten');
    const codes = await screen.findByRole('list', { name: 'Backup-Codes' });
    expect(
      within(codes)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['AAAAA-BBBBB', 'CCCCC-DDDDD']);

    // Coming back from the authenticator app after a while must not take the codes away.
    const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5 * 60_000);
    const loaded = () => calls.filter((c) => c.key === 'GET /api/auth/session').length;
    const before = loaded();
    focusManager.setFocused(false);
    focusManager.setFocused(true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect([loaded(), screen.queryByRole('list', { name: 'Backup-Codes' })]).toEqual([before, codes]);
    focusManager.setFocused(undefined);
    later.mockRestore();

    submit('Codes gesichert, weiter');
    expect(await screen.findByRole('heading', { level: 1, name: 'Übersicht' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/');
    expect(FakeEventSource.opened[0]?.url).toBe('/api/stream');
    await waitFor(() => expect(remembered(client)).not.toMatch(/ABCDE-FGHIJ|correct horse|AAAAA-BBBBB/));
  });

  it('explains a weak password and a wrong setup code', async () => {
    on('GET', '/api/auth/session', anonymous(true));
    let attempt = 0;
    on('POST', '/api/setup', () =>
      ++attempt === 1 ? fail(400, 'WEAK_PASSWORD', { problem: 'too_common' }) : fail(401, 'INVALID_SETUP_CODE'),
    );
    renderAt('/setup');
    await screen.findByRole('heading', { name: 'Ersteinrichtung' });
    submit('Admin-Konto anlegen');
    expect((await screen.findByRole('alert')).textContent).toContain('zu verbreitet');
    submit('Admin-Konto anlegen');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Setup-Code stimmt nicht'));
  });

  it('reports wrong credentials, lockouts and sends signed-in visitors away from the login', async () => {
    let session: unknown = anonymous(false);
    on('GET', '/api/auth/session', () => json(session));
    let attempt = 0;
    on('POST', '/api/auth/login', () => {
      attempt += 1;
      if (attempt === 1) return fail(401, 'INVALID_CREDENTIALS');
      if (attempt === 2) return fail(429, 'TOO_MANY_ATTEMPTS', { retryAfterSeconds: 30 });
      session = signedIn('pending');
      return json({ mfa: 'pending' });
    });
    on('POST', '/api/auth/2fa', () => {
      session = signedIn('done');
      return json({ ok: true });
    });
    on('GET', '/api/instances', { instances: [] });

    const client = new QueryClient();
    const router = renderAt('/settings/security', client);
    await screen.findByRole('heading', { name: 'Anmelden' });
    expect(router.state.location.pathname).toBe('/login');
    type('Passwort', 'correct horse battery staple');
    submit('Anmelden');
    expect((await screen.findByRole('alert')).textContent).toBe('Benutzername oder Passwort stimmt nicht.');
    submit('Anmelden');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('30 Sekunden'));
    submit('Anmelden');

    await screen.findByRole('heading', { name: 'Zweiter Faktor' });
    expect(screen.getByLabelText('Code').getAttribute('autocomplete')).toBe('one-time-code');
    fireEvent.click(screen.getByRole('button', { name: 'Backup-Code verwenden' }));
    type('Backup-Code', 'AAAAA-BBBBB');
    submit('Bestätigen');
    await screen.findByRole('heading', { level: 1, name: 'Übersicht' });
    expect(calls.find((c) => c.key === 'POST /api/auth/2fa')?.body).toEqual({ code: 'AAAAA-BBBBB' });
    await waitFor(() => expect(remembered(client)).not.toMatch(/correct horse|AAAAA-BBBBB/));
  });

  it('lets a pending second factor be cancelled', async () => {
    let session: unknown = signedIn('pending');
    on('GET', '/api/auth/session', () => json(session));
    on('POST', '/api/auth/logout', () => {
      session = anonymous(false);
      return json({ ok: true });
    });
    const logout = routes.get('POST /api/auth/logout') as Handler;
    on('POST', '/api/auth/logout', () => fail(502, 'BAD_GATEWAY'));
    renderAt('/');
    await screen.findByRole('heading', { name: 'Zweiter Faktor' });
    submit('Abbrechen und abmelden');
    expect((await screen.findByRole('alert')).textContent).toMatch(/^Abmelden hat nicht geklappt/);
    on('POST', '/api/auth/logout', logout);
    submit('Abbrechen und abmelden');
    await screen.findByRole('heading', { name: 'Anmelden' });
  });

  it.each([
    ['the overview', signedIn('done'), 'Übersicht', () => screen.getByRole('main')],
    ['the sign-in', anonymous(false), 'Anmelden', () => screen.getByRole('main')],
    // Its field asks for the focus itself.
    ['the second factor', signedIn('pending'), 'Zweiter Faktor', () => screen.getByLabelText('Code')],
  ])('keeps the place of whoever skipped to the content before %s was there', async (_what, session, title, place) => {
    let answer = (_session: Response) => {};
    on(
      'GET',
      '/api/auth/session',
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    );
    on('GET', '/api/instances', { instances: [] });
    renderAt('/');
    const loading = await screen.findByRole('main');
    act(() => loading.focus());
    answer(json(session));
    await screen.findByRole('heading', { level: 1, name: title });
    expect(document.activeElement).toBe(place());
  });

  it('says so when the server cannot be reached', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('network down');
      }),
    );
    renderAt('/');
    expect(await screen.findByText(/Der Server ist nicht erreichbar/)).toBeTruthy();
  });
});

describe('language of the account', () => {
  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('loads the page again in the language of the account before anything of it shows', async () => {
    // jsdom only reports that it cannot navigate; the page behind it must stay as it was.
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const session = signedIn('setup_required');
    on('GET', '/api/auth/session', { ...session, user: { ...session.user, locale: 'en' } });
    renderAt('/');
    await waitFor(() => expect(localStorage.getItem('rxf.locale')).toBe('en'));
    expect(calls.map((c) => c.key)).toEqual(['GET /api/auth/session']);
  });

  it('leaves an open page alone when the language changes on another device', async () => {
    let session = signedIn('done');
    on('GET', '/api/auth/session', () => json(session));
    on('GET', '/api/instances', { instances: [] });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <App router={createAppRouter(createMemoryHistory({ initialEntries: ['/'] }))} />
      </QueryClientProvider>,
    );
    await screen.findByRole('heading', { level: 1, name: 'Übersicht' });
    session = { ...session, user: { ...session.user, locale: 'en' } };
    await client.invalidateQueries({ queryKey: ['session'] });
    expect(localStorage.getItem('rxf.locale')).toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: 'Übersicht' })).toBeTruthy();
  });

  it('loads the page again when another account appears in an open tab: nothing of the first may stay', async () => {
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    let session = signedIn('done');
    on('GET', '/api/auth/session', () => json(session));
    on('GET', '/api/instances', { instances: [] });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderAt('/', client);
    await screen.findByRole('heading', { level: 1, name: 'Übersicht' });
    expect(reload).not.toHaveBeenCalled();
    session = { ...session, user: { id: 2, username: 'eve', role: 'viewer', locale: null } };
    void client.invalidateQueries({ queryKey: ['session'] });
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(screen.queryByText('eve')).toBeNull();
  });

  it('saves the choice for the account and reports a refusal', async () => {
    on('GET', '/api/auth/session', signedIn('done'));
    on('GET', '/api/auth/sessions', { sessions: [] });
    on('PUT', '/api/auth/locale', () => json({ error: { code: 'FORBIDDEN', message: 'x' } }, 403));
    renderAt('/settings/security');
    fireEvent.change(await screen.findByLabelText('Sprache der Oberfläche'), { target: { value: 'en' } });
    submit('Sprache übernehmen');
    await screen.findByRole('alert');
    expect(localStorage.getItem('rxf.locale')).toBeNull();
    expect(calls.find((c) => c.key === 'PUT /api/auth/locale')?.body).toEqual({ locale: 'en' });
  });
});

describe('signed in', () => {
  beforeEach(() => {
    on('GET', '/api/auth/session', signedIn('done'));
    on('GET', '/api/instances', { instances: [] });
  });

  it('lists sessions and signs out one device or all others', async () => {
    on('GET', '/api/auth/sessions', {
      sessions: [
        {
          id: 'aaaaaaaa',
          createdAt: 0,
          lastSeenAt: 0,
          ip: '10.0.0.2',
          userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0',
          current: false,
        },
        { id: 'bbbbbbbb', createdAt: 0, lastSeenAt: 0, ip: null, userAgent: null, current: true },
      ],
    });
    on('DELETE', '/api/auth/sessions/aaaaaaaa', { ok: true });
    on('POST', '/api/auth/sessions/revoke-others', { revoked: 1 });
    renderAt('/settings/security');
    await screen.findByText('Dieses Gerät');
    expect(screen.getByText('Firefox · Linux')).toBeTruthy();
    expect(screen.getByText(/IP unbekannt/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Firefox · Linux abmelden' }));
    await waitFor(() => expect(calls.some((c) => c.key === 'DELETE /api/auth/sessions/aaaaaaaa')).toBe(true));
    submit('Alle anderen abmelden');
    expect((await screen.findByText('Andere Geräte abgemeldet: 1')).getAttribute('role')).toBe('status');
  });

  it('asks for a re-authentication, then retries; cancelling changes nothing', async () => {
    on('GET', '/api/auth/sessions', { sessions: [] });
    let elevated = false;
    on('POST', '/api/auth/backup-codes', () =>
      elevated ? json({ backupCodes: ['NEW00-CODES'] }) : fail(403, 'REAUTH_REQUIRED'),
    );
    let reauths = 0;
    on('POST', '/api/auth/reauth', () => {
      reauths += 1;
      if (reauths === 1) return fail(401, 'INVALID_CREDENTIALS');
      elevated = true;
      return json({ elevatedUntil: 1 });
    });
    renderAt('/settings/security');
    await screen.findByRole('heading', { name: 'Backup-Codes' });

    submit('Neue Backup-Codes erzeugen');
    const dialog = await screen.findByRole('dialog', { name: 'Identität bestätigen' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Abbrechen' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByRole('list', { name: 'Backup-Codes' })).toBeNull();
    const renew = screen.getByRole('button', { name: 'Neue Backup-Codes erzeugen' }) as HTMLButtonElement;
    await waitFor(() => expect(renew.disabled).toBe(false));

    submit('Neue Backup-Codes erzeugen');
    const again = await screen.findByRole('dialog', { name: 'Identität bestätigen' });
    fireEvent.change(within(again).getByLabelText('Passwort'), { target: { value: 'pw' } });
    fireEvent.change(within(again).getByLabelText('Code aus der App oder Backup-Code'), { target: { value: '1' } });
    fireEvent.click(within(again).getByRole('button', { name: 'Bestätigen' }));
    expect((await within(again).findByRole('alert')).textContent).toBe('Passwort oder Code stimmt nicht.');
    fireEvent.click(within(again).getByRole('button', { name: 'Bestätigen' }));

    const codes = await screen.findByRole('list', { name: 'Backup-Codes' });
    expect(codes.textContent).toBe('NEW00-CODES');
    expect(calls.filter((c) => c.key === 'POST /api/auth/backup-codes')).toHaveLength(3);
  });

  it('forgets what was typed when the session ends while the re-authentication is open', async () => {
    let session: unknown = signedIn('done');
    on('GET', '/api/auth/session', () => json(session));
    on('GET', '/api/auth/sessions', { sessions: [] });
    on('POST', '/api/auth/password', () => fail(403, 'REAUTH_REQUIRED'));
    const client = new QueryClient();
    renderAt('/settings/security', client);
    await screen.findByRole('heading', { name: 'Passwort' });
    type('Neues Passwort', 'correct horse battery staple');
    submit('Passwort ändern');
    await screen.findByRole('dialog', { name: 'Identität bestätigen' });

    session = anonymous(false);
    FakeEventSource.opened[0]?.emit('session', { revoked: true });
    await screen.findByRole('heading', { name: 'Anmelden' });
    // Its request holds the password for as long as it waits for an answer from the dialog.
    await waitFor(() => expect(client.getMutationCache().getAll()).toHaveLength(0));
  });

  it('turns live events into cache refreshes and follows a revoked session to the login', async () => {
    let session: unknown = signedIn('done');
    on('GET', '/api/auth/session', () => json(session));
    renderAt('/');
    await screen.findByRole('heading', { level: 1, name: 'Übersicht' });
    const source = FakeEventSource.opened[0] as FakeEventSource;
    source.emit('entities', { instanceId: 'x', kinds: ['Service'], version: 1, problems: true });
    source.emit('metrics', { instanceId: 'x' });
    source.emit('instance', { instanceId: 'x', status: 'active', health: 'ok' });
    source.emit('entities', 'not an object');
    source.emitRaw('metrics', '{broken');

    session = anonymous(false);
    source.emit('session', { revoked: true });
    await screen.findByRole('heading', { name: 'Anmelden' });
    expect(source.closed).toBe(true);
  });

  it('signs out from the header', async () => {
    let session: unknown = signedIn('done');
    on('GET', '/api/auth/session', () => json(session));
    on('POST', '/api/auth/logout', () => {
      session = anonymous(false);
      return json({ ok: true });
    });
    renderAt('/');
    await screen.findByRole('heading', { level: 1, name: 'Übersicht' });
    submit('Abmelden');
    await screen.findByRole('heading', { name: 'Anmelden' });
  });

  it('keeps an open page when a later refresh fails, but still leaves it on signing out', async () => {
    let reachable = true;
    on('GET', '/api/auth/session', () => (reachable ? json(signedIn('done')) : fail(502, 'BAD_GATEWAY')));
    on('POST', '/api/auth/logout', { ok: true });
    renderAt('/');
    await screen.findByRole('heading', { level: 1, name: 'Übersicht' });
    reachable = false;
    const loaded = () => calls.filter((c) => c.key === 'GET /api/auth/session').length;
    const before = loaded();
    const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5 * 60_000);
    focusManager.setFocused(false);
    focusManager.setFocused(true);
    await waitFor(() => expect(loaded()).toBe(before + 1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByRole('heading', { level: 1, name: 'Übersicht' })).toBeTruthy();
    focusManager.setFocused(undefined);
    later.mockRestore();

    submit('Abmelden');
    await screen.findByRole('heading', { name: 'Anmelden' });
    expect(screen.queryByText(/nicht erreichbar/)).toBeNull();
  });
});

const INSTANCE_ID = '11111111-1111-1111-1111-111111111111';
const instance = (status: 'draft' | 'active' | 'paused', health = 'ok', config: Record<string, unknown> = {}) => ({
  id: INSTANCE_ID,
  pluginId: 'uptime',
  category: 'monitoring',
  icon: 'activity',
  name: 'Dienste',
  status,
  health,
  collectedAt: null,
  overdue: [],
  recordable: false,
  config,
  secrets: {},
  createdAt: 0,
  updatedAt: 0,
});
const HALF_HOUR = 30 * 60_000;
const RESPONSE_TIMES = `/api/metrics/history?instanceId=${INSTANCE_ID}&name=uptime.response_ms&spanMs=${48 * HALF_HOUR}&points=48`;

describe('live connection', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true, now: Date.UTC(2026, 11, 29, 13, 31) });
    on('GET', '/api/auth/session', {
      ...signedIn('done'),
      instance: { name: 'rxf-sys Control', timeZone: 'Europe/Berlin' },
    });
    on('GET', '/api/instances', { instances: [] });
    on('POST', '/api/stream/watch', { ok: true });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function openOverview(client?: QueryClient) {
    renderAt('/', client);
    await screen.findByRole('heading', { level: 1, name: 'Übersicht' });
  }

  it('says from when the values are while the server is away, and loads everything once when it is back', async () => {
    await openOverview();
    expect(liveStatus()).toBe('');
    await stream.greet();
    expect(liveStatus()).toBe('Live');
    const before = callsOf('GET /api/instances');

    await stream.fail();
    await pass(2_900);
    expect(liveStatus()).toBe('Live');
    await pass(200);
    expect(liveStatus()).toBe('Keine Verbindung, Stand 14:31');
    expect(screen.getByRole('heading', { level: 1, name: 'Übersicht' })).toBeTruthy();
    expect(callsOf('GET /api/instances')).toBe(before);

    await stream.greet();
    expect(liveStatus()).toBe('Live');
    await waitFor(() => expect(callsOf('GET /api/instances')).toBe(before + 1));
    await pass(5_000);
    expect(callsOf('GET /api/instances')).toBe(before + 1);
    expect(liveStatus()).toBe('Live');
  });

  it('keeps quiet about an interruption of a second or two', async () => {
    await openOverview();
    await stream.greet();
    await stream.fail();
    await pass(1_000);
    await stream.greet();
    await pass(5_000);
    expect(liveStatus()).toBe('Live');
  });

  it('names the day once an outage lasts past midnight', async () => {
    await openOverview();
    await stream.greet();
    await stream.fail();
    await pass(3_100);
    vi.setSystemTime(Date.UTC(2026, 11, 30, 7));
    await stream.fail();
    expect(liveStatus()).toBe('Keine Verbindung, Stand 29.12.2026, 14:31');
  });

  it('says so too when the first connection never stands', async () => {
    await openOverview();
    await stream.fail();
    await pass(3_100);
    expect(liveStatus()).toBe('Keine Verbindung, Stand 14:31');
  });

  it('never repeats plugin queries by itself: they ask the device and are audited', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await openOverview(client);
    client.setQueryData(['plugin-query', 'x'], 1);
    client.setQueryData(['entities', 'x'], 1);
    await stream.greet();
    await stream.fail();
    await pass(1_000);
    await stream.greet();
    expect(client.getQueryState(['entities', 'x'])?.isInvalidated).toBe(true);
    expect(client.getQueryState(['plugin-query', 'x'])?.isInvalidated).toBe(false);
  });

  it('goes to the sign-in when the session ended meanwhile, and keeps nothing for the next person', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await openOverview(client);
    client.setQueryData(['accounts'], 'only for admins');
    await stream.greet();
    const asked = callsOf('GET /api/auth/session');
    on('GET', '/api/auth/session', anonymous(false));
    await stream.fail();
    // A broken connection says nothing about the session, a refused one does.
    expect(callsOf('GET /api/auth/session')).toBe(asked);
    await pass(1_000);
    await stream.fail();
    await screen.findByRole('heading', { name: 'Anmelden' });
    expect(
      client
        .getQueryCache()
        .getAll()
        .map((query) => query.queryKey[0]),
    ).toEqual(['session']);
    await pass(60_000);
    expect(FakeEventSource.opened).toHaveLength(2);
  });

  it('stays up to date when the person signed out and in again in another tab', async () => {
    await openOverview();
    await stream.greet();
    const before = callsOf('GET /api/instances');
    await act(async () => (FakeEventSource.opened.at(-1) as FakeEventSource).emit('session', { revoked: true }));
    await stream.fail();
    on('GET', '/api/instances', { instances: [{ ...instance('active'), name: 'Neue Dienste' }] });
    await pass(1_000);
    await stream.greet();
    expect(await screen.findByRole('heading', { level: 2, name: 'Neue Dienste' })).toBeTruthy();
    expect(callsOf('GET /api/instances')).toBeGreaterThan(before);
  });

  it('says so when signing out fails, and goes on with fresh values', async () => {
    // Not part of jsdom; the end-to-end tests see where it leads.
    Element.prototype.scrollIntoView ??= () => {};
    await openOverview();
    await stream.greet();
    on('GET', '/api/auth/session', () => fail(502, 'BAD_GATEWAY'));
    submit('Abmelden');
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Abmelden hat nicht geklappt, du bist noch angemeldet. Bitte versuche es noch einmal.',
    );
    on('GET', '/api/instances', { instances: [{ ...instance('active'), name: 'Neue Dienste' }] });
    await act(async () =>
      (FakeEventSource.opened.at(-1) as FakeEventSource).emit('instance', {
        instanceId: 'x',
        status: 'active',
        health: 'ok',
        collectedAt: null,
        overdue: [],
      }),
    );
    expect(await screen.findByRole('heading', { level: 2, name: 'Neue Dienste' })).toBeTruthy();
  });

  it('repeats the report of what is on screen when only that got lost', async () => {
    const reports = () => callsOf('POST /api/stream/watch');
    on('GET', '/api/instances', { instances: [instance('active')] });
    on('POST', '/api/stream/watch', () => fail(502, 'BAD_GATEWAY'));
    await openOverview();
    await screen.findByRole('heading', { level: 2, name: 'Dienste' });
    await stream.greet();
    await pass(300);
    expect(reports()).toBe(1);
    await pass(5_000);
    expect(reports()).toBe(2);
    on('POST', '/api/stream/watch', { ok: true });
    await pass(5_000);
    expect(reports()).toBe(3);
    await pass(10_000);
    expect(reports()).toBe(3);
  });

  it('stays on the page while the session cannot be asked for', async () => {
    await openOverview();
    await stream.greet();
    on('GET', '/api/auth/session', () => fail(502, 'BAD_GATEWAY'));
    await stream.fail();
    await pass(1_000);
    await stream.fail();
    await pass(2_000);
    await stream.fail();
    expect(screen.getByRole('heading', { level: 1, name: 'Übersicht' })).toBeTruthy();
  });
});

describe('arranging the overview', () => {
  const SECOND = '7d2f7d3e-0000-4000-8000-000000000002';
  const titles = () => screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);

  beforeEach(() => {
    on('GET', '/api/auth/session', {
      ...signedIn('done'),
      user: { id: 2, username: 'eve', role: 'viewer', locale: null },
    });
    on('GET', '/api/instances', {
      instances: [instance('active'), { ...instance('active'), id: SECOND, name: 'Labor' }],
    });
  });

  it('moves, narrows and hides cards for the own account, viewers included', async () => {
    on('PUT', '/api/board', (body: unknown) => json({ layout: body }));
    renderAt('/');
    fireEvent.click(await screen.findByRole('button', { name: 'Anordnen' }));
    const title = await screen.findByRole('heading', { level: 2, name: 'Übersicht anordnen' });
    expect(document.activeElement).toBe(title);
    // At the end of the list the button stays focusable and does nothing.
    fireEvent.click(screen.getByRole('button', { name: 'Labor nach unten' }));
    expect(screen.queryByText('Labor: Platz 3 von 3')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Labor nach oben' }));
    expect((await screen.findByText('Labor: Platz 2 von 3')).getAttribute('role')).toBe('status');
    fireEvent.click(screen.getByLabelText('Labor mit halber Breite'));
    fireEvent.click(screen.getByLabelText('Dienste anzeigen'));
    expect(screen.queryByLabelText('Alarme anzeigen')).toBeNull();
    submit('Anordnung speichern');

    await waitFor(() => expect(titles()).toEqual(['Alarme', 'Labor']));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Anordnen' }));
    expect(calls.find((c) => c.key === 'PUT /api/board')?.body).toEqual({
      cards: [
        { id: 'alerts', width: 'full', hidden: false },
        { id: SECOND, width: 'half', hidden: false },
        { id: INSTANCE_ID, width: 'full', hidden: true },
      ],
    });
  });

  it('keeps the changes when saving fails, and drops them on cancel', async () => {
    on('PUT', '/api/board', () => fail(500, 'INTERNAL'));
    renderAt('/');
    fireEvent.click(await screen.findByRole('button', { name: 'Anordnen' }));
    fireEvent.click(await screen.findByLabelText('Dienste anzeigen'));
    submit('Anordnung speichern');
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect((screen.getByLabelText('Dienste anzeigen') as HTMLInputElement).checked).toBe(false);
    submit('Abbrechen');
    await waitFor(() => expect(titles()).toEqual(['Alarme', 'Dienste', 'Labor']));
  });

  it('says so when everything is hidden, and goes back to the default order', async () => {
    const hidden = [INSTANCE_ID, SECOND].map((id) => ({ id, width: 'full', hidden: true }));
    on('GET', '/api/board', { layout: { cards: hidden } });
    on('DELETE', '/api/board', { layout: null });
    renderAt('/');
    expect(await screen.findByText(/^Alle Integrationen sind ausgeblendet/)).toBeTruthy();
    submit('Anordnen');
    fireEvent.click(await screen.findByRole('button', { name: 'Zurücksetzen' }));
    await waitFor(() => expect(titles()).toEqual(['Alarme', 'Dienste', 'Labor']));
  });

  it('shows the default order when the arrangement cannot be loaded', async () => {
    on('GET', '/api/board', () => fail(500, 'INTERNAL'));
    renderAt('/');
    await waitFor(() => expect(titles()).toEqual(['Alarme', 'Dienste', 'Labor']));
    // Saving now would overwrite an arrangement nobody has seen.
    expect(screen.queryByRole('button', { name: 'Anordnen' })).toBeNull();
  });
});

describe('dashboard with plugin widgets', () => {
  beforeEach(() => {
    on('GET', '/api/auth/session', signedIn('done'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('offers the first integration to admins on an empty board', async () => {
    on('GET', '/api/instances', { instances: [instance('draft')] });
    renderAt('/');
    expect(
      await screen.findByText('Lege die erste Integration an, zum Beispiel Uptime-Prüfungen für deine Dienste.'),
    ).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Integration hinzufügen' }).getAttribute('href')).toBe('/onboarding');
  });

  it('loads the uptime widget, shows checks with status words and reports the instance as watched', async () => {
    on('GET', '/api/instances', { instances: [instance('active', 'failing')] });
    on('GET', `/api/entities?instanceId=${INSTANCE_ID}&kind=Service`, {
      entities: [
        {
          id: 7,
          instanceId: INSTANCE_ID,
          pluginId: 'uptime',
          kind: 'Service',
          externalId: 'web',
          name: 'Website',
          status: 'ok',
          statusReason: null,
          lastSeen: 1,
          attrs: { endpoint: 'https://rxf-sys.de/', responseMs: 42 },
          updatedAt: 1,
        },
        {
          id: 8,
          instanceId: INSTANCE_ID,
          pluginId: 'uptime',
          kind: 'Service',
          externalId: 'nas',
          name: 'NAS',
          status: 'crit',
          statusReason: 'CONNECTION_REFUSED',
          lastSeen: 1,
          attrs: { endpoint: 'http://10.0.0.5/', responseMs: null },
          updatedAt: 1,
        },
      ],
    });
    on('GET', RESPONSE_TIMES, {
      from: 0,
      stepMs: HALF_HOUR,
      series: [{ entityId: 7, unit: 'ms', values: [null, 40, 60] }],
    });
    on('POST', '/api/stream/watch', { ok: true });

    renderAt('/');
    expect(await screen.findByText('Abfragen schlagen fehl')).toBeTruthy();
    expect(await screen.findByText('1 von 2 erreichbar')).toBeTruthy();
    expect(screen.getByText('Gestört')).toBeTruthy();
    expect(screen.getByText('keine Antwort')).toBeTruthy();
    const history = 'Mittlere Antwortzeiten der letzten 24 Stunden: 40 bis 60 ms';
    expect(await screen.findByRole('img', { name: history })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Noch kein Verlauf der Antwortzeiten' })).toBeTruthy();

    await stream.greet();
    const reports = () => calls.filter((c) => c.key === 'POST /api/stream/watch').map((c) => c.body);
    await waitFor(() => expect(reports()).toEqual([{ connectionId: 'c'.repeat(22), instanceIds: [INSTANCE_ID] }]));

    // The server restarts while a report is on its way: it gets lost without an error, and is made again.
    on('POST', '/api/stream/watch', () => fail(502, 'BAD_GATEWAY'));
    await stream.greet('d'.repeat(22));
    await waitFor(() => expect(reports()).toHaveLength(2));
    on('POST', '/api/stream/watch', { ok: true });
    await stream.greet('e'.repeat(22));
    await waitFor(() => expect(reports().at(-1)).toMatchObject({ connectionId: 'e'.repeat(22) }));
  });

  it('loads the histories of an instance in one request, and again once their next step is due', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    on('GET', '/api/instances', { instances: [instance('active')] });
    const check = (id: number) => ({
      id,
      instanceId: INSTANCE_ID,
      pluginId: 'uptime',
      kind: 'Service',
      externalId: `check-${id}`,
      name: `Check ${id}`,
      status: 'ok',
      statusReason: null,
      lastSeen: 1,
      attrs: {},
      updatedAt: 1,
    });
    const history = (entityId: number) => ({ entityId, unit: 'ms', values: [40, 50] });
    on('GET', `/api/entities?instanceId=${INSTANCE_ID}&kind=Service`, { entities: [check(7), check(8)] });
    on('GET', RESPONSE_TIMES, { from: 0, stepMs: HALF_HOUR, series: [history(7), history(8)] });
    on('POST', '/api/stream/watch', { ok: true });
    renderAt('/');
    expect(await screen.findAllByRole('img', { name: /^Mittlere Antwortzeiten/ })).toHaveLength(2);

    const requests = () => calls.filter((c) => c.key.includes('/api/metrics/')).length;
    const report = async (instanceId: string) => {
      const source = FakeEventSource.opened.at(-1) as FakeEventSource;
      await act(async () => source.emit('metrics', { instanceId }));
      return requests();
    };
    expect(requests()).toBe(1);
    vi.setSystemTime(Date.now() + HALF_HOUR - 1_000);
    expect(await report(INSTANCE_ID)).toBe(1);
    vi.setSystemTime(Date.now() + 1_000);
    expect(await report('00000000-0000-4000-8000-000000000009')).toBe(1);
    expect(await report(INSTANCE_ID)).toBe(2);
    expect(await report(INSTANCE_ID)).toBe(2);
  });

  it('marks paused instances and keeps viewers away from onboarding', async () => {
    on('GET', '/api/auth/session', {
      ...signedIn('done'),
      user: { id: 2, username: 'eve', role: 'viewer', locale: null },
    });
    on('GET', '/api/instances', { instances: [instance('paused')] });
    on('GET', `/api/entities?instanceId=${INSTANCE_ID}&kind=Service`, { entities: [] });
    const router = renderAt('/onboarding');
    expect(await screen.findByText('Pausiert')).toBeTruthy();
    expect(router.state.location.pathname).toBe('/');
    expect(screen.queryByRole('link', { name: 'Integration hinzufügen' })).toBeNull();
    expect(await screen.findByText('Noch keine Messwerte. Die erste Prüfung läuft gleich.')).toBeTruthy();
  });
});

describe('onboarding', () => {
  const certificate = {
    origin: 'https://10.0.0.2:8006',
    leafSha256: 'ab'.repeat(32),
    spkiSha256: 'cd'.repeat(32),
    subject: 'CN=pve',
    issuer: 'CN=pve',
    subjectAltName: 'IP Address:10.0.0.2',
    validTo: 'Jan  1 00:00:00 2030 GMT',
    trusted: false,
  };

  beforeEach(() => {
    on('GET', '/api/auth/session', signedIn('done'));
    on('GET', '/api/plugins/catalog', {
      plugins: [
        {
          id: 'uptime',
          name: { de: 'Uptime', en: 'Uptime' },
          description: { de: 'Eigene Prüfungen per HTTP(S).', en: 'x' },
          category: 'monitoring',
          icon: 'activity',
          version: '0.1.0',
          multiInstance: false,
        },
      ],
    });
  });

  it('creates a draft, trusts a self-signed certificate, and activates after a passing test', async () => {
    let active = false;
    on('GET', '/api/instances', () => json({ instances: active ? [instance('active')] : [] }));
    on('POST', '/api/instances', (body: unknown) =>
      json(instance('draft', 'idle', (body as { config: Record<string, unknown> }).config), 201),
    );
    on(`PATCH`, `/api/instances/${INSTANCE_ID}`, (body: unknown) =>
      json(instance('draft', 'idle', (body as { config: Record<string, unknown> }).config)),
    );
    let tests = 0;
    on('POST', `/api/instances/${INSTANCE_ID}/test`, () => {
      tests += 1;
      return tests === 1
        ? json({
            ok: false,
            capabilities: [{ id: 'check:PVE', status: 'failed', code: 'TLS_SELF_SIGNED', message: 'untrusted' }],
            tls: [certificate],
          })
        : json({ ok: true, capabilities: [{ id: 'check:PVE', status: 'ok', message: 'HTTP 200, 12 ms' }] });
    });
    on('POST', `/api/instances/${INSTANCE_ID}/activate`, () => {
      active = true;
      return json(instance('active'));
    });
    on('GET', `/api/entities?instanceId=${INSTANCE_ID}&kind=Service`, { entities: [] });

    const router = renderAt('/onboarding');
    expect(await screen.findByText('Schritt 1 von 3')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Uptime auswählen' }));

    const save = await screen.findByRole('button', { name: 'Speichern und prüfen' });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    await screen.findByLabelText('Name');
    type('Name', 'PVE');
    type('URL', 'ftp://wrong');
    expect(await screen.findByText('Die URL muss mit http:// oder https:// beginnen.')).toBeTruthy();
    type('URL', 'https://10.0.0.2:8006/');
    await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(save);

    expect(await screen.findByText('Die Konfiguration hat Fehler. Korrigiere sie und prüfe erneut.')).toBeTruthy();
    expect(screen.getByText('Zertifikat von https://10.0.0.2:8006')).toBeTruthy();
    expect(screen.getByText(/^ab:ab:ab/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Aktivieren' }) as HTMLButtonElement).disabled).toBe(true);
    expect(calls.find((c) => c.key === 'POST /api/instances')?.body).toEqual({
      pluginId: 'uptime',
      name: 'Uptime',
      config: {
        checks: [{ name: 'PVE', url: 'https://10.0.0.2:8006/', method: 'GET' }],
        slowThresholdMs: 800,
        allowBlockedTargets: false,
      },
    });

    submit('Diesem Zertifikat vertrauen');
    expect(
      await screen.findByText('Die Verbindung passt. Nach dem Aktivieren laufen die Abfragen regelmäßig.'),
    ).toBeTruthy();
    const patch = calls.find((c) => c.key === `PATCH /api/instances/${INSTANCE_ID}`)?.body as {
      config: { checks: unknown[] };
    };
    expect(patch.config.checks[0]).toEqual({
      name: 'PVE',
      url: 'https://10.0.0.2:8006/',
      method: 'GET',
      tlsMode: 'pin-leaf',
      pinSha256: 'ab'.repeat(32),
    });

    submit('Aktivieren');
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
  });

  it('shows a single-instance plugin as already set up', async () => {
    on('GET', '/api/instances', { instances: [instance('active')] });
    renderAt('/onboarding');
    expect(await screen.findByText('Schon eingerichtet')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Uptime auswählen' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('managing integrations', () => {
  const stored = {
    checks: [{ name: 'PVE', url: 'https://10.0.0.2:8006/', method: 'GET' }],
    slowThresholdMs: 800,
    allowBlockedTargets: false,
  };
  const plugin = (id: string, name: string, multiInstance: boolean) => ({
    id,
    name: { de: name, en: name },
    description: { de: 'x', en: 'x' },
    category: 'monitoring',
    icon: 'activity',
    version: '0.1.0',
    multiInstance,
  });

  beforeEach(() => {
    on('GET', '/api/auth/session', signedIn('done'));
    on('GET', '/api/plugins/catalog', {
      plugins: [plugin('uptime', 'Uptime', false), plugin('unifi-network', 'UniFi Network', true)],
    });
  });

  it('lists every instance with its state in words, and pauses and resumes', async () => {
    let status: 'active' | 'paused' = 'active';
    on('GET', '/api/instances', () =>
      json({ instances: [instance(status, status === 'active' ? 'failing' : 'idle')] }),
    );
    on('POST', `/api/instances/${INSTANCE_ID}/pause`, () => {
      status = 'paused';
      return json(instance('paused', 'idle'));
    });
    on('POST', `/api/instances/${INSTANCE_ID}/resume`, () => fail(409, 'INVALID_STATE'));
    const router = renderAt('/');
    await follow('Einstellungen');
    expect(await screen.findByText('Uptime · Aktiv · Abfragen schlagen fehl')).toBeTruthy();
    expect(router.state.location.pathname).toBe('/settings/integrations');

    submit('Dienste pausieren');
    expect(await screen.findByText('Uptime · Pausiert')).toBeTruthy();
    submit('Dienste fortsetzen');
    expect(await screen.findByRole('alert')).toBeTruthy();
  });

  it('edits a running instance: prefilled form, immediate effect, then back to the list', async () => {
    on('GET', '/api/instances', { instances: [instance('active', 'ok', stored)] });
    on('PATCH', `/api/instances/${INSTANCE_ID}`, instance('active', 'ok', stored));
    on('POST', `/api/instances/${INSTANCE_ID}/test`, { ok: true, capabilities: [] });
    const router = renderAt(`/settings/integrations/${INSTANCE_ID}`);
    expect(await screen.findByRole('heading', { level: 1, name: 'Dienste bearbeiten' })).toBeTruthy();
    expect(screen.queryByText(/Schritt/)).toBeNull();
    expect(((await screen.findByLabelText('URL')) as HTMLInputElement).value).toBe('https://10.0.0.2:8006/');
    type('Name der Integration', 'Webdienste');
    submit('Speichern und prüfen');

    expect(await screen.findByText('Die Verbindung passt. Die Änderungen gelten bereits.')).toBeTruthy();
    expect(calls.find((c) => c.key.startsWith('PATCH'))?.body).toEqual({ name: 'Webdienste', config: {} });
    expect(screen.queryByRole('button', { name: 'Aktivieren' })).toBeNull();
    fireEvent.click(screen.getByRole('link', { name: 'Fertig' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/settings/integrations'));
  });

  it('sends null for an optional field that was cleared, and lets a failed check be left', async () => {
    const config = { host: 'udm.lan', port: 8443, tlsMode: 'system' };
    const unifi = { ...instance('active', 'ok', config), pluginId: 'unifi-network' };
    on('GET', '/api/instances', { instances: [unifi] });
    on('PATCH', `/api/instances/${INSTANCE_ID}`, unifi);
    on('POST', `/api/instances/${INSTANCE_ID}/test`, { ok: false, capabilities: [] });
    renderAt(`/settings/integrations/${INSTANCE_ID}`);
    fireEvent.change(await screen.findByLabelText(/^Port/), { target: { value: '' } });
    submit('Speichern und prüfen');
    expect(await screen.findByText(/^Die Änderungen sind gespeichert, aber die Prüfung/)).toBeTruthy();
    expect(calls.find((c) => c.key.startsWith('PATCH'))?.body).toEqual({
      name: 'Dienste',
      config: { port: null },
    });
    expect(screen.getByRole('link', { name: 'Fertig' })).toBeTruthy();
  });

  it('continues a draft from the catalog and activates it', async () => {
    on('GET', '/api/instances', { instances: [instance('draft', 'idle', stored)] });
    on('PATCH', `/api/instances/${INSTANCE_ID}`, instance('draft', 'idle', stored));
    on('POST', `/api/instances/${INSTANCE_ID}/test`, { ok: true, capabilities: [] });
    on('POST', `/api/instances/${INSTANCE_ID}/activate`, instance('active', 'ok', stored));
    const router = renderAt('/onboarding');
    fireEvent.click(await screen.findByRole('link', { name: 'Integrationen verwalten' }));
    fireEvent.click(await screen.findByRole('link', { name: 'Einrichtung von Dienste fortsetzen' }));
    expect(await screen.findByText('Schritt 2 von 3')).toBeTruthy();
    await screen.findByLabelText('URL');
    submit('Speichern und prüfen');
    fireEvent.click(await screen.findByRole('button', { name: 'Aktivieren' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
  });

  it('removes a running instance only after its name was typed and the identity confirmed', async () => {
    let gone = false;
    let confirmed = false;
    on('GET', '/api/instances', () => json({ instances: gone ? [] : [instance('active')] }));
    on('POST', '/api/auth/reauth', () => {
      confirmed = true;
      return json({ elevatedUntil: 1 });
    });
    on('DELETE', `/api/instances/${INSTANCE_ID}`, () => {
      if (!confirmed) return fail(403, 'REAUTH_REQUIRED');
      gone = true;
      return json({ ok: true });
    });
    renderAt('/settings/integrations');
    fireEvent.click(await screen.findByRole('button', { name: 'Dienste entfernen' }));
    const dialog = await screen.findByRole('dialog', { name: 'Dienste entfernen?' });
    const remove = within(dialog).getByRole('button', { name: 'Endgültig entfernen' }) as HTMLButtonElement;
    expect(remove.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText('Zum Bestätigen „Dienste“ eintippen'), {
      target: { value: 'Dienste' },
    });
    fireEvent.click(remove);

    const reauth = await screen.findByRole('dialog', { name: 'Identität bestätigen' });
    fireEvent.change(within(reauth).getByLabelText('Passwort'), { target: { value: 'pw' } });
    fireEvent.change(within(reauth).getByLabelText('Code aus der App oder Backup-Code'), {
      target: { value: '123456' },
    });
    fireEvent.click(within(reauth).getByRole('button', { name: 'Bestätigen' }));
    expect(await screen.findByText('„Dienste“ wurde entfernt.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Dienste entfernen' })).toBeNull();
    expect(await screen.findByText('Noch keine Integrationen eingerichtet.')).toBeTruthy();
  });

  it('discards a draft without typing, and keeps it when the dialog is cancelled', async () => {
    on('GET', '/api/instances', { instances: [instance('draft')] });
    on('DELETE', `/api/instances/${INSTANCE_ID}`, () => fail(500, 'INTERNAL'));
    renderAt('/settings/integrations');
    fireEvent.click(await screen.findByRole('button', { name: 'Dienste entfernen' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Endgültig entfernen' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    submit('Abbrechen');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls.filter((c) => c.key.startsWith('DELETE'))).toHaveLength(1);
  });

  it('records test data as a file after the identity was confirmed, and names what failed', async () => {
    const recordable = { ...instance('active', 'ok', stored), recordable: true };
    on('GET', '/api/instances', { instances: [recordable] });
    const sent = { collector: 'a', method: 'GET', path: '/x', query: {} };
    let confirmed = false;
    on('POST', '/api/auth/reauth', () => {
      confirmed = true;
      return json({ elevatedUntil: 1 });
    });
    on('POST', `/api/instances/${INSTANCE_ID}/recording`, () =>
      confirmed
        ? json({
            format: 1,
            plugin: { id: 'uptime', version: '0.1.0' },
            recordedAt: Date.UTC(2026, 11, 24),
            collectors: [
              { id: 'a', ok: true },
              { id: 'b', ok: false, code: 'HTTP_TIMEOUT' },
            ],
            exchanges: [
              { ...sent, status: 200, headers: {}, json: { name: 'text-1' } },
              { ...sent, error: 'HTTP_TIMEOUT' },
            ],
          })
        : fail(403, 'REAUTH_REQUIRED'),
    );
    const blobs: Blob[] = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      blobs.push(blob as Blob);
      return 'blob:x';
    });
    const files: string[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      files.push(this.download);
    });
    renderAt(`/settings/integrations/${INSTANCE_ID}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Aufnehmen und herunterladen' }));
    const reauth = await screen.findByRole('dialog', { name: 'Identität bestätigen' });
    fireEvent.change(within(reauth).getByLabelText('Passwort'), { target: { value: 'pw' } });
    fireEvent.change(within(reauth).getByLabelText('Code aus der App oder Backup-Code'), {
      target: { value: '123456' },
    });
    fireEvent.click(within(reauth).getByRole('button', { name: 'Bestätigen' }));

    expect(await screen.findByText(/^Heruntergeladen: 2026-12-24-uptime-recording.json, Antworten: 1/)).toBeTruthy();
    expect(screen.getByText(/b \(HTTP_TIMEOUT\)/)).toBeTruthy();
    expect(files).toEqual(['2026-12-24-uptime-recording.json']);
    expect(JSON.parse(await (blobs[0] as Blob).text())).toMatchObject({ format: 1, exchanges: [{ status: 200 }, {}] });

    on('POST', `/api/instances/${INSTANCE_ID}/recording`, () => fail(409, 'RECORDING_RUNNING'));
    fireEvent.click(screen.getByRole('button', { name: 'Aufnehmen und herunterladen' }));
    expect(await screen.findByText('Es läuft schon eine Aufnahme. Warte, bis sie fertig ist.')).toBeTruthy();
    expect(files).toHaveLength(1);
    click.mockRestore();
    vi.restoreAllMocks();
  });

  it('offers no recording for drafts and for plugins without one', async () => {
    for (const shown of [
      instance('active', 'ok', stored),
      { ...instance('draft', 'idle', stored), recordable: true },
    ]) {
      on('GET', '/api/instances', { instances: [shown] });
      renderAt(`/settings/integrations/${INSTANCE_ID}`);
      expect(await screen.findByLabelText('URL')).toBeTruthy();
      expect(screen.queryByRole('heading', { name: 'Testdaten aufnehmen' })).toBeNull();
      cleanup();
    }
  });

  it('says so when the integration is gone, and keeps viewers out', async () => {
    on('GET', '/api/instances', { instances: [] });
    renderAt(`/settings/integrations/${INSTANCE_ID}`);
    expect(await screen.findByText('Diese Integration gibt es nicht mehr.')).toBeTruthy();
    cleanup();

    const session = signedIn('done');
    on('GET', '/api/auth/session', { ...session, user: { ...session.user, role: 'viewer' } });
    for (const path of ['/settings/integrations', `/settings/integrations/${INSTANCE_ID}`]) {
      const router = renderAt(path);
      await waitFor(() => expect(router.state.location.pathname).toBe('/'));
      cleanup();
    }
  });
});

describe('managing accounts', () => {
  const account = (id: number, username: string, over: Record<string, unknown> = {}) => ({
    id,
    username,
    role: 'viewer',
    status: 'active',
    mfa: true,
    createdAt: 0,
    ...over,
  });
  let users: ReturnType<typeof account>[];

  beforeEach(() => {
    users = [account(1, 'robin', { role: 'admin' }), account(2, 'mara')];
    on('GET', '/api/auth/session', signedIn('done'));
    on('GET', '/api/instances', { instances: [] });
    on('GET', '/api/users', () => json({ users }));
  });

  it('creates an account and shows its password once', async () => {
    on('POST', '/api/users', (body: unknown) => {
      const { username, role } = body as { username: string; role: string };
      if (username === 'mara') return fail(409, 'USERNAME_TAKEN');
      const user = account(3, username, { role, mfa: false });
      users = [...users, user];
      return json({ user, password: 'AAAAA-BBBBB' }, 201);
    });
    renderAt('/');
    await follow('Einstellungen');
    await follow('Konten');
    const name = await screen.findByLabelText('Benutzername');
    fireEvent.change(name, { target: { value: 'mara' } });
    submit('Konto anlegen');
    expect((await screen.findByRole('alert')).textContent).toBe('Diesen Benutzernamen gibt es schon.');

    fireEvent.change(name, { target: { value: 'tom' } });
    fireEvent.change(screen.getByLabelText('Rolle'), { target: { value: 'operator' } });
    submit('Konto anlegen');
    expect(await screen.findByText('AAAAA-BBBBB')).toBeTruthy();
    expect(await screen.findByText('Operator · Aktiv · 2FA fehlt noch')).toBeTruthy();
    expect(calls.filter((c) => c.key === 'POST /api/users').at(-1)?.body).toEqual({
      username: 'tom',
      role: 'operator',
    });

    submit('Passwort ausblenden');
    expect(screen.queryByText('AAAAA-BBBBB')).toBeNull();
  });

  it('changes role and status after a confirmation, and never offers that for the own account', async () => {
    on('PATCH', '/api/users/2', (body: unknown) => {
      users = users.map((user) => (user.id === 2 ? { ...user, ...(body as object) } : user));
      return json(users[1]);
    });
    renderAt('/settings/accounts');
    expect(await screen.findByText('Du')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /robin/ })).toBeNull();

    submit('Rolle von mara ändern');
    const dialog = screen.getByRole('dialog', { name: 'Rolle von mara ändern' });
    const confirm = within(dialog).getByRole('button', { name: 'Rolle ändern' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText('Rolle'), { target: { value: 'operator' } });
    fireEvent.click(confirm);
    expect(await screen.findByText('Rolle von „mara“ geändert.')).toBeTruthy();
    expect(await screen.findByText('Operator · Aktiv · 2FA eingerichtet')).toBeTruthy();

    submit('mara deaktivieren');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Abbrechen' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    submit('mara deaktivieren');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Deaktivieren' }));
    expect(await screen.findByText('„mara“ ist deaktiviert.')).toBeTruthy();
    submit('mara aktivieren');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Aktivieren' }));
    expect(await screen.findByText('„mara“ ist wieder aktiv.')).toBeTruthy();
    expect(calls.filter((c) => c.key === 'PATCH /api/users/2').map((c) => c.body)).toEqual([
      { role: 'operator' },
      { status: 'disabled' },
      { status: 'active' },
    ]);
  });

  it('resets password and second factor, and reports a refusal', async () => {
    on('POST', '/api/users/2/reset-password', () => json({ user: users[1], password: 'CCCCC-DDDDD' }));
    let gone = false;
    on('POST', '/api/users/2/reset-2fa', () => (gone ? json(users[1]) : fail(404, 'USER_NOT_FOUND')));
    renderAt('/settings/accounts');
    await screen.findByText('mara');
    submit('Passwort von mara zurücksetzen');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Passwort zurücksetzen' }));
    expect(await screen.findByText('CCCCC-DDDDD')).toBeTruthy();
    // The next change takes the password off the screen, too.

    submit('2FA von mara zurücksetzen');
    expect(screen.queryByText('CCCCC-DDDDD')).toBeNull();
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '2FA zurücksetzen' }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe('Dieses Konto gibt es nicht mehr.');
    gone = true;
    fireEvent.click(within(dialog).getByRole('button', { name: '2FA zurücksetzen' }));
    expect(await screen.findByText('2FA von „mara“ zurückgesetzt.')).toBeTruthy();
  });

  it('keeps everyone but admins out', async () => {
    on('GET', '/api/auth/session', {
      ...signedIn('done'),
      user: { id: 2, username: 'mara', role: 'operator', locale: null },
    });
    const router = renderAt('/settings/accounts');
    await screen.findByRole('heading', { level: 1, name: 'Übersicht' });
    expect(router.state.location.pathname).toBe('/');
  });

  it('changes the own password', async () => {
    let weak = true;
    on('POST', '/api/auth/password', () =>
      weak ? fail(400, 'WEAK_PASSWORD', { problem: 'too_short' }) : json({ ok: true }),
    );
    renderAt('/settings/security');
    const field = (await screen.findByLabelText('Neues Passwort')) as HTMLInputElement;
    fireEvent.change(field, { target: { value: 'short' } });
    submit('Passwort ändern');
    expect((await screen.findByRole('alert')).textContent).toBe('Das Passwort ist zu kurz: mindestens 12 Zeichen.');
    weak = false;
    fireEvent.change(field, { target: { value: 'a much better password' } });
    submit('Passwort ändern');
    expect(await screen.findByText('Passwort geändert. Andere Geräte sind abgemeldet.')).toBeTruthy();
    expect(field.value).toBe('');
  });
});

describe('audit log', () => {
  const entry = (id: number, over: Record<string, unknown> = {}) => ({
    id,
    ts: 0,
    event: 'auth.login',
    result: 'success',
    actorId: 1,
    actorName: 'robin',
    actorIp: '10.0.0.2',
    targetType: null,
    targetId: null,
    targetName: null,
    details: {},
    ...over,
  });

  beforeEach(() => {
    on('GET', '/api/auth/session', signedIn('done'));
    on('GET', '/api/instances', { instances: [] });
    on('GET', '/api/users', {
      users: [{ id: 1, username: 'robin', role: 'admin', status: 'active', mfa: true, createdAt: 0 }],
    });
    on('GET', '/api/audit?', { entries: [entry(9)], nextBefore: null });
  });

  it('shows entries in words with their details, and loads older ones', async () => {
    on('GET', '/api/audit?', {
      entries: [
        entry(9, { event: 'user.updated', targetName: 'mara', details: { role: { from: 'viewer', to: 'admin' } } }),
        entry(8, { result: 'failure', actorId: null, actorName: null, details: { unknownUser: true } }),
        entry(7, { event: 'plugin.brand_new', actorId: 4, actorName: null }),
      ],
      nextBefore: 7,
    });
    on('GET', '/api/audit?before=7', { entries: [entry(6, { event: 'setup.completed' })], nextBefore: null });
    renderAt('/');
    await follow('Protokoll');
    const list = await screen.findByRole('list', { name: 'Protokoll' });
    const text = () =>
      within(list)
        .getAllByRole('listitem')
        .map((item) => item.textContent);
    expect(text()[0]).toMatch(/^Konto geändert.*robin · 10\.0\.0\.2 · → mara.*\{"from":"viewer","to":"admin"\}/);
    expect(text()[1]).toMatch(/^AnmeldungFehlgeschlagen.*Nicht angemeldet.*unknownUser/);
    expect(text()[2]).toMatch(/^plugin\.brand_new.*#4/);
    submit('Ältere laden');
    await waitFor(() => expect(text()).toHaveLength(4));
    expect(screen.queryByRole('button', { name: 'Ältere laden' })).toBeNull();
  });

  it('filters the list and the download alike', async () => {
    on('GET', '/api/audit?area=action&result=denied&actor=1', { entries: [], nextBefore: null });
    renderAt('/audit');
    await screen.findByRole('option', { name: 'robin' });
    fireEvent.change(screen.getByLabelText('Bereich'), { target: { value: 'action' } });
    fireEvent.change(screen.getByLabelText('Ergebnis'), { target: { value: 'denied' } });
    fireEvent.change(screen.getByLabelText('Konto'), { target: { value: '1' } });
    expect(await screen.findByText('Keine Einträge für diese Auswahl.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Als CSV laden' }).getAttribute('href')).toBe(
      '/api/audit/export?area=action&result=denied&actor=1&format=csv',
    );
    for (const label of ['Bereich', 'Ergebnis', 'Konto']) {
      fireEvent.change(screen.getByLabelText(label), { target: { value: '' } });
    }
    expect(await screen.findByRole('list', { name: 'Protokoll' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Zeitraum'), { target: { value: '7' } });
    const href = screen.getByRole('link', { name: 'Als JSON laden' }).getAttribute('href') ?? '';
    const from = Number(new URL(href, 'http://x').searchParams.get('from'));
    expect(Math.abs(Date.now() - 7 * 86_400_000 - from)).toBeLessThan(10_000);
  });

  it('keeps everyone but admins out', async () => {
    on('GET', '/api/auth/session', {
      ...signedIn('done'),
      user: { id: 2, username: 'mara', role: 'operator', locale: null },
    });
    renderAt('/audit');
    await screen.findByRole('heading', { level: 1, name: 'Übersicht' });
    expect(screen.queryByRole('link', { name: 'Protokoll' })).toBeNull();
  });
});

describe('instance settings', () => {
  const stored = {
    name: 'rxf-sys Control',
    timeZone: null as string | null,
    retentionDays: { raw: 2, fiveMinutes: 30, hourly: 365 },
  };
  const saveButton = () => screen.getByRole('button', { name: 'Speichern' }) as HTMLButtonElement;

  beforeEach(() => {
    on('GET', '/api/auth/session', signedIn('done'));
    on('GET', '/api/instances', { instances: [] });
    on('GET', '/api/settings', stored);
  });

  it('saves name, time zone and retention, and applies them to the shell at once', async () => {
    let saved = { name: stored.name, timeZone: stored.timeZone };
    on('GET', '/api/auth/session', () => json({ ...signedIn('done'), instance: saved }));
    on('PUT', '/api/settings', (body: unknown) => {
      saved = body as typeof saved;
      return json(body);
    });
    renderAt('/');
    await follow('Einstellungen');
    await follow('Instanz');
    await screen.findByLabelText('Name');
    expect(document.title).toBe('rxf-sys Control');
    type('Name', 'Heimserver');
    type('Zeitzone', 'Pacific/Auckland');
    type('Einzelne Messwerte', '7');
    expect(screen.queryByText(/Eine Frist wird kürzer/)).toBeNull();
    submit('Speichern');
    expect(await screen.findByText('Gespeichert.')).toBeTruthy();
    expect(calls.find((call) => call.key === 'PUT /api/settings')?.body).toEqual({
      name: 'Heimserver',
      timeZone: 'Pacific/Auckland',
      retentionDays: { raw: 7, fiveMinutes: 30, hourly: 365 },
    });
    await waitFor(() => expect(document.title).toBe('Heimserver'));
    expect(screen.getByRole('banner').textContent).toContain('Heimserver');
    expect(formatDateTime(Date.UTC(2026, 0, 1, 12))).toBe('02.01.2026, 01:00');
  });

  it('refuses values out of range and warns before a shorter retention', async () => {
    renderAt('/settings/instance');
    await screen.findByLabelText('Name');
    type('5-Minuten-Werte', '13');
    expect(saveButton().disabled).toBe(true);
    type('5-Minuten-Werte', '');
    expect(saveButton().disabled).toBe(true);
    type('5-Minuten-Werte', '14');
    expect(saveButton().disabled).toBe(false);
    expect(screen.getByText(/Eine Frist wird kürzer/)).toBeTruthy();
    on('PUT', '/api/settings', () => fail(400, 'VALIDATION_FAILED'));
    submit('Speichern');
    expect((await screen.findByRole('alert')).textContent).toBe('Bitte prüfe die Eingaben.');
  });

  it('keeps a time zone this browser does not know, and says so', async () => {
    on('GET', '/api/auth/session', { ...signedIn('done'), instance: { name: 'X', timeZone: 'Mars/Olympus' } });
    on('GET', '/api/settings', { ...stored, timeZone: 'Mars/Olympus' });
    renderAt('/settings/instance');
    expect(((await screen.findByLabelText('Zeitzone')) as HTMLSelectElement).value).toBe('Mars/Olympus');
    expect(screen.getByText(/Dieser Browser kennt die Zeitzone nicht/)).toBeTruthy();
    expect(formatDateTime(0)).toBe(
      new Intl.DateTimeFormat('de-DE', { dateStyle: 'medium', timeStyle: 'short' }).format(0),
    );
  });

  it('keeps everyone but admins out', async () => {
    on('GET', '/api/auth/session', {
      ...signedIn('done'),
      user: { id: 2, username: 'mara', role: 'operator', locale: null },
    });
    const router = renderAt('/settings/instance');
    await screen.findByRole('heading', { level: 1, name: 'Übersicht' });
    expect(router.state.location.pathname).toBe('/');
  });
});

describe('alerts', () => {
  const alert = (id: number, over: Record<string, unknown> = {}) => ({
    id,
    ruleId: 'core-outage',
    ruleName: null,
    ruleOrigin: 'core/outage',
    severity: 'crit',
    condition: { type: 'outage', kinds: ['Service'] },
    instanceId: INSTANCE_ID,
    instanceName: 'Dienste',
    entityId: id,
    targetName: `Ziel ${id}`,
    value: null,
    unit: null,
    since: 0,
    acknowledgedAt: null,
    acknowledgedBy: null,
    ...over,
  });
  const outageRule = {
    id: 'core-outage',
    origin: 'core/outage',
    name: null,
    enabled: true,
    severity: 'crit',
    forSeconds: 180,
    instanceId: null,
    condition: { type: 'outage', kinds: ['Host', 'Service'] },
  };
  const cpuRule = {
    id: 'r-1',
    origin: 'user',
    name: 'CPU hoch',
    enabled: false,
    severity: 'warn',
    forSeconds: 600,
    instanceId: INSTANCE_ID,
    condition: { type: 'threshold', metric: 'pve.cpu_pct', operator: 'above', value: 90 },
  };
  const expiryRule = {
    ...outageRule,
    id: 'core-expiry',
    origin: 'core/expiry',
    severity: 'warn',
    forSeconds: 0,
    condition: { type: 'expiry', days: 14 },
  };
  const bodyOf = (key: string) => calls.find((call) => call.key === key)?.body;

  beforeEach(() => {
    on('GET', '/api/auth/session', signedIn('done'));
    on('GET', '/api/instances', { instances: [instance('active')] });
    on('GET', `/api/entities?instanceId=${INSTANCE_ID}&kind=Service`, { entities: [] });
    on('GET', '/api/alerts/events', { events: [] });
    on('GET', '/api/alert-rules', {
      rules: [outageRule, expiryRule, cpuRule],
      metrics: [
        { name: 'pve.cpu_pct', unit: '%' },
        { name: 'uptime.status', unit: '' },
      ],
    });
  });

  it('shows on the overview what is firing, and updates live', async () => {
    on('GET', '/api/alerts', {
      alerts: [
        alert(1),
        alert(2, { severity: 'warn', condition: { type: 'expiry', days: 14 }, value: 6, unit: 'd' }),
        alert(3, { condition: { type: 'expiry', days: 14 }, value: -1, unit: 'd' }),
        alert(4, { ruleName: 'CPU hoch', condition: cpuRule.condition, value: 95.5, unit: '%', acknowledgedAt: 1 }),
      ],
    });
    renderAt('/');
    const list = await screen.findByRole('list', { name: 'Alarme' });
    const text = within(list)
      .getAllByRole('listitem')
      .map((item) => item.textContent);
    expect(text[0]).toMatch(/^Ziel 1Kritisch.*Ausfall · Dienste · seit 01\.01\.1970/);
    expect(text[1]).toMatch(/^Ziel 2Warnung.*Tage bis zum Ablauf: 6/);
    expect(text[2]).toMatch(/Abgelaufen/);
    expect(text[3]).toMatch(/CPU hoch: 95,5 %.*übernommen von einem gelöschten Konto/);

    on('POST', '/api/alerts/1/acknowledge', () => fail(404, 'ALERT_NOT_FOUND'));
    submit('Alarm für Ziel 1 übernehmen');
    expect((await screen.findByRole('alert')).textContent).toBe('Diesen Alarm gibt es nicht mehr.');
    on('POST', '/api/alerts/1/acknowledge', () => {
      on('GET', '/api/alerts', { alerts: [alert(1, { acknowledgedAt: 1, acknowledgedBy: 'robin' })] });
      return json({ ok: true });
    });
    submit('Alarm für Ziel 1 übernehmen');
    expect(await screen.findByText(/übernommen von robin/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /übernehmen/ })).toBeNull();

    on('GET', '/api/alerts', { alerts: [] });
    (FakeEventSource.opened[0] as FakeEventSource).emit('alerts', {});
    expect(await screen.findByText('Keine Alarme.')).toBeTruthy();
  });

  it('lets viewers read alerts and history, but nothing else', async () => {
    on('GET', '/api/auth/session', {
      ...signedIn('done'),
      user: { id: 2, username: 'eve', role: 'viewer', locale: null },
    });
    on('GET', '/api/alerts', { alerts: [alert(1)] });
    const event = {
      id: 1,
      ts: 0,
      ruleId: null,
      ruleName: 'CPU hoch',
      ruleOrigin: 'user',
      severity: 'warn',
      instanceName: 'Dienste',
      targetName: 'pve1',
      userName: null,
    };
    on('GET', '/api/alerts/events', {
      events: [
        { ...event, id: 2, type: 'acknowledged', userName: 'robin' },
        { ...event, type: 'fired' },
        { ...event, id: 3, type: 'fired', targetName: 'Dienste' },
      ],
    });
    renderAt('/');
    expect(await screen.findByText('Ziel 1')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /übernehmen/ })).toBeNull();
    fireEvent.click(screen.getByRole('link', { name: 'Verlauf' }));
    const list = await screen.findByRole('list', { name: 'Verlauf' });
    const items = within(list).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual([
      expect.stringMatching(/^pve1Übernommen.*CPU hoch · Dienste · robin$/),
      expect.stringMatching(/^pve1Ausgelöst.*CPU hoch · Dienste$/),
      // About the integration itself.
      expect.stringMatching(/^DiensteAusgelöst.*CPU hoch$/),
    ]);
    expect(screen.queryByRole('heading', { name: 'Regeln' })).toBeNull();
    expect(calls.some((call) => call.key === 'GET /api/alert-rules')).toBe(false);
  });

  it('describes the rules, switches them and edits a shipped one', async () => {
    renderAt('/alerts/rules');
    const list = await screen.findByRole('list', { name: 'Regeln' });
    const text = within(list)
      .getAllByRole('listitem')
      .map((item) => item.textContent);
    expect(text[0]).toMatch(/^AusfallKritischHosts, Dienste · länger als 3 min/);
    expect(text[1]).toMatch(/^Zertifikat läuft abWarnungweniger als 14 Tage/);
    expect(text[2]).toMatch(/^CPU hochAuspve\.cpu_pct über 90 · länger als 10 min · /);

    on('PUT', '/api/alert-rules/r-1', { ...cpuRule, enabled: true });
    submit('Regel „CPU hoch“ einschalten');
    const { id: _id, origin: _origin, ...cpuRequest } = cpuRule;
    await waitFor(() => expect(bodyOf('PUT /api/alert-rules/r-1')).toEqual({ ...cpuRequest, enabled: true }));

    submit('Regel „Ausfall“ bearbeiten');
    const dialog = within(await screen.findByRole('dialog', { name: 'Regel „Ausfall“ bearbeiten' }));
    expect(dialog.queryByLabelText('Name')).toBeNull();
    expect(dialog.queryByRole('button', { name: 'Regel entfernen' })).toBeNull();
    fireEvent.click(dialog.getByLabelText('Hosts'));
    fireEvent.click(dialog.getByLabelText('Speicher'));
    type('Dauer in Minuten', '');
    expect((dialog.getByRole('button', { name: 'Speichern' }) as HTMLButtonElement).disabled).toBe(true);
    type('Dauer in Minuten', '1.5');
    on('PUT', '/api/alert-rules/core-outage', outageRule);
    submit('Speichern');
    expect(await screen.findByText('Regel gespeichert.')).toBeTruthy();
    expect(bodyOf('PUT /api/alert-rules/core-outage')).toEqual({
      name: null,
      enabled: true,
      severity: 'crit',
      forSeconds: 90,
      instanceId: null,
      condition: { type: 'outage', kinds: ['Service', 'StoragePool'] },
    });
  });

  it('explains rules about the integration itself, and keeps shipped ones to what they are about', async () => {
    const failing = {
      ...outageRule,
      id: 'core-failing',
      origin: 'core/failing',
      condition: { type: 'instance', problem: 'failing' },
    };
    const slow = {
      ...outageRule,
      id: 'uptime--service-warning',
      origin: 'uptime/service-warning',
      name: 'Dienst eingeschränkt',
      condition: { type: 'outage', kinds: ['Service'], status: 'warn' },
    };
    const cpu = { ...cpuRule, id: 'proxmox-ve--cpu', origin: 'proxmox-ve/cpu', name: 'CPU voll', instanceId: null };
    on('GET', '/api/alert-rules', { rules: [failing, slow, cpu], metrics: [{ name: 'pve.cpu_pct', unit: '%' }] });
    on('GET', '/api/alerts', { alerts: [alert(1, { entityId: null, targetName: 'Dienste' })] });
    renderAt('/');
    expect((await screen.findByText(/^Ausfall · seit/)).textContent).not.toContain('Dienste');
    await follow('Verlauf');
    await follow('Regeln und Kanäle');
    const items = within(await screen.findByRole('list', { name: 'Regeln' })).getAllByRole('listitem');
    expect(items[0]?.textContent).toMatch(/^Abfragen schlagen fehlKritisch.*nicht erreichbar ist · länger als 3 min/);
    expect(items[1]?.textContent).toMatch(/^Dienst eingeschränkt.*Dienste eingeschränkt · länger als 3 min/);

    on('PUT', '/api/alert-rules/uptime--service-warning', { ...slow, enabled: false });
    submit('Regel „Dienst eingeschränkt“ abschalten');
    await waitFor(() =>
      expect(bodyOf('PUT /api/alert-rules/uptime--service-warning')).toMatchObject({ name: null, enabled: false }),
    );

    const options = (dialog: ReturnType<typeof within>) =>
      within(dialog.getByLabelText('Integration'))
        .getAllByRole('option')
        .map((option) => option.textContent);
    submit('Regel „Dienst eingeschränkt“ bearbeiten');
    let dialog = within(await screen.findByRole('dialog'));
    expect(dialog.queryByLabelText('Zustand')).toBeNull();
    expect(options(dialog)).toHaveLength(2);
    submit('Abbrechen');
    submit('Regel „CPU voll“ bearbeiten');
    dialog = within(await screen.findByRole('dialog'));
    expect(dialog.queryByLabelText('Messwert')).toBeNull();
    expect(dialog.getByLabelText('Grenzwert')).toBeTruthy();
    // There is only an uptime instance.
    expect(options(dialog)).toEqual(['Alle']);
    submit('Abbrechen');

    submit('Regel anlegen');
    type('Name', 'Backup fehlt');
    fireEvent.change(screen.getByLabelText('Art'), { target: { value: 'outage' } });
    fireEvent.change(screen.getByLabelText('Zustand'), { target: { value: 'warn' } });
    on('POST', '/api/alert-rules', slow);
    submit('Speichern');
    await waitFor(() =>
      expect(bodyOf('POST /api/alert-rules')).toMatchObject({ condition: { type: 'outage', status: 'warn' } }),
    );
  });

  it('lists channels with the alerts instead of on the overview', async () => {
    renderAt('/alerts/rules');
    expect(await screen.findByText('Noch kein Kanal eingerichtet. Alarme stehen nur hier.')).toBeTruthy();
    cleanup();
    const channel = { ...instance('active', 'failing'), category: 'channel', pluginId: 'email', name: 'Post' };
    on('GET', '/api/instances', {
      instances: [channel, { ...channel, id: 'c2', name: 'Zweitpost', status: 'draft', health: 'idle' }],
    });
    const router = renderAt('/alerts/rules');
    const items = within(await screen.findByRole('list', { name: 'Benachrichtigungen' })).getAllByRole('listitem');
    expect(items[0]?.textContent).toMatch(/^PostNachrichten kommen nicht an/);
    expect(items[1]?.textContent).toMatch(/^ZweitpostEntwurf/);
    expect(screen.getByRole('link', { name: 'Post bearbeiten' }).getAttribute('href')).toBe(
      `/settings/integrations/${INSTANCE_ID}`,
    );
    await router.navigate({ to: '/' });
    expect(await screen.findByText('Noch keine Integrationen eingerichtet.')).toBeTruthy();
    expect(screen.queryByText('Post')).toBeNull();
  });

  it('creates and removes rules', async () => {
    renderAt('/alerts/rules');
    fireEvent.click(await screen.findByRole('button', { name: 'Regel anlegen' }));
    await screen.findByRole('dialog', { name: 'Neue Regel' });
    type('Art', 'expiry');
    expect((screen.getByLabelText('Tage vor Ablauf') as HTMLInputElement).value).toBe('14');
    expect(screen.queryByLabelText('Dauer in Minuten')).toBeNull();
    type('Art', 'threshold');
    type('Name', 'Dienst weg');
    type('Messwert', 'uptime.status');
    type('Alarm bei', 'below');
    type('Grenzwert', '');
    expect((screen.getByRole('button', { name: 'Speichern' }) as HTMLButtonElement).disabled).toBe(true);
    type('Grenzwert', '1');
    type('Schwere', 'crit');
    type('Integration', INSTANCE_ID);
    on('POST', '/api/alert-rules', () => fail(409, 'TOO_MANY_RULES'));
    submit('Speichern');
    expect((await screen.findByRole('alert')).textContent).toBe('Mehr als 100 Regeln gehen nicht.');
    on('POST', '/api/alert-rules', (body: object) => json({ ...body, id: 'r-2', origin: 'user' }, 201));
    submit('Speichern');
    expect(await screen.findByText('Regel gespeichert.')).toBeTruthy();
    expect(bodyOf('POST /api/alert-rules')).toEqual({
      name: 'Dienst weg',
      enabled: true,
      severity: 'crit',
      forSeconds: 300,
      instanceId: INSTANCE_ID,
      condition: { type: 'threshold', metric: 'uptime.status', operator: 'below', value: 1 },
    });

    on('DELETE', '/api/alert-rules/r-1', { ok: true });
    submit('Regel „CPU hoch“ bearbeiten');
    submit('Regel entfernen');
    expect(await screen.findByText('Regel entfernt.')).toBeTruthy();
    submit('Regel anlegen');
    submit('Abbrechen');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('passkeys', () => {
  beforeEach(() => {
    webauthn.supported = true;
  });

  it('signs in with a passkey from the login screen and reports a cancelled dialog', async () => {
    let session: unknown = anonymous(false);
    on('GET', '/api/auth/session', () => json(session));
    on('POST', '/api/auth/passkeys/login/options', { options: { challenge: 'abc' } });
    on('POST', '/api/auth/passkeys/login', () => {
      session = signedIn('done');
      return json({ mfa: 'done' });
    });
    on('GET', '/api/instances', { instances: [] });
    renderAt('/login');
    await screen.findByRole('heading', { name: 'Anmelden' });

    webauthn.outcome = 'cancel';
    submit('Mit Passkey anmelden');
    expect((await screen.findByRole('alert')).textContent).toBe('Der Passkey-Vorgang wurde abgebrochen.');

    webauthn.outcome = 'ok';
    submit('Mit Passkey anmelden');
    await screen.findByRole('heading', { level: 1, name: 'Übersicht' });
    expect(calls.find((c) => c.key === 'POST /api/auth/passkeys/login')?.body).toEqual({
      response: { id: 'credential-1', response: {} },
    });
  });

  it('completes a pending second factor with a passkey', async () => {
    let session: unknown = signedIn('pending');
    on('GET', '/api/auth/session', () => json(session));
    on('POST', '/api/auth/passkeys/login/options', { options: {} });
    on('POST', '/api/auth/passkeys/login', () => {
      session = signedIn('done');
      return json({ mfa: 'done' });
    });
    on('GET', '/api/instances', { instances: [] });
    renderAt('/');
    await screen.findByRole('heading', { name: 'Zweiter Faktor' });
    submit('Mit Passkey bestätigen');
    await screen.findByRole('heading', { level: 1, name: 'Übersicht' });
  });

  it('sets up a passkey instead of TOTP and shows the backup codes', async () => {
    on('GET', '/api/auth/session', signedIn('setup_required'));
    on('POST', '/api/auth/totp/enrol', { secret: 'JBSWY3DPEHPK3PXP', uri: 'otpauth://totp/x' });
    on('POST', '/api/auth/passkeys/register/options', { options: {} });
    on('POST', '/api/auth/passkeys/register', { backupCodes: ['AAAAA-BBBBB'] });
    on('GET', '/api/instances', { instances: [] });
    const client = new QueryClient();
    renderAt('/enrol', client);
    fireEvent.click(await screen.findByRole('button', { name: 'Stattdessen einen Passkey einrichten' }));
    const codes = await screen.findByRole('list', { name: 'Backup-Codes' });
    expect(codes.textContent).toBe('AAAAA-BBBBB');
    expect(calls.find((c) => c.key === 'POST /api/auth/passkeys/register')?.body).toMatchObject({
      name: expect.any(String),
    });

    on('GET', '/api/auth/session', signedIn('done'));
    submit('Codes gesichert, weiter');
    await screen.findByRole('heading', { level: 1, name: 'Übersicht' });
    await waitFor(() => expect(remembered(client)).not.toContain('AAAAA-BBBBB'));
  });

  it('forgets new backup codes once their page is gone', async () => {
    on('GET', '/api/auth/session', signedIn('done'));
    on('GET', '/api/auth/sessions', { sessions: [] });
    on('GET', '/api/auth/passkeys', { passkeys: [] });
    on('POST', '/api/auth/backup-codes', { backupCodes: ['RENEW-CODES'] });
    on('POST', '/api/auth/passkeys/register/options', { options: {} });
    on('POST', '/api/auth/passkeys/register', { backupCodes: ['FIRST-CODES'] });
    on('GET', '/api/instances', { instances: [] });
    const client = new QueryClient();
    const router = renderAt('/settings/security', client);
    await screen.findByRole('heading', { name: 'Backup-Codes' });
    submit('Neue Backup-Codes erzeugen');
    await screen.findByText('RENEW-CODES');
    submit('Passkey hinzufügen');
    await screen.findByText('FIRST-CODES');

    await act(() => router.navigate({ to: '/' }));
    await screen.findByRole('heading', { level: 1, name: 'Übersicht' });
    await waitFor(() => expect(remembered(client)).not.toMatch(/-CODES/));
  });

  it('lists, adds behind a re-authentication by passkey, and refuses to remove the last factor', async () => {
    on('GET', '/api/auth/session', signedIn('done'));
    on('GET', '/api/auth/sessions', { sessions: [] });
    let passkeys: { id: string; name: string; createdAt: number; lastUsedAt: number | null; synced: boolean }[] = [
      { id: 'credential-1', name: 'Laptop', createdAt: 0, lastUsedAt: null, synced: true },
    ];
    on('GET', '/api/auth/passkeys', () => json({ passkeys }));
    let elevated = false;
    on('POST', '/api/auth/passkeys/register/options', () =>
      elevated ? json({ options: {} }) : fail(403, 'REAUTH_REQUIRED'),
    );
    on('POST', '/api/auth/passkeys/register', () => {
      passkeys = [...passkeys, { id: 'credential-2', name: 'Telefon', createdAt: 0, lastUsedAt: 5, synced: false }];
      return json({});
    });
    on('POST', '/api/auth/reauth/passkey/options', { options: {} });
    on('POST', '/api/auth/reauth/passkey', () => {
      elevated = true;
      return json({ elevatedUntil: 1 });
    });
    on('DELETE', '/api/auth/passkeys/credential-1', () => fail(409, 'LAST_FACTOR'));
    renderAt('/settings/security');

    expect(await screen.findByText('Laptop')).toBeTruthy();
    expect(screen.getByText('synchronisiert')).toBeTruthy();
    expect(screen.getByText('noch nicht benutzt')).toBeTruthy();

    type('Name des neuen Passkeys', 'Telefon');
    submit('Passkey hinzufügen');
    const dialog = await screen.findByRole('dialog', { name: 'Identität bestätigen' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Mit Passkey bestätigen' }));
    expect(await screen.findByText('Telefon')).toBeTruthy();
    expect(calls.find((c) => c.key === 'POST /api/auth/passkeys/register')?.body).toMatchObject({ name: 'Telefon' });

    fireEvent.click(screen.getByRole('button', { name: 'Laptop entfernen' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Das ist dein letzter zweiter Faktor. Richte zuerst einen weiteren ein.',
    );
  });

  it('explains an authenticator that is already registered', async () => {
    on('GET', '/api/auth/session', signedIn('setup_required'));
    on('POST', '/api/auth/totp/enrol', { secret: 'JBSWY3DPEHPK3PXP', uri: 'otpauth://totp/x' });
    on('POST', '/api/auth/passkeys/register/options', { options: {} });
    webauthn.outcome = 'known';
    renderAt('/enrol');
    fireEvent.click(await screen.findByRole('button', { name: 'Stattdessen einen Passkey einrichten' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Dieser Passkey ist schon eingerichtet.');
  });
});

describe('actions', () => {
  const checkRun = {
    id: 'check.run',
    label: { de: 'Jetzt prüfen', en: 'Check now' },
    description: null,
    risk: 'low',
    role: 'operator',
    cutsAccess: false,
    target: 'Service',
  };
  const website = {
    id: 7,
    instanceId: INSTANCE_ID,
    pluginId: 'uptime',
    kind: 'Service',
    externalId: 'web',
    name: 'Website',
    status: 'ok',
    statusReason: null,
    lastSeen: 1,
    attrs: { target: 'rxf-sys.de', responseMs: 42 },
    updatedAt: 1,
  };
  const runResponse = (status: 'running' | 'succeeded' | 'failed', extra: Record<string, unknown> = {}) => ({
    id: 'run-1',
    instanceId: INSTANCE_ID,
    actionId: 'check.run',
    entityId: 7,
    targetName: 'Website',
    status,
    progress: status === 'running' ? 0 : 100,
    errorCode: null,
    message: null,
    startedAt: 1,
    finishedAt: status === 'running' ? null : 2,
    ...extra,
  });

  beforeEach(() => {
    on('GET', '/api/auth/session', signedIn('done'));
    on('GET', '/api/instances', { instances: [instance('active')] });
    on('GET', `/api/entities?instanceId=${INSTANCE_ID}&kind=Service`, { entities: [website] });
    on('GET', RESPONSE_TIMES, { from: 0, stepMs: HALF_HOUR, series: [] });
    on('POST', '/api/stream/watch', { ok: true });
  });

  it('lets an admin enable actions per instance', async () => {
    on('GET', `/api/instances/${INSTANCE_ID}/actions`, { actions: [{ ...checkRun, enabled: false }] });
    on('PUT', `/api/instances/${INSTANCE_ID}/actions`, (body: { enabled: string[] }) =>
      json({ actions: [{ ...checkRun, enabled: body.enabled.includes('check.run') }] }),
    );
    renderAt('/');
    fireEvent.click(await screen.findByRole('button', { name: 'Aktionen' }));
    const dialog = await screen.findByRole('dialog', { name: 'Aktionen für Dienste' });
    const box = await within(dialog).findByRole('checkbox', { name: /Jetzt prüfen/ });
    expect(within(dialog).getByText(/Risiko niedrig · ab Operator/)).toBeTruthy();
    fireEvent.click(box);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Speichern' }));
    await waitFor(() =>
      expect(calls.find((c) => c.key === `PUT /api/instances/${INSTANCE_ID}/actions`)?.body).toEqual({
        enabled: ['check.run'],
      }),
    );
  });

  it('runs "check now" from the widget and shows the outcome', async () => {
    on('GET', `/api/instances/${INSTANCE_ID}/actions`, { actions: [{ ...checkRun, enabled: true }] });
    on('POST', `/api/instances/${INSTANCE_ID}/actions/check.run/run`, () => json(runResponse('running'), 202));
    on('GET', '/api/action-runs/run-1', runResponse('succeeded', { message: 'HTTP 200, 9 ms' }));
    renderAt('/');
    fireEvent.click(await screen.findByRole('button', { name: 'Website jetzt prüfen' }));
    expect(await screen.findByText('HTTP 200, 9 ms')).toBeTruthy();
    expect(calls.find((c) => c.key.startsWith('POST /api/instances'))?.body).toEqual({ entityId: 7 });
  });

  it('hides the button from viewers and while the action is off', async () => {
    on('GET', '/api/auth/session', {
      ...signedIn('done'),
      user: { id: 2, username: 'eve', role: 'viewer', locale: null },
    });
    on('GET', `/api/instances/${INSTANCE_ID}/actions`, { actions: [{ ...checkRun, enabled: true }] });
    renderAt('/');
    expect(await screen.findByText('1 von 1 erreichbar')).toBeTruthy();
    await waitFor(() => expect(calls.some((c) => c.key.endsWith('/actions'))).toBe(true));
    expect(screen.queryByRole('button', { name: 'Website jetzt prüfen' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Aktionen' })).toBeNull();
  });
});

const wipe = {
  id: 'box.wipe',
  label: { de: 'Zurücksetzen', en: 'Reset' },
  description: { de: 'Setzt das Gerät zurück.', en: 'Resets the device.' },
  risk: 'high' as const,
  role: 'admin' as const,
  cutsAccess: true,
  target: 'Service' as const,
  enabled: true,
};

function Trigger({ onDone }: { onDone: (run: unknown) => void }) {
  const access = useActionAccess();
  return (
    <button
      type="button"
      onClick={async () => onDone(await access.run(INSTANCE_ID, wipe, { entityId: 7, name: 'NAS' }))}
    >
      start
    </button>
  );
}

describe('action dialog for risky actions', () => {
  function renderTrigger() {
    const done = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ReauthProvider>
          <ActionsProvider>
            <Trigger onDone={done} />
          </ActionsProvider>
        </ReauthProvider>
      </QueryClientProvider>,
    );
    return done;
  }

  beforeEach(() => {
    on('GET', '/api/auth/session', signedIn('done'));
  });

  it('warns, wants the name typed, re-authenticates and shows the outcome', async () => {
    let attempts = 0;
    on('POST', `/api/instances/${INSTANCE_ID}/actions/box.wipe/run`, () =>
      attempts++ === 0
        ? fail(403, 'REAUTH_REQUIRED')
        : json(
            {
              id: 'run-2',
              instanceId: INSTANCE_ID,
              actionId: 'box.wipe',
              entityId: 7,
              targetName: 'NAS',
              status: 'running',
              progress: 0,
              errorCode: null,
              message: null,
              startedAt: 1,
              finishedAt: null,
            },
            202,
          ),
    );
    on('POST', '/api/auth/reauth', { elevatedUntil: 99 });
    on('GET', '/api/action-runs/run-2', {
      id: 'run-2',
      instanceId: INSTANCE_ID,
      actionId: 'box.wipe',
      entityId: 7,
      targetName: 'NAS',
      status: 'failed',
      progress: 40,
      errorCode: 'TIMEOUT',
      message: null,
      startedAt: 1,
      finishedAt: 2,
    });
    const done = renderTrigger();
    fireEvent.click(screen.getByRole('button', { name: 'start' }));
    const dialog = await screen.findByRole('dialog', { name: 'Zurücksetzen ausführen?' });
    expect(within(dialog).getByText(/riskant/)).toBeTruthy();
    expect(within(dialog).getByText(/Dashboard womöglich/)).toBeTruthy();
    const run = within(dialog).getByRole('button', { name: 'Ausführen' }) as HTMLButtonElement;
    expect(run.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText('Zum Bestätigen „NAS“ eintippen'), { target: { value: 'NAS' } });
    fireEvent.click(run);

    const reauth = await screen.findByRole('dialog', { name: 'Identität bestätigen' });
    fireEvent.change(within(reauth).getByLabelText('Passwort'), { target: { value: 'pw' } });
    fireEvent.change(within(reauth).getByLabelText(/Code/), { target: { value: '123456' } });
    fireEvent.click(within(reauth).getByRole('button', { name: 'Bestätigen' }));

    expect(await within(dialog).findByText('Fehlgeschlagen (TIMEOUT)')).toBeTruthy();
    expect(calls.filter((c) => c.key.endsWith('/box.wipe/run')).map((c) => c.body)).toEqual([
      { entityId: 7, confirm: 'NAS' },
      { entityId: 7, confirm: 'NAS' },
    ]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Schließen' }));
    await waitFor(() => expect(done).toHaveBeenCalledWith(expect.objectContaining({ errorCode: 'TIMEOUT' })));
  });

  it('resolves with null when cancelled', async () => {
    const done = renderTrigger();
    fireEvent.click(screen.getByRole('button', { name: 'start' }));
    const dialog = await screen.findByRole('dialog', { name: 'Zurücksetzen ausführen?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Abbrechen' }));
    await waitFor(() => expect(done).toHaveBeenCalledWith(null));
  });
});

describe('changed certificates', () => {
  const certificate = {
    origin: 'https://pve.lan:8006',
    leafSha256: 'ab'.repeat(32),
    spkiSha256: 'cd'.repeat(32),
    subject: 'CN=pve',
    issuer: 'CN=pve',
    subjectAltName: null,
    validTo: 'Jan  1 00:00:00 2030 GMT',
    trusted: false,
    pinnable: true,
  };

  beforeEach(() => {
    on('GET', '/api/instances', { instances: [instance('active', 'certificate-changed')] });
    on('GET', `/api/entities?instanceId=${INSTANCE_ID}&kind=Service`, { entities: [] });
    on('GET', `/api/instances/${INSTANCE_ID}/actions`, { actions: [] });
    on('POST', '/api/stream/watch', { ok: true });
  });

  it('tells everyone, and lets admins review and trust the new certificate', async () => {
    on('GET', '/api/auth/session', signedIn('done'));
    on('POST', `/api/instances/${INSTANCE_ID}/test`, {
      ok: false,
      capabilities: [{ id: 'read', status: 'failed', code: 'TLS_PIN_MISMATCH' }],
      tls: [certificate, { ...certificate, origin: 'https://other:1', leafSha256: 'ef'.repeat(32), pinnable: false }],
    });
    on('POST', `/api/instances/${INSTANCE_ID}/trust`, instance('active'));
    renderAt('/');
    expect(await screen.findByText('Zertifikat hat sich geändert, Abfragen gestoppt')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Zertifikat prüfen' }));
    const dialog = await screen.findByRole('dialog', { name: 'Zertifikat von Dienste prüfen' });
    expect(await within(dialog).findByText('Zertifikat von https://pve.lan:8006')).toBeTruthy();
    expect(within(dialog).queryByText('Zertifikat von https://other:1')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Diesem Zertifikat vertrauen' }));
    await waitFor(() =>
      expect(calls.find((c) => c.key === `POST /api/instances/${INSTANCE_ID}/trust`)?.body).toEqual({
        origin: 'https://pve.lan:8006',
        leafSha256: 'ab'.repeat(32),
      }),
    );
  });

  it('reports when nothing new is there to trust, and an error from the server', async () => {
    on('GET', '/api/auth/session', signedIn('done'));
    on('POST', `/api/instances/${INSTANCE_ID}/test`, { ok: true, capabilities: [] });
    renderAt('/');
    fireEvent.click(await screen.findByRole('button', { name: 'Zertifikat prüfen' }));
    expect(await screen.findByText('Kein neues Zertifikat zum Bestätigen gefunden.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Schließen' }));

    on('POST', `/api/instances/${INSTANCE_ID}/test`, { ok: false, capabilities: [], tls: [certificate] });
    on('POST', `/api/instances/${INSTANCE_ID}/trust`, () => fail(409, 'CERTIFICATE_CHANGED'));
    fireEvent.click(screen.getByRole('button', { name: 'Zertifikat prüfen' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Diesem Zertifikat vertrauen' }));
    expect(await screen.findByText(/inzwischen ein anderes Zertifikat/)).toBeTruthy();
  });

  it('offers no review to viewers', async () => {
    on('GET', '/api/auth/session', {
      ...signedIn('done'),
      user: { id: 2, username: 'eve', role: 'viewer', locale: null },
    });
    renderAt('/');
    expect(await screen.findByText('Zertifikat hat sich geändert, Abfragen gestoppt')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Zertifikat prüfen' })).toBeNull();
  });
});
