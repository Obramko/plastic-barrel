import { Trans } from '@lingui/react/macro';
import type { ReactNode } from 'react';
import { useDates } from './dates.ts';
import { useLive } from './events.ts';

const DOT = {
  connecting: 'bg-muted',
  live: 'bg-done',
  reconnecting: 'bg-check',
  offline: 'bg-off',
} as const;

/**
 * Whether what the page shows is live, and how fresh it is. Only the status word is a live region,
 * so a screen reader hears "live" or "offline" when it changes, not a new time every minute.
 */
export function LiveIndicator() {
  const dates = useDates();
  const { status, lastMessageAt } = useLive();
  const time =
    lastMessageAt === null ? null : (
      <time className="mono" dateTime={lastMessageAt.toISOString()}>
        {dates.time(lastMessageAt)}
      </time>
    );

  let text: ReactNode;
  if (status === 'live') text = <Trans>live</Trans>;
  else if (status === 'connecting') text = <Trans>connecting…</Trans>;
  else if (status === 'reconnecting') text = <Trans>reconnecting…</Trans>;
  else text = <Trans>offline</Trans>;

  let since: ReactNode = null;
  if (time !== null && status === 'live') since = time;
  else if (time !== null && status === 'offline') since = <Trans>since {time}</Trans>;

  return (
    <span className="inline-flex items-center gap-1.5 text-muted">
      <span aria-hidden="true" className={`size-[7px] shrink-0 rounded-full ${DOT[status]}`} />
      <span role="status">{text}</span>
      {since !== null && (
        <>
          <span aria-hidden="true">·</span>
          <span>{since}</span>
        </>
      )}
    </span>
  );
}
