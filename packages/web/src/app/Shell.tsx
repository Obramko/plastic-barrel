import {
  type CarbonIconType,
  Dashboard,
  Grid,
  Notification,
  Printer,
  Settings,
  Tools,
  User,
  UserFollow,
} from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { Link, Outlet, useMatchRoute } from '@tanstack/react-router';
import { type ReactNode, useContext, useId } from 'react';
import { UnreadBadge } from '../features/notifications/UnreadBadge.tsx';
import type { Me } from './api.ts';
import { Brand } from './Brand.tsx';
import { ConnectionBanner } from './ConnectionBanner.tsx';
import { ClockContext } from './clock.ts';
import { LiveContext, useEvents } from './events.ts';
import { HoldBanner } from './HoldBanner.tsx';
import { PrintersBadge } from './PrintersBadge.tsx';
import { SignOutButton } from './SignOutButton.tsx';
import { can } from './session.ts';
import { useEffectiveLanguage } from './settings.ts';
import { TabBadge } from './TabBadge.tsx';

type To =
  | '/'
  | '/notifications'
  | '/farm/edit'
  | '/printer-models'
  | '/access'
  | '/settings'
  | '/setup'
  | '/account';

interface NavItem {
  to: To;
  label: string;
  icon: CarbonIconType;
  /** Also current on these routes, such as a printer page under the farm. */
  alsoOn?: (
    | '/printers/$printerId'
    | '/archive'
    | '/farm/edit'
    | '/printer-models'
    | '/printer-models/import'
    | '/access'
    | '/settings'
  )[];
  /** Shows a count on the link, such as unread notifications or printers that need attention. */
  badge?: (placement: 'side' | 'corner') => ReactNode;
}

/** What the signed-in user may open: day-to-day pages, setup pages (used rarely) and the account. */
export function useNavItems(me: Me): { main: NavItem[]; setup: NavItem[]; account: NavItem } {
  const { t } = useLingui();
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
  return { main, setup, account: { to: '/account', label: t`Account`, icon: User } };
}

function useIsAlsoCurrent(item: NavItem): boolean {
  const matchRoute = useMatchRoute();
  return (item.alsoOn ?? []).some((to) => matchRoute({ to, fuzzy: true }) !== false);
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
  const { main, setup, account } = useNavItems(me);
  const setupTitleId = useId();
  useEffectiveLanguage();
  const bottom: NavItem[] = [...main];
  // On a phone the setup pages share one entry, which opens a list of them.
  if (setup.length > 0) {
    bottom.push({
      to: '/setup',
      label: t`Setup`,
      icon: Tools,
      alsoOn: ['/farm/edit', '/printer-models', '/access', '/settings'],
    });
  }
  bottom.push(account);

  return (
    <LiveContext value={live}>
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
    </LiveContext>
  );
}
