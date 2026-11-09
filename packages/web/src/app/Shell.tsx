import {
  Box,
  Calendar,
  type CarbonIconType,
  Catalog,
  ChevronDown,
  ChevronRight,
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
  OverflowMenuVertical,
  Printer,
  Roadmap,
  Settings,
  User,
  UserFollow,
} from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { Link, Outlet, useMatchRoute } from '@tanstack/react-router';
import { type ReactNode, useContext, useEffect, useId, useState } from 'react';
import { BlockBanner } from '../features/blocks/BlockBanner.tsx';
import { UploadsBadge } from '../features/files/UploadsBadge.tsx';
import { UnreadBadge } from '../features/notifications/UnreadBadge.tsx';
import { ClearingHost } from '../features/printing/clearing.tsx';
import { NeedsDetailsBadge } from '../features/printing/NeedsDetailsBadge.tsx';
import type { Me } from './api.ts';
import { Brand } from './Brand.tsx';
import { usePrintBlocksFeature } from './blocks.ts';
import { ConnectionBanner } from './ConnectionBanner.tsx';
import { ClockContext } from './clock.ts';
import { LiveContext, useEvents } from './events.ts';
import { HoldBanner } from './HoldBanner.tsx';
import { PrintersBadge } from './PrintersBadge.tsx';
import { SignOutButton } from './SignOutButton.tsx';
import { can } from './session.ts';
import { useEffectiveLanguage, useStockFeature } from './settings.ts';
import { TabBadge } from './TabBadge.tsx';

type To =
  | '/'
  | '/notifications'
  | '/orders'
  | '/queues'
  | '/needs-details'
  | '/stock'
  | '/parts'
  | '/products'
  | '/plates'
  | '/filaments'
  | '/print-blocks'
  | '/schedules'
  | '/farm/edit'
  | '/printer-models'
  | '/access'
  | '/settings'
  | '/more'
  | '/account';

type AlsoOn =
  | '/printers/$printerId'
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
  | '/schedules';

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
  if (can(me, 'notifications.view')) {
    main.push({
      to: '/notifications',
      label: t`Notifications`,
      icon: Notification,
      badge: (placement) => <UnreadBadge placement={placement} />,
    });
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
      // Print blocks leave with their feature switch; everyone's schedules need presence.view.
      items: [
        ...(blocks ? [{ to: '/print-blocks' as const, label: t`Print blocks`, icon: Locked }] : []),
        ...(can(me, 'presence.view')
          ? [{ to: '/schedules' as const, label: t`Schedules`, icon: Calendar }]
          : []),
      ],
    },
  };
  const setup: NavItem[] = [];
  if (can(me, 'printers.manage')) {
    setup.push({ to: '/farm/edit', label: t`Printers and places`, icon: Grid });
    setup.push({
      to: '/printer-models',
      label: t`Printer models`,
      icon: Printer,
      alsoOn: ['/printer-models/import'],
    });
  }
  if (can(me, 'users.manage') || can(me, 'roles.manage')) {
    setup.push({ to: '/access', label: t`Access`, icon: UserFollow });
  }
  if (can(me, 'settings.manage')) {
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

function useIsAlsoCurrent(item: NavItem): boolean {
  const matchRoute = useMatchRoute();
  return (item.alsoOn ?? []).some((to) => matchRoute({ to, fuzzy: true }) !== false);
}

/** Whether the page shown is one of the fold's, or under one of them, such as a part's page. */
function useIsInFold(fold: NavFold): boolean {
  const matchRoute = useMatchRoute();
  return fold.items.some((item) => matchRoute({ to: item.to, fuzzy: true }) !== false);
}

function SideLink({ item }: { item: NavItem }) {
  const alsoCurrent = useIsAlsoCurrent(item);
  const Icon = item.icon;
  return (
    <Link
      to={item.to}
      activeOptions={{ exact: item.to === '/' }}
      aria-current={alsoCurrent ? 'page' : undefined}
      className="flex min-h-11 items-center gap-2.5 rounded-control px-2.5 font-medium text-muted no-underline hover:text-text aria-[current=page]:bg-brass-tint aria-[current=page]:text-brass-hi"
    >
      <Icon size={16} aria-hidden="true" className="shrink-0" />
      <span className="grow">{item.label}</span>
      {item.badge?.('side')}
    </Link>
  );
}

/**
 * A folding group in the sidebar: a button that opens or closes its links. It starts open when the
 * page shown is one of its own, so the current page is never hidden.
 */
function SideFold({ fold }: { fold: NavFold }) {
  const inside = useIsInFold(fold);
  const [open, setOpen] = useState(inside);
  // Arriving on one of its pages from elsewhere opens it too.
  useEffect(() => {
    if (inside) setOpen(true);
  }, [inside]);
  const listId = useId();
  const Icon = fold.icon;
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <div className="flex flex-col gap-0.5">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((value) => !value)}
        className={`flex min-h-11 cursor-pointer items-center gap-2.5 rounded-control border-0 bg-transparent px-2.5 text-left font-medium hover:text-text focus-visible:outline-2 focus-visible:outline-brass-hi ${inside ? 'text-brass-hi' : 'text-muted'}`}
      >
        <Icon size={16} aria-hidden="true" className="shrink-0" />
        <span className="grow">{fold.label}</span>
        <Chevron size={16} aria-hidden="true" className="shrink-0" />
      </button>
      {open && (
        <div id={listId} className="ml-4 flex flex-col gap-0.5 border-rule border-l pl-2">
          {fold.items.map((item) => (
            <SideLink key={item.to} item={item} />
          ))}
        </div>
      )}
    </div>
  );
}

