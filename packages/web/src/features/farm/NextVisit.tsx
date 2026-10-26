import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { type ReactNode, useId } from 'react';
import { type PrinterView, useApi, type Visit } from '../../app/api.ts';
import { visitQuery } from '../../app/printers.ts';
import { secondsUntil, useTimeText } from './time.ts';

/** Anything due within a minute counts as now: the server and this device may disagree by seconds. */
const NOW_WITHIN_S = 60;

function VisitPrinters({ visit }: { visit: Visit }) {
  return (
    <ul className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0">
      {visit.printers.map((printer) => (
        <li key={printer.id}>
          <Link
            to="/printers/$printerId"
            params={{ printerId: printer.id }}
            className="inline-flex min-h-11 items-center font-semibold text-label text-text no-underline hover:underline"
          >
            {printer.name}
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** The earliest end of a running print still ahead, as the server gave it, or null. */
function firstEnd(printers: PrinterView[], now: Date): Date | null {
  const ends = printers
    .filter((printer) => printer.state === 'printing' && printer.endsAt !== null)
    .map((printer) => new Date(printer.endsAt as string))
    .filter((at) => at.getTime() > now.getTime())
    .sort((a, b) => a.getTime() - b.getTime());
  return ends[0] ?? null;
}

export interface NextVisitProps {
  /** Every printer on the farm, for the earliest print end when no visit is planned. */
  printers: PrinterView[];
  now: Date;
}

/**
 * When a person can go to the printers next and whom they find then, as the server planned it (spec
 * 2.1.8). A smaller line says when they will be called, or that nobody is, and names the visit
 * after it. Once the call time has passed, the header says it is time to go. The browser only
 * formats the plan; it never works one out.
 */
export function NextVisit({ printers, now }: NextVisitProps) {
  const { t } = useLingui();
  const time = useTimeText();
  const titleId = useId();
  const plan = useQuery(visitQuery(useApi()));

  let body: ReactNode;
  if (plan.data === undefined) {
    body = (
      <p className="m-0 text-muted" role={plan.isError ? 'alert' : 'status'}>
        {plan.isError ? (
          <Trans>Could not load the next visit.</Trans>
        ) : (
          <Trans>Loading the next visit…</Trans>
        )}
      </p>
    );
  } else if (plan.data.next === null) {
    const end = firstEnd(printers, now);
    const clock = end === null ? null : time.clock(end, now);
    body = (
      <div className="flex flex-col gap-1">
        <p className="m-0 font-semibold text-title">
          <Trans>Nothing to collect</Trans>
        </p>
        {clock !== null && (
          <p className="m-0 text-muted">
            <Trans>
              The first print ends at <span className="mono text-text">{clock}</span>
            </Trans>
          </p>
        )}
      </div>
    );
  } else {
    const { next, after } = plan.data;
    const canGoAt = new Date(next.canGoAt);
    const shouldGoAt = next.shouldGoAt === null ? null : new Date(next.shouldGoAt);
    const wait = secondsUntil(canGoAt, now);
    const called = shouldGoAt !== null && secondsUntil(shouldGoAt, now) < NOW_WITHIN_S;
    const idle = plan.data.idleWithinAllowance.length;
    const remindClock =
      shouldGoAt === null || called || shouldGoAt.getTime() <= canGoAt.getTime()
        ? null
        : time.clock(shouldGoAt, now);
    const thenClock = after === null ? '' : time.clock(new Date(after.canGoAt), now);
    const thenNames =
      after === null ? '' : time.names(after.printers.map((printer) => printer.name));
    body = (
      <>
        <div className="flex flex-col gap-2 desk:flex-row desk:items-center desk:gap-8">
          {called ? (
            <p className="m-0 font-semibold text-brass text-clock tracking-[-0.02em]">
              <Trans>Time to go</Trans>
            </p>
          ) : wait < NOW_WITHIN_S ? (
            <p className="m-0 font-semibold text-clock tracking-[-0.02em]">
              <Trans>Go now</Trans>
            </p>
          ) : (
            <p className="m-0 flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <time
                dateTime={next.canGoAt}
                className="mono font-semibold text-clock tracking-[-0.02em]"
              >
                {time.clock(canGoAt, now)}
              </time>
              <span className="mono text-label text-muted">{time.until(wait)}</span>
            </p>
          )}
          <VisitPrinters visit={next} />
        </div>
        {remindClock !== null && (
          <p className="m-0 text-meta text-muted">{t`I’ll remind you at ${remindClock}`}</p>
        )}
        {plan.data.onHold ? (
          <p className="m-0 text-meta text-muted">{t`Nobody is called while clearing is on hold`}</p>
        ) : shouldGoAt === null ? (
          <p className="m-0 text-meta text-muted">
            {idle > 0
              ? t({
                  message: plural(idle, {
                    one: 'Nobody is called: # printer idle, within the allowance',
                    other: 'Nobody is called: # printers idle, within the allowance',
                  }),
                })
              : t`Nobody is called, within the idle allowance`}
          </p>
        ) : null}
        {after !== null && (
          <p className="m-0 text-meta text-muted">{t`Then ${thenClock}: ${thenNames}`}</p>
        )}
      </>
    );
  }

  return (
    <section aria-labelledby={titleId} className="flex min-w-0 flex-col gap-2">
      <h2 id={titleId} className="m-0 font-medium text-meta text-muted">
        <Trans>Next visit</Trans>
      </h2>
      {body}
    </section>
  );
}
