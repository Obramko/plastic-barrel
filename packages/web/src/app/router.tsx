import {
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  type RouterHistory,
} from '@tanstack/react-router';
import { accountSearch } from '../features/account/accountTabs.ts';
import { printerSearch } from '../features/printer/printerTabs.ts';
import { settingsSearch } from '../features/printer/settingsOrigin.ts';
import { farmSettingsSearch } from '../features/settings/settingsTabs.ts';
import { FarmPage } from '../pages/FarmPage.tsx';
import { NotFoundPage } from '../pages/NotFoundPage.tsx';
import { PrinterPage } from '../pages/PrinterPage.tsx';
import { Root } from './Root.tsx';
import { RouteError, RoutePending } from './RouteStatus.tsx';

// The farm and printer pages come with the app; the rest load when first opened, so a phone shows
// the farm sooner.
const FarmEditPage = lazyRouteComponent(() => import('../pages/FarmEditPage.tsx'), 'FarmEditPage');
const PrinterSettingsPage = lazyRouteComponent(
  () => import('../pages/PrinterSettingsPage.tsx'),
  'PrinterSettingsPage',
);
const NotificationsPage = lazyRouteComponent(
  () => import('../pages/NotificationsPage.tsx'),
  'NotificationsPage',
);
const AccessPage = lazyRouteComponent(() => import('../pages/AccessPage.tsx'), 'AccessPage');
const FarmSettingsPage = lazyRouteComponent(
  () => import('../pages/FarmSettingsPage.tsx'),
  'FarmSettingsPage',
);
const PrinterModelsPage = lazyRouteComponent(
  () => import('../pages/PrinterModelsPage.tsx'),
  'PrinterModelsPage',
);
const OrcaImportPage = lazyRouteComponent(
  () => import('../pages/OrcaImportPage.tsx'),
  'OrcaImportPage',
);
const ArchivePage = lazyRouteComponent(() => import('../pages/ArchivePage.tsx'), 'ArchivePage');
const ArchivedPrinterRoute = lazyRouteComponent(
  () => import('../pages/ArchivedPrinterRoute.tsx'),
  'ArchivedPrinterRoute',
);
const SetupPage = lazyRouteComponent(() => import('../pages/SetupPage.tsx'), 'SetupPage');
const AccountPage = lazyRouteComponent(() => import('../pages/AccountPage.tsx'), 'AccountPage');

const rootRoute = createRootRoute({ component: Root, notFoundComponent: NotFoundPage });

const routeTree = rootRoute.addChildren([
  createRoute({ getParentRoute: () => rootRoute, path: '/', component: FarmPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/farm/edit', component: FarmEditPage }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/printers/$printerId',
    validateSearch: printerSearch,
    component: PrinterPage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/printers/$printerId/settings',
    validateSearch: settingsSearch,
    component: PrinterSettingsPage,
  }),
  createRoute({ getParentRoute: () => rootRoute, path: '/archive', component: ArchivePage }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/archive/$printerId',
    component: ArchivedPrinterRoute,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/notifications',
    component: NotificationsPage,
  }),
  createRoute({ getParentRoute: () => rootRoute, path: '/access', component: AccessPage }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/settings',
    validateSearch: farmSettingsSearch,
    component: FarmSettingsPage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/printer-models',
    component: PrinterModelsPage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/printer-models/import',
    component: OrcaImportPage,
  }),
  createRoute({ getParentRoute: () => rootRoute, path: '/setup', component: SetupPage }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/account',
    validateSearch: accountSearch,
    component: AccountPage,
  }),
]);

/**
 * How every page loads and fails, in the app language. A page starts loading when a link to it is
 * hovered, focused or touched, so it is usually there by the time it is opened.
 */
export const ROUTER_DEFAULTS = {
  defaultPendingComponent: RoutePending,
  defaultErrorComponent: RouteError,
  defaultPreload: 'intent',
} as const;

export function createAppRouter(history?: RouterHistory) {
  return createRouter({
    ...ROUTER_DEFAULTS,
    routeTree,
    ...(history === undefined ? {} : { history }),
  });
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
