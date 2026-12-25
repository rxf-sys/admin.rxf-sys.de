import { type SessionResponse, sessionResponse } from '@rxf/contracts';
import { type Query, useQuery } from '@tanstack/react-query';
import { getJson, setCsrfToken } from './api.ts';
import { setTimeZone } from './i18n.ts';

export const sessionKey = ['session'] as const;

async function loadSession(): Promise<SessionResponse> {
  const session = await getJson('/api/auth/session', sessionResponse);
  setCsrfToken(session.authenticated ? session.csrfToken : null);
  setTimeZone(session.authenticated ? session.instance.timeZone : null);
  return session;
}

/**
 * No refresh on its own while a second factor is being set up: the session is complete before the backup codes
 * have been read, and a refresh, say on returning from the authenticator app, would leave that page. After a
 * failed refresh there is nothing left to protect, and the page has to recover.
 */
function mayRefresh({ state }: Query<SessionResponse>): boolean {
  return state.status === 'error' || !(state.data && stageOf(state.data) === 'enrol');
}

export function useSession() {
  return useQuery({
    queryKey: sessionKey,
    queryFn: loadSession,
    retry: false,
    staleTime: 60_000,
    refetchOnWindowFocus: mayRefresh,
    refetchOnReconnect: mayRefresh,
  });
}

/** Where a visitor belongs, derived from the session alone (ADR 0005: the second factor is mandatory). */
export type Stage = 'setup' | 'login' | 'verify' | 'enrol' | 'app';

export function stageOf(session: SessionResponse): Stage {
  if (!session.authenticated) return session.setupOpen ? 'setup' : 'login';
  if (session.mfa === 'pending') return 'verify';
  if (session.mfa === 'setup_required') return 'enrol';
  return 'app';
}

/** The one path each pre-app stage may show; the app stage owns every other path. */
export const stagePaths: Record<Exclude<Stage, 'app'>, string> = {
  setup: '/setup',
  login: '/login',
  verify: '/login/verify',
  enrol: '/enrol',
};
