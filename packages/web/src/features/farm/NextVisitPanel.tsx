import { Time, WarningAlt } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useId } from 'react';
import { useApi, type Visit, type VisitPlan } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { LastKnown } from '../../app/LastKnown.tsx';
import { visitQuery } from '../../app/printers.ts';
import { secondsUntil, useTimeText } from './time.ts';

/** Anything due within a minute counts as now: the server and this device may disagree by seconds. */
const NOW_WITHIN_S = 60;

function isNow(at: string, now: Date): boolean {
  return secondsUntil(new Date(at), now) < NOW_WITHIN_S;
}

function VisitPrinters({ visit, now }: { visit: Visit; now: Date }) {
  const time = useTimeText();
  return (
    <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0">
      {visit.printers.map((printer) => (
        <li
          key={printer.id}
          className="inline-flex min-h-7 items-center gap-2 rounded-well bg-nested px-2.5 text-[13px] shadow-raised"
        >
          <span className="font-medium">{printer.name}</span>
          <span className="mono text-[12px] text-muted">
            {isNow(printer.readyAt, now) ? (
              <Trans>now</Trans>
            ) : (
              time.clock(new Date(printer.readyAt), now)
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}

function AfterLine({ visit, now }: { visit: Visit; now: Date }) {
  const { t } = useLingui();
  const time = useTimeText();
  const at = new Date(visit.at);
  const names = time.names(visit.printers.map((printer) => printer.name));
  const clock = time.clock(at, now);
  const relative = time.until(secondsUntil(at, now));
  const count = visit.printers.length;
  return (
    <p className="well mono m-0 px-3 py-2.5 text-cap text-muted">
      {t({
        message: plural(count, {
          one: `Then ${names} finishes at ${clock}, ${relative}`,
          other: `Then ${names} finish at ${clock}, ${relative}`,
        }),
      })}
    </p>
  );
}

export interface NextVisitProps {
  plan: VisitPlan;
  now: Date;
}

/** When to come to the printers and who needs you then, as the server planned it (spec 2.1.8). */
export function NextVisit({ plan, now }: NextVisitProps) {
  const { t } = useLingui();
  const time = useTimeText();
  const titleId = useId();
  const next = plan.next;
  const count = next?.printers.length ?? 0;
  const nowDue = next !== null && isNow(next.at, now);
  const waitingNow = next?.printers.filter((printer) => isNow(printer.readyAt, now)).length ?? 0;

  return (
    <section
      aria-labelledby={titleId}
      className="panel flex flex-col gap-2 px-4 py-3.5 desk:gap-3.5 desk:px-5 desk:py-[18px]"
    >
      <h2 id={titleId} className="m-0 flex items-center gap-2 font-medium text-cap text-muted">
        <Time size={16} aria-hidden="true" />
        <Trans>Next visit</Trans>
      </h2>
      {next === null ? (
        <div className="flex flex-col gap-1">
          <span className="font-semibold text-[28px] leading-none tracking-[-0.02em] desk:text-[34px]">
            <Trans>Nothing to do</Trans>
          </span>
          <span className="text-muted">
            <Trans>No printer is waiting and no print has an end time yet.</Trans>
          </span>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-baseline gap-x-3.5 gap-y-1">
            <span className="font-semibold text-[34px] leading-none tracking-[-0.02em] desk:text-[44px]">
              {nowDue ? <Trans>Now</Trans> : time.clock(new Date(next.at), now)}
            </span>
            {!nowDue && (
              <span className="mono text-[15px] text-text">
                {time.until(secondsUntil(new Date(next.at), now))}
              </span>
            )}
            <span
              className={`inline-flex items-center gap-1.5 font-medium ${nowDue ? 'text-check' : 'text-muted'}`}
            >
              {nowDue && <WarningAlt size={16} aria-hidden="true" />}
              {nowDue
                ? t({
                    message: plural(count, {
                      one: '# printer is waiting for you',
                      other: '# printers are waiting for you',
                    }),
                  })
                : t({
                    message: plural(count, {
                      one: '# printer will need you',
                      other: '# printers will need you',
                    }),
                  })}
            </span>
            {!nowDue && waitingNow > 0 && (
              <span className="inline-flex items-center gap-1.5 font-medium text-check">
                <WarningAlt size={16} aria-hidden="true" />
                {t({
                  message: plural(waitingNow, {
                    one: '# is already waiting',
                    other: '# are already waiting',
                  }),
                })}
              </span>
            )}
          </div>
          <VisitPrinters visit={next} now={now} />
        </>
      )}
      {plan.after !== null && <AfterLine visit={plan.after} now={now} />}
    </section>
  );
}

/** The next-visit panel, kept live by `visit` messages on the event stream. */
export function NextVisitPanel() {
  const plan = useQuery(visitQuery(useApi()));
  const now = useNow();
  return (
    <LastKnown>
      {plan.data === undefined ? (
        <section className="panel px-5 py-[18px] text-muted">
          {plan.isError ? (
            <Trans>Could not load the next visit.</Trans>
          ) : (
            <Trans>Loading the next visit…</Trans>
          )}
        </section>
      ) : (
        <NextVisit plan={plan.data} now={now} />
      )}
    </LastKnown>
  );
}
