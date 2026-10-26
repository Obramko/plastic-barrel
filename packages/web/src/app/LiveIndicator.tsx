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

/** Whether what the page shows is live, and how fresh it is. */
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
  if (status === 'live') text = time === null ? <Trans>live</Trans> : <Trans>live, {time}</Trans>;
  else if (status === 'connecting') text = <Trans>connecting…</Trans>;
  else if (status === 'reconnecting') text = <Trans>reconnecting…</Trans>;
  else text = time === null ? <Trans>offline</Trans> : <Trans>offline since {time}</Trans>;

  return (
    <span role="status" className="inline-flex items-center gap-1.5 text-muted">
      <span aria-hidden="true" className={`size-[7px] shrink-0 rounded-full ${DOT[status]}`} />
      <span>{text}</span>
    </span>
  );
}
