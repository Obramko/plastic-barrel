import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { type ReactNode, useId, useState } from 'react';
import {
  errorMessage,
  type LocationVisit,
  type PrinterView,
  useApi,
  type Visit,
  type VisitPlan,
  type VisitResponse,
} from '../../app/api.ts';
import { mergeVisit } from '../../app/events.ts';
import { locationsQuery } from '../../app/locations.ts';
import { VISIT_KEY, visitQuery } from '../../app/printers.ts';
import { can, useMe } from '../../app/session.ts';
import { useSettings } from '../../app/settings.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { QuickChange } from '../schedule/QuickChange.tsx';
import { NOW_WITHIN_S, secondsUntil, useTimeText } from './time.ts';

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

/**
 * Who is on the way to a location (spec 4.8.6a), and the "I'm going" button for people who may clear
 * plates while a visit is planned there. The person on the way sees when everyone is reminded again
 * and can take it back. The answer goes into the location's plan at once; the event stream confirms
 * it.
 */
function OnMyWay({ locationId, plan, now }: { locationId: string; plan: VisitPlan; now: Date }) {
  const { t } = useLingui();
  const time = useTimeText();
  const api = useApi();
  const queryClient = useQueryClient();
  const me = useMe().data;
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const way = plan.onMyWay;
  const mine = way !== null && me != null && way.userId === me.id;
  // The person on the way may always take it back, even after losing printers.operate.
  const canAnswer = mine || (me != null && can(me, 'printers.operate') && plan.next !== null);

  async function answer(going: boolean) {
    setPending(true);
    setProblem(null);
    try {
      let onMyWay: VisitPlan['onMyWay'] = null;
      if (going) {
        const { data, error } = await api.POST('/api/visit/on-my-way', {
          params: { query: { locationId } },
        });
        if (data === undefined) {
          setProblem(errorMessage(error) ?? t`The server did not take your answer.`);
          return;
        }
        onMyWay = data.onMyWay;
      } else {
        const { response, error } = await api.DELETE('/api/visit/on-my-way', {
          params: { query: { locationId } },
        });
        // 404: it had already ended, as the event stream will say.
        if (!response.ok && response.status !== 404) {
          setProblem(errorMessage(error) ?? t`The server did not take your answer.`);
          return;
        }
      }
      queryClient.setQueryData<VisitResponse>(VISIT_KEY, (current) => {
        const changed = mergeVisit(current, locationId, (was) => ({ ...was, onMyWay }));
        return changed === null ? current : changed;
      });
    } catch {
      setProblem(t`Could not reach the server. Try again.`);
    } finally {
      setPending(false);
    }
  }

  if (way === null && !canAnswer) return null;
  const since = way === null ? '' : time.clock(new Date(way.since), now);
  const until = way === null ? '' : time.clock(new Date(way.until), now);
  const name = way?.username ?? '';
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {way !== null && (
          <p className="m-0 flex flex-col">
            {mine ? (
              <>
                <span className="font-semibold">{t`You’re on your way`}</span>
                <span className="text-meta text-muted">
                  {t`Everyone is reminded again at ${until} if nobody comes by then`}
                </span>
              </>
            ) : (
              <span className="font-semibold">{t`${name} is on the way since ${since}`}</span>
            )}
          </p>
        )}
        {canAnswer && (
          <Button isPending={pending} onPress={() => void answer(!mine)}>
            {mine ? t`Not going` : t`I’m going`}
          </Button>
        )}
      </div>
      {problem !== null && <Alert tone="error">{problem}</Alert>}
    </div>
  );
}

/** The earliest end of a running print in a location still ahead, as the server gave it, or null. */
function firstEnd(printers: PrinterView[], locationId: string, now: Date): Date | null {
  const ends = printers
    .filter((printer) => printer.location.id === locationId)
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
 * One location's next visit, or the line that says it is loading or could not load (`entry` null,
 * so the block keeps its place when the plan arrives): when a person can go to its printers next and whom they find then, as
 * the server planned it (spec 2.1.8). A smaller line says when they will be called, or that nobody
 * is, and names the visit after it. Once the call time has passed, the header says it is time to go.
 * With more than one location the heading names the location. The browser only formats the plan; it
 * never works one out.
 */
