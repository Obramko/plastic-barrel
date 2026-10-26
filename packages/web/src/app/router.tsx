import {
  createRootRoute,
  createRoute,
  createRouter,
  type RouterHistory,
} from '@tanstack/react-router';
import { AccessPage } from '../pages/AccessPage.tsx';
import { AccountPage } from '../pages/AccountPage.tsx';
import { FarmPage } from '../pages/FarmPage.tsx';
import { NotFoundPage } from '../pages/NotFoundPage.tsx';
import { NotificationsPage } from '../pages/NotificationsPage.tsx';
import { PrinterPage } from '../pages/PrinterPage.tsx';
import { Root } from './Root.tsx';

const rootRoute = createRootRoute({ component: Root, notFoundComponent: NotFoundPage });

const routeTree = rootRoute.addChildren([
  createRoute({ getParentRoute: () => rootRoute, path: '/', component: FarmPage }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/printers/$printerId',
    component: PrinterPage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/notifications',
    component: NotificationsPage,
  }),
  createRoute({ getParentRoute: () => rootRoute, path: '/access', component: AccessPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/account', component: AccountPage }),
]);

export function createAppRouter(history?: RouterHistory) {
  return createRouter({ routeTree, ...(history === undefined ? {} : { history }) });
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
