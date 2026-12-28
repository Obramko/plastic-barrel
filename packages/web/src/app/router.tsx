import {
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  type RouterHistory,
  redirect,
} from '@tanstack/react-router';
import { accountSearch } from '../features/account/accountTabs.ts';
import { calendarSearch } from '../features/calendar/search.ts';
import { conditionSearch } from '../features/condition/conditionSearch.ts';
import { walkSearch } from '../features/farm/farmOrder.ts';
import { fillSearch } from '../features/fill/fillSearch.ts';
import { pairSearch } from '../features/kiosk/pairSearch.ts';
import { notificationSettingsSearch } from '../features/notification-settings/sections.ts';
import { printerSearch } from '../features/printer/printerTabs.ts';
import { settingsSearch } from '../features/printer/settingsOrigin.ts';
import { filamentsSearch } from '../features/production/filamentSections.ts';
import { platesSearch } from '../features/production/platesSearch.ts';
import { productsSearch } from '../features/production/productsSearch.ts';
import { queuesSearch } from '../features/queues/queuesSearch.ts';
import { decisionLogSearch } from '../features/scheduler/decisionLogSearch.ts';
import { farmSettingsSearch } from '../features/settings/settingsTabs.ts';
import { walkScreenSearch } from '../features/walk/walkSearch.ts';
import { Root } from './Root.tsx';
import { RouteError, RoutePending } from './RouteStatus.tsx';
import { RESET_PATH } from './resetPath.ts';
import { parseSearch, stringifySearch } from './searchParams.ts';

// Every page loads when first opened, so the sign-in page and the farm show sooner on a phone. Only
// the page for a missing route comes with the app: it is tiny and shows when a page cannot be found.
// Only a wrong address shows it, so the sign-in page does not carry it.
const NotFoundPage = lazyRouteComponent(() => import('../pages/NotFoundPage.tsx'), 'NotFoundPage');
const FarmPage = lazyRouteComponent(() => import('../pages/FarmPage.tsx'), 'FarmPage');
const PrinterPage = lazyRouteComponent(() => import('../pages/PrinterPage.tsx'), 'PrinterPage');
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
const MorePage = lazyRouteComponent(() => import('../pages/MorePage.tsx'), 'MorePage');
const PartsPage = lazyRouteComponent(() => import('../pages/CatalogPages.tsx'), 'PartsPage');
const PartPage = lazyRouteComponent(() => import('../pages/CatalogPages.tsx'), 'PartPage');
const ProductsPage = lazyRouteComponent(() => import('../pages/CatalogPages.tsx'), 'ProductsPage');
const ProductPage = lazyRouteComponent(() => import('../pages/CatalogPages.tsx'), 'ProductPage');
const FilamentsPage = lazyRouteComponent(
  () => import('../pages/FilamentsPage.tsx'),
  'FilamentsPage',
);
const OrdersPage = lazyRouteComponent(() => import('../pages/OrderPages.tsx'), 'OrdersPage');
const NewOrderPage = lazyRouteComponent(() => import('../pages/OrderPages.tsx'), 'NewOrderPage');
const OrderPage = lazyRouteComponent(() => import('../pages/OrderPages.tsx'), 'OrderPage');
const EditOrderPage = lazyRouteComponent(() => import('../pages/OrderPages.tsx'), 'EditOrderPage');
const QueuesPage = lazyRouteComponent(() => import('../pages/QueuesPage.tsx'), 'QueuesPage');
const PrintSchedulePage = lazyRouteComponent(
  () => import('../pages/PrintSchedulePage.tsx'),
  'PrintSchedulePage',
);
const NeedsDetailsPage = lazyRouteComponent(
  () => import('../pages/NeedsDetailsPage.tsx'),
  'NeedsDetailsPage',
);
const PlatesPage = lazyRouteComponent(() => import('../pages/CatalogPages.tsx'), 'PlatesPage');
const FillPlatePage = lazyRouteComponent(
  () => import('../pages/FillPlatePage.tsx'),
  'FillPlatePage',
);
const PlatePage = lazyRouteComponent(() => import('../pages/CatalogPages.tsx'), 'PlatePage');
const PrintBlocksPage = lazyRouteComponent(
  () => import('../pages/PrintBlocksPage.tsx'),
  'PrintBlocksPage',
);
const DecisionLogRoute = lazyRouteComponent(
  () => import('../pages/DecisionLogRoute.tsx'),
  'DecisionLogRoute',
);
const CalendarPage = lazyRouteComponent(
  () => import('../features/calendar/CalendarPage.tsx'),
  'CalendarPage',
);
const AccountPage = lazyRouteComponent(() => import('../pages/AccountPage.tsx'), 'AccountPage');
const NotificationSettingsPage = lazyRouteComponent(
  () => import('../pages/NotificationSettingsPage.tsx'),
  'NotificationSettingsPage',
);
const WalkPage = lazyRouteComponent(() => import('../pages/WalkPage.tsx'), 'WalkPage');
const PairPage = lazyRouteComponent(() => import('../pages/PairPage.tsx'), 'PairPage');
const ConnectPage = lazyRouteComponent(() => import('../pages/ConnectPage.tsx'), 'ConnectPage');
const AuthorizePage = lazyRouteComponent(
  () => import('../pages/AuthorizePage.tsx'),
  'AuthorizePage',
);
const ConditionPage = lazyRouteComponent(
  () => import('../pages/ConditionPage.tsx'),
  'ConditionPage',
);
const PrintersPage = lazyRouteComponent(() => import('../pages/PrintersPage.tsx'), 'PrintersPage');

