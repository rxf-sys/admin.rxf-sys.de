import {
  type AnyRoute,
  createRootRoute,
  createRoute,
  createRouter,
  LazyRoute,
  Navigate,
  Outlet,
  type RouteComponent,
  type RouterHistory,
  useParams,
  useRouterState,
} from '@tanstack/react-router';
import { AppLayout } from './app/AppLayout.tsx';
import { LoadError } from './app/boundary.tsx';
import { DashboardPage } from './app/dashboard.tsx';
import { PluginPage } from './app/plugin-page.tsx';
import { EnrolPage, LoginPage, SetupPage, VerifyPage } from './auth/pages.tsx';
import { t } from './i18n.ts';
import { stageOf, stagePaths, useIsAdmin, useSession } from './session.ts';
import { Main } from './ui/Main.tsx';
import ui from './ui/ui.module.css';

function Status({ text }: { text: string }) {
  return (
    <Main className={`${ui.card} ${ui.standalone}`}>
      <p role="status">{text}</p>
    </Main>
  );
}

/**
 * Sends every visitor to the screen their session allows (ADR 0005): setup, sign-in, second factor,
 * enrolment or the app. The server still checks every request; this only picks the screen.
 */
function Root() {
  const session = useSession();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  if (session.isPending) return <Status text={t('app.loading')} />;
  // Only without a session to show: one failed refresh must not take away what is open, e.g. backup codes.
  if (session.isLoadingError) return <Status text={t('app.offline')} />;
  const stage = stageOf(session.data);
  if (stage !== 'app') {
    const target = stagePaths[stage];
    return pathname === target ? <Outlet /> : <Navigate to={target} replace />;
  }
  if (Object.values(stagePaths).includes(pathname)) return <Navigate to="/" replace />;
  return <Outlet />;
}

function Dashboard() {
  const session = useSession();
  return session.data?.authenticated ? <DashboardPage role={session.data.user.role} /> : null;
}

/** Every role may read plugin pages, like the widgets; the API checks what it hands out. */
function Plugin() {
  const { instanceId } = useParams({ strict: false });
  return instanceId ? <PluginPage instanceId={instanceId} /> : null;
}

/** What is below is for admins (ADR 0005); the server enforces it, the UI just does not offer it. */
function ForAdmins() {
  return useIsAdmin() ? <Outlet /> : <Navigate to="/" replace />;
}

function SignedIn() {
  const session = useSession();
  const isAdmin = useIsAdmin();
  if (!session.data?.authenticated) return null;
  const { user, instance } = session.data;
  return <AppLayout name={instance.name} username={user.username} isAdmin={isAdmin} />;
}

/**
 * The code of a page that is not part of the start package. The router loads it before it shows the page, so the
 * one before stays on screen meanwhile. After a failure the next visit tries again.
 */
function onDemand(load: () => Promise<RouteComponent>) {
  // The router wants an id here, but does not look at it.
  return async () => new LazyRoute<AnyRoute>({ id: '', component: await load() });
}

const accounts = onDemand(() => import('./app/accounts.tsx').then((page) => page.AccountsPage));
const alerts = onDemand(() => import('./app/alert-rules.tsx').then((page) => page.AlertsPage));
const audit = onDemand(() => import('./app/audit.tsx').then((page) => page.AuditPage));
const editIntegration = onDemand(() => import('./app/integrations.tsx').then((page) => page.EditIntegrationPage));
const instance = onDemand(() => import('./app/instance.tsx').then((page) => page.InstancePage));
const integrations = onDemand(() => import('./app/integrations.tsx').then((page) => page.IntegrationsPage));
const onboarding = onDemand(() => import('./app/onboarding.tsx').then((page) => page.OnboardingPage));
const security = onDemand(() => import('./app/pages.tsx').then((page) => page.SecurityPage));

const rootRoute = createRootRoute({ component: Root });
const appRoute = createRoute({ getParentRoute: () => rootRoute, id: 'app', component: SignedIn });
const adminRoute = createRoute({ getParentRoute: () => appRoute, id: 'admin', component: ForAdmins });

const routeTree = rootRoute.addChildren([
  createRoute({ getParentRoute: () => rootRoute, path: '/setup', component: SetupPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/login', component: LoginPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/login/verify', component: VerifyPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/enrol', component: EnrolPage }),
  appRoute.addChildren([
    createRoute({ getParentRoute: () => appRoute, path: '/', component: Dashboard }),
    createRoute({ getParentRoute: () => appRoute, path: '/p/$instanceId/$', component: Plugin }),
    createRoute({ getParentRoute: () => appRoute, path: '/alerts' }).lazy(alerts),
    createRoute({ getParentRoute: () => appRoute, path: '/settings/security' }).lazy(security),
    adminRoute.addChildren([
      createRoute({ getParentRoute: () => adminRoute, path: '/onboarding' }).lazy(onboarding),
      createRoute({ getParentRoute: () => adminRoute, path: '/settings/integrations' }).lazy(integrations),
      createRoute({ getParentRoute: () => adminRoute, path: '/settings/integrations/$instanceId' }).lazy(
        editIntegration,
      ),
      createRoute({ getParentRoute: () => adminRoute, path: '/settings/accounts' }).lazy(accounts),
      createRoute({ getParentRoute: () => adminRoute, path: '/settings/audit' }).lazy(audit),
      createRoute({ getParentRoute: () => adminRoute, path: '/settings/instance' }).lazy(instance),
    ]),
  ]),
]);

export function createAppRouter(history?: RouterHistory) {
  return createRouter({
    routeTree,
    ...(history ? { history } : {}),
    defaultNotFoundComponent: () => <Navigate to="/" />,
    defaultPendingComponent: () => <p className={ui.muted}>{t('app.loading')}</p>,
    defaultErrorComponent: () => <LoadError message={t('page.error')} page />,
  });
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
