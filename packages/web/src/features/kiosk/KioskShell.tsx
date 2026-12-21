import { Dashboard, Grid, Notification } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import { Link, useMatchRoute, useNavigate, useRouterState } from '@tanstack/react-router';
import { type ComponentType, type ReactNode, useContext, useEffect, useRef, useState } from 'react';
import type { Me } from '../../app/api.ts';
import { Brand } from '../../app/Brand.tsx';
import { ConnectionBanner } from '../../app/ConnectionBanner.tsx';
import { ClockContext } from '../../app/clock.ts';
import { LiveContext, useEvents } from '../../app/events.ts';
import { HoldBanner } from '../../app/HoldBanner.tsx';
import { LiveIndicator } from '../../app/LiveIndicator.tsx';
import { useEffectiveLanguage } from '../../app/settings.ts';
import { AutoStartsLine } from '../farm/SchedulerSwitch.tsx';
import { NotificationsView } from '../notifications/NotificationsView.tsx';
import { UnreadBadge } from '../notifications/UnreadBadge.tsx';
import { CamerasCoveredContext } from '../printer/useCameraLight.ts';
import { ClearingHost } from '../printing/clearing.tsx';
import { BoardView } from './BoardView.tsx';
import { KioskOverview, useKioskFarm } from './KioskOverview.tsx';
import { KioskPrinter } from './KioskPrinter.tsx';
import { KioskPrinters } from './KioskPrinters.tsx';
import { useKioskSettings } from './kioskSettings.ts';
import { useKioskSize } from './kioskSize.ts';
import { NotOnThisScreen } from './NotOnThisScreen.tsx';
import { ScreenSaver } from './ScreenSaver.tsx';
import { useIdle } from './useIdle.ts';
import {
  keepSleepingAcrossReload,
  takeSleepingAfterReload,
  useNewBuildReload,
} from './useNewBuildReload.ts';
import { useWakeLock } from './useWakeLock.ts';

export interface KioskShellProps {
  me: Me & { kiosk: NonNullable<Me['kiosk']> };
}

/**
 * The frame of a screen signed in as a kiosk (kiosk design, sections 5 and 11): a top strip with the
 * logo, the live state and the clock; the overview, printers, a printer or notifications; a bottom
 * bar between them. A display board shows one screen with nothing to press.
 */
export function KioskShell({ me }: KioskShellProps) {
  const live = useEvents({ clock: useContext(ClockContext) });
  useEffectiveLanguage();
  return (
    <LiveContext value={live}>
      <ClearingHost>{me.kiosk.kind === 'board' ? <BoardFrame /> : <TouchFrame />}</ClearingHost>
    </LiveContext>
  );
}

/**
 * The top strip: the logo, which moves while a printer prints, whether auto starts are on, the live
 * state and the clock. The auto starts line sits here rather than in the overview, so the overview
 * keeps its height for the counts on a short screen.
 */
function TopStrip() {
  return (
    <header className="flex min-h-10 flex-wrap items-center justify-between gap-x-4 bg-chrome px-4 shadow-[inset_0_-1px_0_var(--color-rule)]">
      <Brand height={20} animate="printing" />
      <AutoStartsLine />
      {/* The live state with the time of the last update: the clock of a screen that stays on. */}
      <LiveIndicator />
    </header>
  );
}

function BoardFrame() {
  const settings = useKioskSettings();
  useKioskSize(settings?.size ?? '100');
  // A board has nobody to touch it, so it always keeps the screen on, and takes a new build at once.
  useWakeLock(true);
  useNewBuildReload('board', () => {});
  return (
    <div className="flex min-h-dvh flex-col">
      <TopStrip />
      <main className="@container flex flex-1 flex-col gap-4 px-4 py-4">
        <ConnectionBanner />
        <HoldBanner />
        <BoardView />
      </main>
    </div>
  );
}

type Page =
  | { kind: 'overview' }
  | { kind: 'printers' }
  | { kind: 'printer'; id: string }
  | { kind: 'notifications' }
  | { kind: 'other' };