function LocationBlock({
  entry,
  failed = false,
  named,
  printers,
  now,
}: {
  entry: LocationVisit | null;
  failed?: boolean;
  named: boolean;
  printers: PrinterView[];
  now: Date;
}) {
  const { t } = useLingui();
  const time = useTimeText();
  const titleId = useId();
  const locations = useQuery(locationsQuery(useApi())).data ?? [];
  const farmZone = useSettings().data?.farm.timeZone ?? 'UTC';
  const next = entry?.plan.next;
  let body: ReactNode;
  if (entry === null || next === undefined) {
    body = (
      <p className="m-0 text-muted" role={failed ? 'alert' : 'status'}>
        {failed ? (
          <Trans>Could not load the next visit.</Trans>
        ) : (
          <Trans>Loading the next visit…</Trans>
        )}
      </p>
    );
  } else if (next === null) {
    const { location } = entry;
    const end = firstEnd(printers, location.id, now);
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
    const { plan } = entry;
    const { after } = plan;
    const canGoAt = new Date(next.canGoAt);
    const shouldGoAt = next.shouldGoAt === null ? null : new Date(next.shouldGoAt);
    const wait = secondsUntil(canGoAt, now);
    const called = shouldGoAt !== null && secondsUntil(shouldGoAt, now) < NOW_WITHIN_S;
    // Seconds past the should-go time. Under a minute late is not worth saying.
    const late = shouldGoAt === null ? 0 : -secondsUntil(shouldGoAt, now);
    const idle = plan.idleWithinAllowance.length;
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
            <p className="m-0 flex flex-wrap items-baseline gap-x-3 gap-y-1 font-semibold text-brass text-clock tracking-[-0.02em]">
              <Trans>Time to go</Trans>
              {late >= NOW_WITHIN_S && (
                <span className="mono text-label text-muted">{t`${time.duration(late)} ago`}</span>
              )}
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
        {after !== null && (
          <p className="m-0 flex flex-wrap items-baseline gap-x-2 text-meta text-muted">
            <span>
              <Trans>The round after</Trans>
            </span>
            <time dateTime={after.canGoAt} className="mono font-semibold text-label text-text">
              {thenClock}
            </time>
            <span>{thenNames}</span>
          </p>
        )}
        {remindClock !== null && (
          <p className="m-0 text-meta text-muted">{t`I’ll remind you at ${remindClock}`}</p>
        )}
        {plan.onHold ? (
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
      </>
    );
  }

  const name = entry?.location.name ?? '';
  const blockedNames =
    entry === null ? '' : time.names(entry.plan.blocked.map((printer) => printer.name));
  return (
    <section aria-labelledby={titleId} className="flex min-w-0 flex-col gap-2">
      <h2 id={titleId} className="m-0 font-medium text-meta text-muted">
        {named ? t`Next visit · ${name}` : <Trans>Next visit</Trans>}
      </h2>
      {body}
      {blockedNames !== '' && (
        <p className="m-0 text-meta text-muted">{t`Blocked: ${blockedNames}`}</p>
      )}
      {entry !== null && (
        <div className="flex flex-wrap items-start gap-x-2 gap-y-2">
          <OnMyWay locationId={entry.location.id} plan={entry.plan} now={now} />
          <QuickChange
            locationId={entry.location.id}
            zone={
              locations.find((location) => location.id === entry.location.id)?.timeZone ?? farmZone
            }
          />
        </div>
      )}
    </section>
  );
}

/**
 * The next visit of every location, in the server's order: one block each, named only when the farm
 * has more than one location.
 */
export function NextVisit({ printers, now }: NextVisitProps) {
  const visits = useQuery(visitQuery(useApi()));
  const locations = visits.data?.locations;
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {locations === undefined ? (
        <LocationBlock
          key="only"
          entry={null}
          failed={visits.isError}
          named={false}
          printers={printers}
          now={now}
        />
      ) : (
        locations.map((entry) => (
          <LocationBlock
            // A farm of one location keeps the block that showed "loading" instead of starting a new one.
            key={locations.length === 1 ? 'only' : entry.location.id}
            entry={entry}
            named={locations.length > 1}
            printers={printers}
            now={now}
          />
        ))
      )}
    </div>
  );
}
