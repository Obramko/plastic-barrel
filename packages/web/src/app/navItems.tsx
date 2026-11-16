import {
  Activity,
  Box,
  Calendar,
  type CarbonIconType,
  Catalog,
  CircleDash,
  Cube,
  Dashboard,
  Document,
  DocumentTasks,
  Grid,
  InventoryManagement,
  List,
  ListNumbered,
  Locked,
  Notification,
  Printer,
  Roadmap,
  Settings,
  User,
  UserFollow,
} from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import type { ReactNode } from 'react';
import { AwaitingRoleBadge } from '../features/access/AwaitingRoleBadge.tsx';
import { UploadsBadge } from '../features/files/UploadsBadge.tsx';
import { UnreadBadge } from '../features/notifications/UnreadBadge.tsx';
import { NeedsDetailsBadge } from '../features/printing/NeedsDetailsBadge.tsx';
import type { Me } from './api.ts';
import { usePrintBlocksFeature } from './blocks.ts';
import { PrintersBadge } from './PrintersBadge.tsx';
import { can, canSeePrinterModels } from './session.ts';
import { useStockFeature } from './settings.ts';

// The links of the app, apart from the shell that draws them, so a page can list them without
// loading the shell.

type To =
  | '/'
  | '/condition'
  | '/notifications'
  | '/calendar'
  | '/orders'
  | '/queues'
  | '/needs-details'
  | '/stock'
  | '/parts'
  | '/products'
  | '/plates'
  | '/filaments'
  | '/print-blocks'
  | '/farm/edit'
  | '/printer-models'
  | '/access'
  | '/settings'
  | '/more'
  | '/account';

export type AlsoOn =
  | '/printers/$printerId'
  | '/condition'
  | '/archive'
  | '/farm/edit'
  | '/printer-models'
  | '/printer-models/import'
  | '/access'
  | '/settings'
  | '/orders'
  | '/queues'
  | '/needs-details'
  | '/stock'
  | '/parts'
  | '/products'
  | '/plates'
  | '/filaments'
  | '/print-blocks'
  | '/calendar';

export interface NavItem {
  to: To;
  label: string;
  icon: CarbonIconType;
  /** Also current on these routes, such as a printer page under the farm. */
  alsoOn?: AlsoOn[];
  /** Shows a count on the link, such as unread notifications or printers that need attention. */
  badge?: (placement: 'side' | 'corner') => ReactNode;
}

/** A group of links that folds away under its name, such as the catalog pages. */
export interface NavFold {
  label: string;
  icon: CarbonIconType;
  items: NavItem[];
}

/** The pages of production: orders and stock, then the catalog and the scheduler, each folded. */
export interface ProductionNav {
  items: NavItem[];
  catalog: NavFold;
  scheduler: NavFold;
}

/**
 * What the signed-in user may open: day-to-day pages, production (orders, stock, the catalog and the
 * scheduler), setup pages (used rarely) and the account. Each production page needs its view
 * permission; its write controls ask for permissions themselves. With the stock feature off there
 * is no Stock page.
 */