function usePage(): Page {
  const matchRoute = useMatchRoute();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  if (pathname === '/') return { kind: 'overview' };
  if (pathname === '/printers') return { kind: 'printers' };
  if (pathname === '/notifications') return { kind: 'notifications' };
  const printer = matchRoute({ to: '/printers/$printerId' });
  if (printer !== false) return { kind: 'printer', id: printer.printerId };
  return { kind: 'other' };
}

function TouchFrame() {
  const { t } = useLingui();
  const navigate = useNavigate();
  const settings = useKioskSettings();
  useKioskSize(settings?.size ?? '100');
  useWakeLock(settings?.keepAwake ?? true);
  const page = usePage();
  const { attention } = useKioskFarm();
  const [sleeping, setSleeping] = useState(takeSleepingAfterReload);
  // A new build reloads the screen once nobody uses it; a screen saver that is up stays up.
  useNewBuildReload('touch', () => keepSleepingAcrossReload(sleeping));
  // "Back" on a printer goes to the tab the person came from.
  const lastTab = useRef<'/' | '/printers'>('/');
  useEffect(() => {
    if (page.kind === 'overview') lastTab.current = '/';
    if (page.kind === 'printers') lastTab.current = '/printers';
  }, [page.kind]);

  useIdle(
    settings?.backToOverviewMin ?? 0,
    () => {
      if (page.kind !== 'overview') void navigate({ to: '/' });
    },
    !sleeping,
  );
  useIdle(settings?.screenSaverMin ?? 0, () => setSleeping(true), !sleeping);

  let content: ReactNode;
  switch (page.kind) {
    case 'overview':
      content = <KioskOverview />;
      break;
    case 'printers':
      content = <KioskPrinters />;
      break;
    case 'printer':
      content = (
        <KioskPrinter printerId={page.id} onBack={() => void navigate({ to: lastTab.current })} />
      );
      break;
    case 'notifications':
      content = <NotificationsView />;
      break;
    default:
      content = <NotOnThisScreen />;
  }

  return (
    <div className="flex min-h-dvh flex-col">
      <TopStrip />
      {/* A container, so the pages lay out by the room they have in rem at the kiosk's size: a
          media query measures the screen in the browser's own rem and misses the size. */}
      <main className="@container flex flex-1 flex-col gap-4 px-4 pt-4 pb-[calc(5rem+env(safe-area-inset-bottom))]">
        <ConnectionBanner />
        <HoldBanner />
        {/* Under the screen saver nobody sees a camera, so none keeps its light on. */}
        <CamerasCoveredContext value={sleeping}>{content}</CamerasCoveredContext>
      </main>
      <nav
        aria-label={t`Kiosk`}
        className="fixed inset-x-0 bottom-0 z-10 grid grid-cols-3 gap-2 bg-chrome px-4 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] shadow-[inset_0_1px_0_var(--color-rule)]"
      >
        <BarLink to="/" icon={Dashboard} current={page.kind === 'overview'}>
          {t`Overview`}
        </BarLink>
        <BarLink
          to="/printers"
          icon={Grid}
          current={page.kind === 'printers' || page.kind === 'printer'}
        >
          {t`Printers`}
        </BarLink>
        <BarLink
          to="/notifications"
          icon={Notification}
          current={page.kind === 'notifications'}
          badge={<UnreadBadge placement="side" />}
        >
          {t`Notifications`}
        </BarLink>
      </nav>
      {sleeping && <ScreenSaver needCount={attention.length} onWake={() => setSleeping(false)} />}
    </div>
  );
}

function BarLink({
  to,
  icon: Icon,
  current,
  badge,
  children,
}: {
  to: '/' | '/printers' | '/notifications';
  icon: ComponentType<{ size?: number; 'aria-hidden'?: boolean }>;
  current: boolean;
  badge?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Link
      to={to}
      aria-current={current ? 'page' : undefined}
      className={`flex min-h-14 flex-col items-center justify-center gap-1 rounded-surface font-medium text-meta no-underline desk:flex-row desk:gap-2 desk:text-label ${
        current ? 'bg-brass-tint text-brass-hi' : 'text-muted hover:text-text'
      }`}
    >
      <Icon size={20} aria-hidden />
      <span>{children}</span>
      {badge}
    </Link>
  );
}
