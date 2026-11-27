import { useEffect, useRef } from 'react';
import { useClock } from '../../app/clock.ts';

/**
 * `returned`: the page was away (a hidden tab shown again, a page restored from the browser's
 * cache, the network back, the computer awake after sleep), so anything it had open may be dead.
 * `focused`: the window got focus again, which is often but not always after such a time.
 */
export type PageWake = 'returned' | 'focused';

export interface PageWakeOptions {
  /** How often the page checks that the time it lived matches the clock's. */
  heartbeatMs?: number;
}

const HEARTBEAT_MS = 5000;

/** How much later than due a heartbeat may come before the page counts as having slept. */
const SLEEP_SLACK_MS = 10_000;

/**
 * Calls `onWake` when the page comes back from a time it was away. A computer waking from sleep
 * with the window in front fires no event, so a heartbeat compares the clock with its own timer:
 * timers stand still while the computer sleeps, the clock does not.
 */
export function usePageWake(
  onWake: (kind: PageWake) => void,
  { heartbeatMs = HEARTBEAT_MS }: PageWakeOptions = {},
): void {
  const clock = useClock();
  const report = useRef(onWake);
  report.current = onWake;

  useEffect(() => {
    const wake = (kind: PageWake) => report.current(kind);
    const shown = () => {
      if (document.visibilityState === 'visible') wake('returned');
    };
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) wake('returned');
    };
    const online = () => wake('returned');
    const focused = () => wake('focused');

    let last = clock.now().getTime();
    const heartbeat = setInterval(() => {
      const now = clock.now().getTime();
      // A hidden tab's timers are slowed down on purpose; coming back is seen by its own event.
      const slept = now - last > heartbeatMs + SLEEP_SLACK_MS;
      if (slept && document.visibilityState !== 'hidden') wake('returned');
      last = now;
    }, heartbeatMs);

    document.addEventListener('visibilitychange', shown);
    window.addEventListener('pageshow', restored);
    window.addEventListener('online', online);
    window.addEventListener('focus', focused);
    return () => {
      clearInterval(heartbeat);
      document.removeEventListener('visibilitychange', shown);
      window.removeEventListener('pageshow', restored);
      window.removeEventListener('online', online);
      window.removeEventListener('focus', focused);
    };
  }, [clock, heartbeatMs]);
}