function BottomLink({ item }: { item: NavItem }) {
  const alsoCurrent = useIsAlsoCurrent(item);
  const Icon = item.icon;
  return (
    <Link
      to={item.to}
      activeOptions={{ exact: item.to === '/' }}
      aria-current={alsoCurrent ? 'page' : undefined}
      className="relative flex min-h-15 flex-col items-center justify-center gap-1 font-medium text-meta text-muted no-underline aria-[current=page]:text-brass-hi"
    >
      <Icon size={20} aria-hidden="true" />
      <span>{item.label}</span>
      {item.badge?.('corner')}
    </Link>
  );
}

/** The signed-in frame: sidebar on wide screens, bottom navigation on a phone. */
export function Shell({ me }: { me: Me }) {
  const { t } = useLingui();
  const live = useEvents({ clock: useContext(ClockContext) });
  const matchRoute = useMatchRoute();
  const { main, production, setup, account } = useNavItems(me);
  const productionTitleId = useId();
  const setupTitleId = useId();
  useEffectiveLanguage();
  // On a phone production and setup share one entry, which opens the same tree as a list.
  const bottom: NavItem[] = [
    ...main,
    {
      to: '/more',
      label: t`More`,
      icon: OverflowMenuVertical,
      // Production pages with a count of their own show it here, where the phone's menu hides them.
      ...(can(me, 'rejects.view')
        ? { badge: (placement: 'side' | 'corner') => <NeedsDetailsBadge placement={placement} /> }
        : {}),
      alsoOn: [
        ...production.items.map((item) => item.to as AlsoOn),
        ...production.catalog.items.map((item) => item.to as AlsoOn),
        ...production.scheduler.items.map((item) => item.to as AlsoOn),
        '/farm/edit',
        '/printer-models',
        '/access',
        '/settings',
      ],
    },
    account,
  ];

  // The walk-through fills the screen; it draws its own head and connection banner.
  if (matchRoute({ to: '/walk' }) !== false) {
    return (
      <LiveContext value={live}>
        <ClearingHost>
          {can(me, 'printers.view') && <TabBadge />}
          <Outlet />
        </ClearingHost>
      </LiveContext>
    );
  }

  return (
    <LiveContext value={live}>
      <ClearingHost>
        {can(me, 'printers.view') && <TabBadge />}
        <a
          href="#main"
          className="sr-only z-10 rounded-control bg-surface px-4 py-2 text-text focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
        >
          <Trans>Skip to content</Trans>
        </a>
        <div className="flex min-h-dvh">
          <aside
            aria-label={t`Main menu`}
            className="sticky top-0 hidden h-dvh w-56 shrink-0 flex-col gap-6 overflow-y-auto bg-chrome px-3 py-5 shadow-[inset_-1px_0_0_var(--color-rule)] desk:flex"
          >
            <div className="flex min-h-9 items-center px-2.5">
              <Brand height={22} animate={can(me, 'printers.view') ? 'printing' : 'never'} />
            </div>
            <nav aria-label={t`Sections`} className="flex flex-col gap-0.5">
              {main.map((item) => (
                <SideLink key={item.to} item={item} />
              ))}
            </nav>
            {hasProduction(production) && (
              <nav aria-labelledby={productionTitleId} className="flex flex-col gap-0.5">
                <h2
                  id={productionTitleId}
                  className="m-0 mb-1 px-2.5 font-medium text-meta text-muted"
                >
                  <Trans>Production</Trans>
                </h2>
                {production.items.map((item) => (
                  <SideLink key={item.to} item={item} />
                ))}
                {production.catalog.items.length > 0 && <SideFold fold={production.catalog} />}
                {production.scheduler.items.length > 0 && <SideFold fold={production.scheduler} />}
              </nav>
            )}
            {setup.length > 0 && (
              <nav aria-labelledby={setupTitleId} className="flex flex-col gap-0.5">
                <h2 id={setupTitleId} className="m-0 mb-1 px-2.5 font-medium text-meta text-muted">
                  <Trans>Setup</Trans>
                </h2>
                {setup.map((item) => (
                  <SideLink key={item.to} item={item} />
                ))}
              </nav>
            )}
            <div className="grow" />
            <div className="flex flex-col gap-3 px-1">
              <Link
                to="/account"
                className="flex min-h-11 items-center gap-2.5 rounded-control px-1.5 text-text no-underline hover:bg-surface-hover aria-[current=page]:bg-brass-tint"
              >
                <span
                  aria-hidden="true"
                  className="inline-flex size-7 items-center justify-center rounded-full border border-rule text-muted"
                >
                  <User size={14} />
                </span>
                <span className="flex min-w-0 flex-col leading-tight">
                  <span className="truncate font-medium">{me.username}</span>
                  <span className="text-meta text-muted">
                    <Trans>Your account</Trans>
                  </span>
                </span>
              </Link>
              <SignOutButton className="self-start" />
            </div>
          </aside>

          <main
            id="main"
            tabIndex={-1}
            className="flex min-w-0 max-w-[100rem] flex-1 flex-col gap-6 px-4 pt-4 pb-[calc(5.25rem+env(safe-area-inset-bottom))] outline-none desk:px-6 desk:pt-6 desk:pb-12"
          >
            <ConnectionBanner />
            <HoldBanner />
            <BlockBanner />
            <Outlet />
          </main>
        </div>

        <nav
          aria-label={t`Sections`}
          className="fixed inset-x-0 bottom-0 z-10 grid auto-cols-fr grid-flow-col bg-chrome pb-[max(8px,env(safe-area-inset-bottom))] shadow-[inset_0_1px_0_var(--color-rule)] desk:hidden"
        >
          {bottom.map((item) => (
            <BottomLink key={item.to} item={item} />
          ))}
        </nav>
      </ClearingHost>
    </LiveContext>
  );
}
