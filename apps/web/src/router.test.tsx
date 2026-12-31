import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App.tsx';
import { FakeEventSource } from './fake-event-source.ts';
import { createAppRouter } from './router.tsx';

// What becomes of a request for the code of a page.
const code = vi.hoisted(() => ({ audit: async (): Promise<void> => {}, accounts: async (): Promise<void> => {} }));
vi.mock('./app/audit.tsx', async () => {
  await code.audit();
  return { AuditPage: () => <h1>Protokoll</h1> };
});
vi.mock('./app/accounts.tsx', async () => {
  await code.accounts();
  return { AccountsPage: () => <h2>Konten</h2> };
});

const answers: Record<string, unknown> = {
  '/api/auth/session': {
    authenticated: true,
    user: { id: 1, username: 'robin', role: 'admin', locale: null },
    mfa: 'done',
    csrfToken: 'x',
    elevatedUntil: null,
    instance: { name: 'rxf-sys Control', timeZone: null },
  },
  '/api/instances': { instances: [] },
  '/api/alerts': { alerts: [] },
  '/api/board': { layout: null },
};

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.stubGlobal('fetch', async (path: string) =>
    path in answers ? Response.json(answers[path]) : new Response('', { status: 502 }),
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a page whose code is not part of the start package', () => {
  const heading = (name: string) => screen.queryByRole('heading', { level: 1, name });
  const link = (name: string) => screen.getByRole('link', { name });
  const click = (name: string) => act(async () => fireEvent.click(link(name)));

  beforeEach(async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <App router={createAppRouter(createMemoryHistory({ initialEntries: ['/'] }))} />
      </QueryClientProvider>,
    );
    await screen.findByRole('heading', { level: 1, name: 'Übersicht' });
  });

  it('leaves the page before on screen until the code is there, and says so when that takes longer', async () => {
    let arrive = () => {};
    code.audit = () =>
      new Promise((resolve) => {
        arrive = resolve;
      });
    vi.useFakeTimers();
    await click('Protokoll');
    await act(() => vi.advanceTimersByTimeAsync(900));
    expect(heading('Übersicht')).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(heading('Übersicht')).toBeNull();
    expect(screen.getByText('Wird geladen …')).toBeTruthy();
    arrive();
    // Once shown, the note stays for half a second, so that it does not flicker.
    await act(() => vi.advanceTimersByTimeAsync(600));
    expect(heading('Protokoll')).toBeTruthy();
    expect(screen.queryByText('Wird geladen …')).toBeNull();
  });

  it('says so when the code does not arrive, keeps the navigation, and tries again on the next click', async () => {
    code.accounts = async () => {
      throw new TypeError('Failed to fetch dynamically imported module');
    };
    await click('Einstellungen');
    await click('Konten');
    expect(await screen.findByText('Diese Seite konnte nicht geladen werden.')).toBeTruthy();
    expect(heading('Einstellungen')).toBeTruthy();
    code.accounts = async () => {};
    await click('Konten');
    expect(await screen.findByRole('heading', { level: 2, name: 'Konten' })).toBeTruthy();
  });
});
