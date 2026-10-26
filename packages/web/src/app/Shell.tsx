import {
  type CarbonIconType,
  Dashboard,
  Notification,
  User,
  UserFollow,
} from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { Link, Outlet, useMatchRoute } from '@tanstack/react-router';
import { type ReactNode, useContext } from 'react';
import { UnreadBadge } from '../features/notifications/UnreadBadge.tsx';
import type { Me } from './api.ts';
import { Brand } from './Brand.tsx';
import { ClockContext } from './clock.ts';
import { LiveContext, useEvents } from './events.ts';
import { LanguageSwitch } from './LanguageSwitch.tsx';
import { SignOutButton } from './SignOutButton.tsx';
import { can } from './session.ts';

type To = '/' | '/notifications' | '/access' | '/account';

interface NavItem {
  to: To;
  label: string;
  icon: CarbonIconType;
  /** Also current on these routes, such as a printer page under the farm. */
  alsoOn?: '/printers/$printerId';
  /** Shows a count on the link, such as unread notifications. */
  badge?: (placement: 'side' | 'corner') => ReactNode;
}

function useNavItems(me: Me): { main: NavItem[]; account: NavItem } {
  const { t } = useLingui();
  const main: NavItem[] = [
    { to: '/', label: t`Farm`, icon: Dashboard, alsoOn: '/printers/$printerId' },
  ];
  if (can(me, 'notifications.view')) {
    main.push({
      to: '/notifications',
      label: t`Notifications`,
      icon: Notification,
      badge: (placement) => <UnreadBadge placement={placement} />,
    });
  }
  if (can(me, 'users.manage') || can(me, 'roles.manage')) {
    main.push({ to: '/access', label: t`Access`, icon: UserFollow });
  }
  return { main, account: { to: '/account', label: t`Account`, icon: User } };
}

function useIsAlsoCurrent(item: NavItem): boolean {
  const matchRoute = useMatchRoute();
  return item.alsoOn !== undefined && matchRoute({ to: item.alsoOn, fuzzy: true }) !== false;
}

function SideLink({ item }: { item: NavItem }) {
  const alsoCurrent = useIsAlsoCurrent(item);
  const Icon = item.icon;
  return (
    <Link
      to={item.to}
      activeOptions={{ exact: item.to === '/' }}
      aria-current={alsoCurrent ? 'page' : undefined}
      className="flex min-h-9 items-center gap-2.5 rounded-nested px-2.5 font-medium text-muted no-underline hover:bg-nested aria-[current=page]:bg-brass-tint aria-[current=page]:text-brass-hi"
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
      className="relative flex min-h-15 flex-col items-center justify-center gap-1 font-medium text-[12px] text-muted no-underline aria-[current=page]:text-brass-hi"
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
  const { main, account } = useNavItems(me);

  return (
    <LiveContext value={live}>
      <a
        href="#main"
        className="sr-only z-10 rounded-nested bg-nested px-4 py-2 text-text focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        <Trans>Skip to content</Trans>
      </a>
      <div className="flex min-h-dvh">
        <aside
          aria-label={t`Main menu`}
          className="sticky top-0 hidden h-dvh w-52 shrink-0 flex-col gap-6 bg-chrome px-3 py-5 shadow-[inset_-1px_0_0_var(--color-chrome-line)] desk:flex"
        >
          <div className="flex min-h-9 items-center px-2.5">
            <Brand height={22} />
          </div>
          <nav aria-label={t`Sections`} className="flex flex-col gap-0.5">
            {main.map((item) => (
              <SideLink key={item.to} item={item} />
            ))}
          </nav>
          <div className="grow" />
          <div className="flex flex-col gap-3 px-1">
            <LanguageSwitch />
            <Link
              to="/account"
              className="flex min-h-10 items-center gap-2.5 rounded-nested px-1.5 text-text no-underline hover:bg-nested aria-[current=page]:bg-brass-tint"
            >
              <span
                aria-hidden="true"
                className="inline-flex size-7 items-center justify-center rounded-full bg-nested text-muted shadow-raised"
              >
                <User size={14} />
              </span>
              <span className="flex min-w-0 flex-col leading-tight">
                <span className="truncate font-medium">{me.username}</span>
                <span className="text-[12px] text-muted">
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
          className="flex min-w-0 max-w-[1600px] flex-1 flex-col gap-4 px-3.5 pt-3.5 pb-[calc(84px+env(safe-area-inset-bottom))] outline-none desk:px-8 desk:pt-6 desk:pb-12"
        >
          <Outlet />
        </main>
      </div>

      <nav
        aria-label={t`Sections`}
        className="fixed inset-x-0 bottom-0 z-10 grid auto-cols-fr grid-flow-col bg-chrome pb-[max(8px,env(safe-area-inset-bottom))] shadow-[inset_0_1px_0_var(--color-chrome-line)] desk:hidden"
      >
        {[...main, account].map((item) => (
          <BottomLink key={item.to} item={item} />
        ))}
      </nav>
    </LiveContext>
  );
}