const RejectsPage = lazyRouteComponent(() => import('../pages/RejectsPage.tsx'), 'RejectsPage');

const rootRoute = createRootRoute({ component: Root, notFoundComponent: NotFoundPage });

const routeTree = rootRoute.addChildren([
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/',
    validateSearch: walkSearch,
    component: FarmPage,
  }),
  createRoute({ getParentRoute: () => rootRoute, path: '/farm/edit', component: FarmEditPage }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/condition',
    validateSearch: conditionSearch,
    component: ConditionPage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/walk',
    validateSearch: walkScreenSearch,
    component: WalkPage,
  }),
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
  createRoute({ getParentRoute: () => rootRoute, path: '/more', component: MorePage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/orders', component: OrdersPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/orders/new', component: NewOrderPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/orders/$orderId', component: OrderPage }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/orders/$orderId/edit',
    component: EditOrderPage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/queues',
    validateSearch: queuesSearch,
    component: QueuesPage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/needs-details',
    component: NeedsDetailsPage,
  }),
  createRoute({ getParentRoute: () => rootRoute, path: '/rejects', component: RejectsPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/parts', component: PartsPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/parts/$partId', component: PartPage }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/products',
    validateSearch: productsSearch,
    component: ProductsPage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/products/$productId',
    component: ProductPage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/plates',
    validateSearch: platesSearch,
    component: PlatesPage,
  }),
  createRoute({ getParentRoute: () => rootRoute, path: '/plates/$plateId', component: PlatePage }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/plates/$plateId/fill',
    validateSearch: fillSearch,
    component: FillPlatePage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/filaments',
    validateSearch: filamentsSearch,
    component: FilamentsPage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/print-blocks',
    component: PrintBlocksPage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/decision-log',
    validateSearch: decisionLogSearch,
    component: DecisionLogRoute,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/calendar',
    validateSearch: calendarSearch,
    component: CalendarPage,
  }),
  // The time bars left the Queues page for a page of their own under the calendar (owner, 26
  // November).
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/print-schedule',
    component: PrintSchedulePage,
  }),
  // The schedules page became the calendar's People view (presence calendar spec 2.1).
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/schedules',
    beforeLoad: () => {
      throw redirect({ to: '/calendar', search: { view: 'people' } });
    },
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/account',
    // The account's notifications moved to their own page (release spec 5.1); old links follow them.
    beforeLoad: ({ location }) => {
      if ((location.search as Record<string, unknown>).tab === 'notifications') {
        throw redirect({ to: '/notification-settings', search: { section: 'what-and-when' } });
      }
    },
    validateSearch: accountSearch,
    component: AccountPage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/notification-settings',
    validateSearch: notificationSettingsSearch,
    component: NotificationSettingsPage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/pair',
    validateSearch: pairSearch,
    component: PairPage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/printers',
    component: PrintersPage,
  }),
  // `Root` shows the page itself, whoever is signed in.
  createRoute({ getParentRoute: () => rootRoute, path: RESET_PATH, component: () => null }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/connect/$token',
    component: ConnectPage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/authorize',
    component: AuthorizePage,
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
    parseSearch,
    stringifySearch,
    ...(history === undefined ? {} : { history }),
  });
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
