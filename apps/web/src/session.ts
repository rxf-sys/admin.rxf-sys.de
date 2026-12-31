import { type Role, type SessionResponse, sessionResponse } from '@rxf/contracts';
import { type Query, type QueryClient, useQuery } from '@tanstack/react-query';
import { getJson, setCsrfToken } from './api.ts';
import { followAccount, setTimeZone } from './i18n.ts';

export const sessionKey = ['session'] as const;

/** Nothing of an ended session may stay in the cache for the next person at this browser. */
export function forgetSessionData(client: QueryClient): void {
  client.removeQueries({ predicate: (query) => query.queryKey[0] !== sessionKey[0] });
}

async function loadSession({ client }: { client: QueryClient }): Promise<SessionResponse> {
  const before = client.getQueryData<SessionResponse>(sessionKey);
  const session = await getJson('/api/auth/session', sessionResponse);
  // Only when an account appears, never on a refresh in an open tab: that would drop unsaved input, or backup
  // codes and passwords that show only once. Always when it takes the place of another one, signed in in another
  // tab: the page still shows what the first one was allowed to see.
  const appeared = session.authenticated && !(before?.authenticated && before.user.id === session.user.id);
  if (appeared && (followAccount(session.user.locale) || before?.authenticated)) {
    window.location.reload();
    return new Promise(() => undefined);
  }
  if (before?.authenticated && !session.authenticated) forgetSessionData(client);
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

/** Null while nobody is signed in. */
export function useRole(): Role | null {
  const session = useSession();
  return session.data?.authenticated ? session.data.user.role : null;
}

export const useIsAdmin = (): boolean => useRole() === 'admin';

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