export function useNavItems(me: Me): {
  main: NavItem[];
  production: ProductionNav;
  setup: NavItem[];
  account: NavItem;
} {
  const { t } = useLingui();
  const stock = useStockFeature();
  const blocks = usePrintBlocksFeature();
  const main: NavItem[] = [
    { to: '/', label: t`Farm`, icon: Dashboard, alsoOn: ['/printers/$printerId', '/archive'] },
  ];
  const [farm] = main;
  // The count reads the printer list, so only people who may see printers get it.
  if (farm !== undefined && can(me, 'printers.view')) {
    farm.badge = (placement) => <PrintersBadge placement={placement} />;
  }
  // Upkeep rather than the moment: on a phone it waits under More (see `Shell`).
  if (can(me, 'printers.view')) {
    main.push({ to: '/condition', label: t`Printer condition`, icon: Activity });
  }
  if (can(me, 'notifications.view')) {
    main.push({
      to: '/notifications',
      label: t`Notifications`,
      icon: Notification,
      badge: (placement) => <UnreadBadge placement={placement} />,
    });
  }
  // Who is at the farm and when (presence calendar spec 2.2); on a phone it waits under More.
  if (can(me, 'presence.view')) {
    main.push({ to: '/calendar', label: t`Calendar`, icon: Calendar });
  }
  // Each production page has a view permission of its own (spec 6.2c); a page you may not see has no
  // link, and a fold with no links is left out.
  const productionItems: NavItem[] = [];
  if (can(me, 'orders.view')) productionItems.push({ to: '/orders', label: t`Orders`, icon: List });
  if (can(me, 'queues.view')) {
    productionItems.push({ to: '/queues', label: t`Queues`, icon: ListNumbered });
  }
  if (can(me, 'rejects.view')) {
    productionItems.push({
      to: '/needs-details',
      label: t`Needs details`,
      icon: DocumentTasks,
      badge: (placement) => <NeedsDetailsBadge placement={placement} />,
    });
  }
  if (stock && can(me, 'stock.view')) {
    productionItems.push({ to: '/stock', label: t`Stock`, icon: InventoryManagement });
  }
  const catalogItems: NavItem[] = can(me, 'catalog.view')
    ? [
        { to: '/parts', label: t`Parts`, icon: Cube },
        { to: '/products', label: t`Products`, icon: Box },
        {
          to: '/plates',
          label: t`Plates`,
          icon: Document,
          // The count of files to link, for the people who link them (M2b spec 2.4).
          ...(can(me, 'files.confirm')
            ? { badge: (placement: 'side' | 'corner') => <UploadsBadge placement={placement} /> }
            : {}),
        },
        { to: '/filaments', label: t`Filaments`, icon: CircleDash },
      ]
    : [];
  const production: ProductionNav = {
    items: productionItems,
    catalog: { label: t`Catalog`, icon: Catalog, items: catalogItems },
    scheduler: {
      label: t`Scheduler`,
      icon: Roadmap,
      // Print blocks leave with their feature switch; people's weeks are on the calendar.
      items: blocks ? [{ to: '/print-blocks', label: t`Print blocks`, icon: Locked }] : [],
    },
  };
  const setup: NavItem[] = [];
  if (can(me, 'printers.manage')) {
    setup.push({ to: '/farm/edit', label: t`Printers and places`, icon: Grid });
  }
  // People who send files set up their own slicer addresses there (personal slicer addresses).
  if (canSeePrinterModels(me)) {
    setup.push({
      to: '/printer-models',
      label: t`Printer models`,
      icon: Printer,
      alsoOn: ['/printer-models/import'],
    });
  }
  if (can(me, 'users.manage') || can(me, 'roles.manage')) {
    setup.push({
      to: '/access',
      label: t`Access`,
      icon: UserFollow,
      // People waiting for a role, for whoever may give one (Google spec 5.5).
      ...(can(me, 'users.manage')
        ? { badge: (placement: 'side' | 'corner') => <AwaitingRoleBadge placement={placement} /> }
        : {}),
    });
  }
  if (
    can(me, 'settings.manage') ||
    can(me, 'kiosks.manage') ||
    can(me, 'system.view') ||
    can(me, 'logs.manage') ||
    can(me, 'farm.backup') ||
    can(me, 'farm.restore')
  ) {
    setup.push({ to: '/settings', label: t`Farm settings`, icon: Settings });
  }
  return {
    main,
    production,
    setup,
    account: { to: '/account', label: t`Account`, icon: User },
  };
}

/** Whether production has any link for this person, so its heading has something under it. */
export function hasProduction(production: ProductionNav): boolean {
  return (
    production.items.length > 0 ||
    production.catalog.items.length > 0 ||
    production.scheduler.items.length > 0
  );
}
