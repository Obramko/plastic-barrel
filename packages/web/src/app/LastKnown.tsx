import { Time } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import type { ReactNode } from 'react';
import { useLive } from './events.ts';

/** Whether the event stream is down, so what the page shows may be out of date. */
export function useIsStale(): boolean {
  const { status } = useLive();
  return status === 'reconnecting' || status === 'offline';
}

/** Dims what the page shows of the farm while it may be out of date. */
export const STALE_LOOK = 'opacity-55 saturate-50';

export interface LastKnownProps {
  children: ReactNode;
  className?: string;
  /** Lays out the wrapped content, such as a gap between panels. */
  innerClassName?: string;
}

/**
 * Wraps live farm data. While the event stream is down it dims the data and says when it was last
 * known, so an old state or end time does not pass for a live one. The data stays usable.
 */
export function LastKnown({ children, className = '', innerClassName = '' }: LastKnownProps) {
  const { i18n } = useLingui();
  const { lastMessageAt } = useLive();
  const stale = useIsStale();
  const time =
    lastMessageAt === null ? null : (
      <time className="mono" dateTime={lastMessageAt.toISOString()}>
        {i18n.date(lastMessageAt, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}
      </time>
    );

  return (
    <div data-stale={stale} className={`flex min-w-0 flex-col gap-1.5 ${className}`}>
      {stale && (
        <p className="m-0 inline-flex items-center gap-1.5 px-0.5 font-medium text-cap text-check">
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
