import { Time } from '@carbon/icons-react';
import { Trans } from '@lingui/react/macro';
import type { ReactNode } from 'react';
import { useDates } from './dates.ts';
import { useLive } from './events.ts';

/** Whether the event stream is down, so what the page shows may be out of date. */
export function useIsStale(): boolean {
  const { status } = useLive();
  return status === 'reconnecting' || status === 'offline';
}

/**
 * Greys the state colours of what the page shows while it may be out of date. Text keeps its
 * contrast; the line above the data says how old it is.
 */
export const STALE_LOOK = 'grayscale';

export interface LastKnownProps {
  children: ReactNode;
  className?: string;
  /** Lays out the wrapped content, such as a gap between panels. */
  innerClassName?: string;
}

/**
 * Wraps live farm data. While the event stream is down it greys the data and says when it was last
 * known, so an old state or end time does not pass for a live one. The data stays usable.
 */
export function LastKnown({ children, className = '', innerClassName = '' }: LastKnownProps) {
  const dates = useDates();
  const { lastMessageAt } = useLive();
  const stale = useIsStale();
  const time =
    lastMessageAt === null ? null : (
      <time className="mono" dateTime={lastMessageAt.toISOString()}>
        {dates.time(lastMessageAt)}
      </time>
    );

  return (
    <div data-stale={stale} className={`flex min-w-0 flex-col gap-1.5 ${className}`}>
      {stale && (
        <p className="m-0 inline-flex items-center gap-1.5 font-medium text-check text-meta">
          <Time size={14} aria-hidden="true" className="shrink-0" />
          {time === null ? (
            <Trans>Not live, may be out of date</Trans>
          ) : (
            <Trans>Last known at {time}</Trans>
          )}
        </p>
      )}
      <div className={`${innerClassName} ${stale ? STALE_LOOK : ''}`}>{children}</div>
    </div>
  );
}
