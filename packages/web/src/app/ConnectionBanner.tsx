import { ErrorOutline } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useEffect, useState } from 'react';
import { useNow } from './clock.ts';
import { useDates } from './dates.ts';
import { useLive } from './events.ts';
import { useIsStale } from './LastKnown.tsx';

/** A drop shorter than this says nothing: the stream usually comes back within a second or two. */
export const BANNER_GRACE_MS = 5000;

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
 */
export function ConnectionBanner() {
  const { lastMessageAt } = useLive();
  const down = useIsStale();
  const [shown, setShown] = useState(false);

  useEffect(() => {
    if (!down) {
      setShown(false);
      return;
    }
    const timer = setTimeout(() => setShown(true), BANNER_GRACE_MS);
    return () => clearTimeout(timer);
  }, [down]);

  if (!down || !shown) return null;
  return <Banner lastMessageAt={lastMessageAt} />;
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
