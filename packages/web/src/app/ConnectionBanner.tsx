import { ErrorOutline } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useEffect, useRef, useState } from 'react';
import { useNow } from './clock.ts';
import { useDates } from './dates.ts';
import { useLive } from './events.ts';

/** A drop shorter than this says nothing: the stream usually comes back within a second or two. */
export const BANNER_GRACE_MS = 5000;
/**
 * A reconnect after a return that takes longer than this gets a quiet line. A quicker one shows nothing,
 * so the page does not jump for a moment every time the app comes back.
 */
export const QUIET_DELAY_MS = 1000;

/** "less than a minute ago", "12 min ago", "2 h 5 min ago", "5 h ago". */
function useAgoText(): (ms: number) => string {
  const { t } = useLingui();
  return (ms) => {
    const total = Math.max(0, Math.floor(ms / 60_000));
    const hours = Math.floor(total / 60);
    const minutes = total % 60;
    if (total === 0) return t`less than a minute ago`;
    if (hours === 0) {
      return t({ message: plural(minutes, { one: '# min ago', other: '# min ago' }) });
    }
    if (minutes === 0) return t({ message: plural(hours, { one: '# h ago', other: '# h ago' }) });
    return t`${hours} h ${minutes} min ago`;
  };
}

/**
 * A red line at the top of every page while the event stream has been down for a few seconds: what
 * the app shows may be old, and since when. It is announced once when it appears; the age next to it
 * moves on every minute without being read out again. The greyed data under `LastKnown` stays.
 *
 * When the app comes back on screen and the stream is being opened again, a quiet line says so instead.
 * If that reconnect fails, the red line comes at once: the quiet line already stood for its grace.
 */
export function ConnectionBanner() {
  const { status, lastMessageAt } = useLive();
  const down = status === 'reconnecting' || status === 'offline';
  // Data came before, so this is a reconnect after a return; the first connection says nothing.
  const returning = status === 'connecting' && lastMessageAt !== null;
  const [shown, setShown] = useState(false);
  const [quiet, setQuiet] = useState(false);
  /** Whether the stream was reconnecting after a return just before it went down. */
  const wasReturning = useRef(false);

  useEffect(() => {
    if (!down) {
      setShown(false);
      return;
    }
    if (wasReturning.current) {
      setShown(true);
      return;
    }
    const timer = setTimeout(() => setShown(true), BANNER_GRACE_MS);
    return () => clearTimeout(timer);
  }, [down]);

  useEffect(() => {
    wasReturning.current = returning;
    if (!returning) {
      setQuiet(false);
      return;
    }
    const timer = setTimeout(() => setQuiet(true), QUIET_DELAY_MS);
    return () => clearTimeout(timer);
  }, [returning]);

  if (down && shown) return <Banner lastMessageAt={lastMessageAt} />;
  if (returning && quiet) {
    return (
      <p role="status" className="m-0 text-muted">
        <Trans>Connecting to the farm…</Trans>
      </p>
    );
  }
  return null;
}

function Banner({ lastMessageAt }: { lastMessageAt: Date | null }) {
  const dates = useDates();
  const ago = useAgoText();
  const now = useNow(15_000);
  const today = dates.day(now);

  let time: string | null = null;
  if (lastMessageAt !== null) {
    const sameDay = dates.day(lastMessageAt) === today;
    time = dates.format(lastMessageAt, {
      ...(sameDay ? {} : { weekday: 'short' }),
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
  }

  return (
    <div className="sticky top-0 z-10 flex items-start gap-2 rounded-control border border-err bg-[color-mix(in_srgb,var(--color-err)_16%,var(--color-ground))] px-3 py-2.5 font-medium text-text">
      <ErrorOutline size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-err" />
      <p className="m-0 min-w-0">
        {/* Only this part is announced: it does not change while the connection is down. */}
        <span role="alert">
          <Trans>No connection to the farm.</Trans>
          {time !== null && (
            <>
              {' '}
              <Trans>Last data at {time}</Trans>
            </>
          )}
        </span>
        {lastMessageAt !== null && (
          <>
            {' '}
            <span className="text-muted">({ago(now.getTime() - lastMessageAt.getTime())})</span>
          </>
        )}
      </p>
    </div>
  );
}
