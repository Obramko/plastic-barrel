import { ChevronDown, ChevronRight, OverflowMenuVertical, User } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { Link, Outlet, useMatchRoute } from '@tanstack/react-router';
import { Fragment, useContext, useEffect, useId, useState } from 'react';
import { BlockBanner } from '../features/blocks/BlockBanner.tsx';
import { ClearingHost } from '../features/printing/clearing.tsx';
import { BottomSearch, QuickSearchProvider, SideSearch } from '../features/search/QuickSearch.tsx';
import type { Me } from './api.ts';
import { Brand } from './Brand.tsx';
import { ConnectionBanner } from './ConnectionBanner.tsx';
import { ClockContext } from './clock.ts';
import { LiveContext, useEvents } from './events.ts';
import { HelpLink } from './HelpLink.tsx';
import { HiddenBadges } from './HiddenBadges.tsx';
import { HoldBanner } from './HoldBanner.tsx';
import { NewVersionLine, useLoadNewBuildOnNavigation } from './NewBuild.tsx';
import {
  type AlsoOn,
  flatItems,
  hasProduction,
  type NavFold,
  type NavItem,
  onPhoneBar,
  useNavItems,
} from './navItems.tsx';
import { SignOutButton } from './SignOutButton.tsx';
import { can } from './session.ts';
import { useEffectiveLanguage } from './settings.ts';
import { TabBadge } from './TabBadge.tsx';
import { usePush } from './usePush.ts';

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
  const link = (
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
  if (item.sub === undefined) return link;
  // The pages under it stay in sight under a rule, as an open fold's do.
  return (
    <div className="flex flex-col gap-0.5">
      {link}
      <ul
        aria-label={item.label}
        className="m-0 ml-4 flex list-none flex-col gap-0.5 border-rule border-l p-0 pl-2"
      >
        {item.sub.map((sub) => (
          <li key={sub.to} className="flex flex-col">
            <SideLink item={sub} />
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * A folding group in the sidebar: a button that opens or closes its links. It starts open when the
 * page shown is one of its own, so the current page is never hidden. Closed, it carries a dot while
 * a page inside has a badge.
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
        {!open && <HiddenBadges items={fold.items} />}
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
      className="relative flex min-h-15 flex-auto flex-col items-center justify-center gap-1 font-medium text-meta text-muted no-underline aria-[current=page]:text-brass-hi"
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
  useLoadNewBuildOnNavigation();
  usePush();
  const matchRoute = useMatchRoute();
  const { main, production, setup, account } = useNavItems(me);
  const productionTitleId = useId();
  const setupTitleId = useId();
  useEffectiveLanguage();
  // On a phone production and setup share one entry, which opens the same tree as a list.
  const underMore: NavItem[] = [
    ...main.filter((item) => !onPhoneBar(item)),
    ...production.items,
    ...production.catalog.items,
    ...production.scheduler.items,
    ...setup,
  ];
  const bottom: NavItem[] = [
    // The phone's bar keeps the farm and notifications; the calendar and the pages under it wait
    // under More.
    ...main.filter(onPhoneBar),
    {
      to: '/more',
      label: t`More`,
      icon: OverflowMenuVertical,
      // The phone's menu hides these pages, so one of them that has a badge shows here.
      badge: () => (
        <HiddenBadges items={underMore} className="absolute top-2 left-[calc(50%+8px)]" />
      ),
      alsoOn: flatItems(underMore).map((item) => item.to as AlsoOn),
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
        <QuickSearchProvider me={me}>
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
              <SideSearch />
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
                  {production.scheduler.items.length > 0 && (
                    <SideFold fold={production.scheduler} />
                  )}
                </nav>
              )}
              {setup.length > 0 && (
                <nav aria-labelledby={setupTitleId} className="flex flex-col gap-0.5">
                  <h2
                    id={setupTitleId}
                    className="m-0 mb-1 px-2.5 font-medium text-meta text-muted"
                  >
                    <Trans>Setup</Trans>
                  </h2>
                  {setup.map((item) => (
                    <SideLink key={item.to} item={item} />
                  ))}
                </nav>
              )}
              <div className="grow" />
              <HelpLink placement="side" me={me} />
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
              <NewVersionLine />
              <ConnectionBanner />
              <HoldBanner />
              <BlockBanner />
              <Outlet />
            </main>
          </div>

          <nav
            aria-label={t`Sections`}
            className="fixed inset-x-0 bottom-0 z-10 flex bg-chrome pb-[max(8px,env(safe-area-inset-bottom))] shadow-[inset_0_1px_0_var(--color-rule)] desk:hidden"
          >
            {bottom.map((item) => (
              <Fragment key={item.to}>
                {item.to === '/more' && <BottomSearch />}
                <BottomLink item={item} />
              </Fragment>
            ))}
          </nav>
        </QuickSearchProvider>
      </ClearingHost>
    </LiveContext>
  );
}
