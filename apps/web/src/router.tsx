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
import { TabbedPage } from './app/tabbed-page.tsx';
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
  if (!session.data?.authenticated) return null;
  const { user, instance } = session.data;
  return <AppLayout name={instance.name} username={user.username} />;
}

function Alerts() {
  return (
    <TabbedPage
      title={t('alerts.title')}
      tabs={[
        ['/alerts', t('alerts.tab.open')],
        ['/alerts/rules', t('alerts.tab.rules')],
      ]}
    />
  );
}

function Settings() {
  return (
    <TabbedPage
      title={t('nav.settings')}
      tabs={[
        ['/settings/integrations', t('integrations.title')],
        ['/settings/accounts', t('accounts.title')],
        ['/settings/security', t('security.title')],
        ['/settings/instance', t('instance.title')],
      ]}
    />
  );
}

/** The first tab one may open. */
function SettingsStart() {
  return <Navigate to={useIsAdmin() ? '/settings/integrations' : '/settings/security'} replace />;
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
const alertRules = onDemand(() => import('./app/alert-rules.tsx').then((page) => page.RulesPage));
const alerts = onDemand(() => import('./app/alerts-page.tsx').then((page) => page.AlertsPage));
const audit = onDemand(() => import('./app/audit.tsx').then((page) => page.AuditPage));
const editIntegration = onDemand(() => import('./app/integrations.tsx').then((page) => page.EditIntegrationPage));
const instance = onDemand(() => import('./app/instance.tsx').then((page) => page.InstancePage));
const integrations = onDemand(() => import('./app/integrations.tsx').then((page) => page.IntegrationsPage));
const onboarding = onDemand(() => import('./app/onboarding.tsx').then((page) => page.OnboardingPage));
const security = onDemand(() => import('./app/pages.tsx').then((page) => page.SecurityPage));

const rootRoute = createRootRoute({ component: Root });
const appRoute = createRoute({ getParentRoute: () => rootRoute, id: 'app', component: SignedIn });
const adminRoute = createRoute({ getParentRoute: () => appRoute, id: 'admin', component: ForAdmins });
const alertsRoute = createRoute({ getParentRoute: () => appRoute, path: '/alerts', component: Alerts });
const alertsAdminRoute = createRoute({ getParentRoute: () => alertsRoute, id: 'admin', component: ForAdmins });
const settingsRoute = createRoute({ getParentRoute: () => appRoute, path: '/settings', component: Settings });
const settingsAdminRoute = createRoute({ getParentRoute: () => settingsRoute, id: 'admin', component: ForAdmins });

const routeTree = rootRoute.addChildren([
  createRoute({ getParentRoute: () => rootRoute, path: '/setup', component: SetupPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/login', component: LoginPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/login/verify', component: VerifyPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/enrol', component: EnrolPage }),
  appRoute.addChildren([
    createRoute({ getParentRoute: () => appRoute, path: '/', component: DashboardPage }),
    createRoute({ getParentRoute: () => appRoute, path: '/p/$instanceId/$', component: Plugin }),
    alertsRoute.addChildren([
      createRoute({ getParentRoute: () => alertsRoute, path: '/' }).lazy(alerts),
      alertsAdminRoute.addChildren([
        createRoute({ getParentRoute: () => alertsAdminRoute, path: '/rules' }).lazy(alertRules),
      ]),
    ]),
    settingsRoute.addChildren([
      createRoute({ getParentRoute: () => settingsRoute, path: '/', component: SettingsStart }),
      createRoute({ getParentRoute: () => settingsRoute, path: '/security' }).lazy(security),
      settingsAdminRoute.addChildren([
        createRoute({ getParentRoute: () => settingsAdminRoute, path: '/integrations' }).lazy(integrations),
        createRoute({ getParentRoute: () => settingsAdminRoute, path: '/accounts' }).lazy(accounts),
        createRoute({ getParentRoute: () => settingsAdminRoute, path: '/instance' }).lazy(instance),
      ]),
    ]),
    // The log had its place in the settings until December 2026.
    createRoute({
      getParentRoute: () => appRoute,
      path: '/settings/audit',
      component: () => <Navigate to="/audit" replace />,
    }),
    adminRoute.addChildren([
      createRoute({ getParentRoute: () => adminRoute, path: '/audit' }).lazy(audit),
      createRoute({ getParentRoute: () => adminRoute, path: '/onboarding' }).lazy(onboarding),
      createRoute({ getParentRoute: () => adminRoute, path: '/settings/integrations/$instanceId' }).lazy(
        editIntegration,
      ),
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
