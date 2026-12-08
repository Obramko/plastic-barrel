import { PauseOutline, WarningAlt } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Fragment, type ReactNode, useId, useState } from 'react';
import {
  errorMessage,
  type LocationVisit,
  type PrinterView,
  useApi,
  type Visit,
  type VisitPlan,
  type VisitResponse,
} from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import { mergeVisit } from '../../app/events.ts';
import { locationsQuery } from '../../app/locations.ts';
import { VISIT_KEY, visitQuery } from '../../app/printers.ts';
import { can, useMe } from '../../app/session.ts';
import { useSettings } from '../../app/settings.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { QuickChange } from '../schedule/QuickChange.tsx';
import { attentionList, type SightBatch, sightBatches } from './attention.ts';
import { NOW_WITHIN_S, secondsUntil, useTimeText } from './time.ts';

type Stretch = { userId: string | null; username: string | null; from: string; to: string };
/** A stretch of `GET /api/presence`, with when its owner leaves that day. */
type DayStretch = Stretch & { dayEnd: string };

/** A day short of the 14 days `GET /api/presence` allows, so a clock running fast stays inside. */
const PRESENCE_AHEAD_MS = 13 * 24 * 3_600_000;

/**
 * Who is at a location from now on, far enough ahead to see past a weekend off. The key starts like
 * the one of the quick changes, so what refreshes those refreshes this.
 */
function usePresenceAhead(locationId: string, now: Date): DayStretch[] {
  const api = useApi();
  const presence = useQuery({
    queryKey: ['presence', locationId, 'ahead'],
    queryFn: async () => {
      const to = new Date(now.getTime() + PRESENCE_AHEAD_MS).toISOString();
      const { data } = await api.GET('/api/presence', { params: { query: { locationId, to } } });
      return data ?? [];
    },
  });
  return presence.data ?? [];
}

/** The breaks that cut those stretches (scheduler spec 4.1b), over the same span. */
function useBreaksAhead(locationId: string, now: Date): Stretch[] {
  const api = useApi();
  const breaks = useQuery({
    queryKey: ['presence', locationId, 'ahead', 'breaks'],
    queryFn: async () => {
      const to = new Date(now.getTime() + PRESENCE_AHEAD_MS).toISOString();
      const { data } = await api.GET('/api/presence/breaks', {
        params: { query: { locationId, to } },
      });
      return data ?? [];
    },
  });
  return breaks.data ?? [];
}

/**
 * "On a break until 13:40: Luna", one line for each time people come back from the breaks they are
 * on at `at`. Without `named`, a break of the staffed hours says only until when.
 */
function OnBreak({
  breaks,
  at,
  now,
  named,
  className,
}: {
  breaks: Stretch[];
  at: Date;
  now: Date;
  named: boolean;
  className: string;
}) {
  const time = useTimeText();
  const away = breaks.filter(
    (one) =>
      Date.parse(one.from) <= at.getTime() &&
      at.getTime() < Date.parse(one.to) &&
      (!named || one.username !== null),
  );
  const ends = [...new Set(away.map((one) => Date.parse(one.to)))].sort((a, b) => a - b);
  return ends.map((end) => {
    const back = new Date(end);
    const names = time.names([
      ...new Set(
        away
          .filter((one) => Date.parse(one.to) === end)
          .map((one) => one.username)
          .filter((name) => name !== null),
      ),
    ]);
    return (
      <p key={end} className={`m-0 flex items-start gap-1.5 ${className}`}>
        <PauseOutline size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-pause" />
        <span>
          {names === '' ? (
            <Trans>
              On a break until <Moment at={back} now={now} className="text-text" />
            </Trans>
          ) : (
            <Trans>
              On a break until <Moment at={back} now={now} className="text-text" />:{' '}
              <span className="text-text">{names}</span>
            </Trans>
          )}
        </span>
      </p>
    );
  });
}

function covers(stretch: Stretch, at: Date): boolean {
  return Date.parse(stretch.from) <= at.getTime() && at.getTime() <= Date.parse(stretch.to);
}

/** The usernames of the people there at `at`; the staffed hours have none. */
function peopleAt(stretches: Stretch[], at: Date): string[] {
  const names = stretches.filter((stretch) => covers(stretch, at)).map((s) => s.username);
  return [...new Set(names.filter((name) => name !== null))];
}

/**
 * The people on shift at `at` with when each leaves that day (past a break), whoever leaves first
 * first; and when the working hours end that day, unless someone stays as long: a person on shift,
 * or one on a break at `at` whose day goes on after it.
 */
function shiftEnds(
  stretches: DayStretch[],
  breaks: Stretch[],
  at: Date,
): { people: Array<{ name: string; until: Date }>; hoursUntil: Date | null } {
  const until = new Map<string, number>();
  for (const stretch of stretches) {
    if (stretch.username === null || !covers(stretch, at)) continue;
    const end = Date.parse(stretch.dayEnd);
    until.set(stretch.username, Math.max(until.get(stretch.username) ?? end, end));
  }
  const people = [...until]
    .map(([name, end]) => ({ name, until: new Date(end) }))
    .sort((a, b) => a.until.getTime() - b.until.getTime());
  const hours = stretches.find((stretch) => stretch.userId === null && covers(stretch, at));
  if (hours === undefined) return { people, hoursUntil: null };
  const back = breaks
    .filter((one) => one.userId !== null && covers(one, at) && Date.parse(one.to) > at.getTime())
    .flatMap((one) =>
      stretches.filter((s) => s.userId === one.userId && s.from === one.to).map((s) => s.dayEnd),
    )
    .map((end) => Date.parse(end));
  const reach = [...people.map((person) => person.until.getTime()), ...back];
  const end = Date.parse(hours.dayEnd);
  return { people, hoursUntil: reach.some((one) => one >= end) ? null : new Date(end) };
}

/** A clock time, after its day when it is most of a day away. */
function Moment({ at, now, className = '' }: { at: Date; now: Date; className?: string }) {
  const time = useTimeText();
  const dates = useDates();
  const day = time.weekday(at, now);
  return (
    <span className={className}>
      {day !== null && `${day} `}
      <time dateTime={at.toISOString()} className="mono">
        {dates.time(at)}
      </time>
    </span>
  );
}

function ActionLabel({ action }: { action: Visit['printers'][number]['action'] }) {
  if (action === 'spool_change') return <Trans>Change the spool</Trans>;
  if (action === 'check') return <Trans>Check the printer</Trans>;
  if (action === 'look') return <Trans>See why it paused</Trans>;
  return <Trans>Clear the plate</Trans>;
}

/** One line for the printers of a location that ask for a check after the manager lost sight of them. */
function BatchLine({ batch, now }: { batch: SightBatch; now: Date }) {
  const { t } = useLingui();
  const time = useTimeText();
  const count = batch.items.length;
  const { name } = batch.location;
  const clock = batch.since === null ? null : time.clock(batch.since, now);
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 py-2 desk:grid-cols-[minmax(6rem,1fr)_minmax(8rem,1fr)_9rem]">
      <span className="font-semibold text-label">
        {t({
          message: plural(count, { one: `# printer in ${name}`, other: `# printers in ${name}` }),
        })}
      </span>
      <span className="col-start-1 row-start-2 text-muted desk:col-start-auto desk:row-start-auto">
        <Trans>Check the printers</Trans>
      </span>
      {clock !== null && (
        <span className="col-start-2 row-start-1 whitespace-nowrap text-right text-muted desk:col-start-auto desk:row-start-auto">
          <Trans>
            waiting since <span className="mono">{clock}</span>
          </Trans>
        </span>
      )}
    </li>
  );
}

/**
 * The printers of a visit in the order they become ready: what each needs and since when. The checks
 * of a location that lost sight of its printers are one line, where the first of them stands.
 */
function WalkList({
  visit,
  now,
  batches,
}: {
  visit: Visit;
  now: Date;
  batches: readonly SightBatch[];
}) {
  const time = useTimeText();
  const batchOf = new Map(
    batches.flatMap((batch) => batch.items.map((item) => [item.printer.id, batch] as const)),
  );
  const drawn = new Set<SightBatch>();
  return (
    <ol className="m-0 flex min-w-0 list-none flex-col p-0">
      {visit.printers.map((printer) => {
        const batch = printer.action === 'check' ? batchOf.get(printer.id) : undefined;
        if (batch !== undefined) {
          if (drawn.has(batch)) return null;
          drawn.add(batch);
          return <BatchLine key={`batch:${batch.location.id}`} batch={batch} now={now} />;
        }
        const ready = new Date(printer.readyAt);
        const clock = time.clock(ready, now);
        return (
          <li
            key={printer.id}
            className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 py-2 desk:grid-cols-[minmax(6rem,1fr)_minmax(8rem,1fr)_9rem]"
          >
            {/* On a phone the name's 44 px target reaches over the action under it, which lets
                clicks through to it; the target takes no room, so a name on two lines pushes the
                action down instead of running into it. */}
            <Link
              to="/printers/$printerId"
              params={{ printerId: printer.id }}
              className="relative font-semibold text-label text-text no-underline before:absolute before:inset-x-0 before:-top-2 before:-bottom-4 before:content-[''] hover:underline desk:before:hidden"
            >
              {printer.name}
            </Link>
            <span className="pointer-events-none col-start-1 row-start-2 text-muted desk:pointer-events-auto desk:col-start-auto desk:row-start-auto">
              <ActionLabel action={printer.action} />
            </span>
            <span className="col-start-2 row-start-1 whitespace-nowrap text-right text-muted desk:col-start-auto desk:row-start-auto">
              {secondsUntil(ready, now) > 0 ? (
                <Trans>
                  ready at <span className="mono">{clock}</span>
                </Trans>
              ) : (
                <Trans>
                  waiting since <span className="mono">{clock}</span>
                </Trans>
              )}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/**
 * Who is on shift at the visit and until when each is there that day, from the location's presence;
 * when the working hours end, unless someone stays as long; and who is on a break then. Nothing when
 * there is none of these.
 */
function OnShift({ locationId, at, now }: { locationId: string; at: Date; now: Date }) {
  const stretches = usePresenceAhead(locationId, now);
  const breaks = useBreaksAhead(locationId, now);
  const { people, hoursUntil } = shiftEnds(stretches, breaks, at);
  return (
    <>
      {people.length > 0 && (
        <p className="m-0 break-words text-meta text-muted">
          <Trans>On shift:</Trans>{' '}
          {people.map(({ name, until }, index) => (
            <Fragment key={name}>
              {index > 0 && ', '}
              {/* A long name wraps; its time stays with "until". */}
              <Trans>
                <span className="text-text">{name}</span>{' '}
                <span className="whitespace-nowrap">
                  until <Moment at={until} now={now} className="text-text" />
                </span>
              </Trans>
            </Fragment>
          ))}
        </p>
      )}
      {hoursUntil !== null && (
        <p className="m-0 text-meta text-muted">
          <Trans>
            Working hours until <Moment at={hoursUntil} now={now} className="text-text" />
          </Trans>
        </p>
      )}
      <OnBreak breaks={breaks} at={at} now={now} named className="text-meta text-muted" />
    </>
  );
}

/** A printer ready just after the farm empties, and what staying for it would save. */
function NearMissLine({
  miss,
  clearMinS,
  now,
}: {
  miss: VisitPlan['nearMisses'][number];
  clearMinS: number;
  now: Date;
}) {
  const time = useTimeText();
  const ready = new Date(miss.readyAt);
  const stay = new Date(Math.ceil((ready.getTime() + clearMinS * 1000) / 60_000) * 60_000);
  const { name } = miss;
  const gap = time.duration(secondsUntil(ready, new Date(miss.leavesAt)));
  const readyClock = time.clock(ready, now);
  const stayClock = time.clock(stay, now);
  const saved =
    miss.clearedAt === null ? null : time.rough(secondsUntil(new Date(miss.clearedAt), ready));
  return (
    <p className="m-0 flex items-start gap-2">
      <WarningAlt size={16} aria-hidden="true" className="mt-1 shrink-0 text-check" />
      <span>
        {saved === null ? (
          <Trans>
            {name} is ready at <span className="mono">{readyClock}</span>, {gap} after the farm
            empties. Nobody is scheduled for the next two days; staying until{' '}
            <span className="mono">{stayClock}</span> clears it.
          </Trans>
        ) : (
          <Trans>
            {name} is ready at <span className="mono">{readyClock}</span>, {gap} after the farm
            empties. Staying until <span className="mono">{stayClock}</span> saves {saved} of
            idling.
          </Trans>
        )}
      </span>
    </p>
  );
}

/**
 * When someone next comes to a location nobody is at; nothing while someone is there. People on a
 * break are named with the time they come back, and "Next at the farm" is left out when nobody
 * comes before that.
 */
function NextPresence({ locationId, now }: { locationId: string; now: Date }) {
  const time = useTimeText();
  const stretches = usePresenceAhead(locationId, now);
  const breaks = useBreaksAhead(locationId, now);
  if (stretches.some((stretch) => covers(stretch, now))) return null;
  const backs = breaks
    .filter((one) => Date.parse(one.from) <= now.getTime() && now.getTime() < Date.parse(one.to))
    .map((one) => Date.parse(one.to));
  const ahead = stretches
    .map((stretch) => Date.parse(stretch.from))
    .filter((start) => start > now.getTime());
  const next = ahead.length === 0 ? null : Math.min(...ahead);
  const onBreak = (
    <OnBreak breaks={breaks} at={now} now={now} named={false} className="text-muted" />
  );
  if (next === null || (backs.length > 0 && next >= Math.min(...backs))) {
    return backs.length === 0 ? null : onBreak;
  }
  const at = new Date(next);
  const names = time.names(peopleAt(stretches, at));
  return (
    <>
      {onBreak}
      <p className="m-0 text-muted">
        {names === '' ? (
          <Trans>
            Next at the farm: <Moment at={at} now={now} className="text-text" />
          </Trans>
        ) : (
          <Trans>
            Next at the farm: <Moment at={at} now={now} className="text-text" />, {names}
          </Trans>
        )}
      </p>
    </>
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
  const setter = way?.setBy?.username ?? '';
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
            {setter !== '' && <span className="text-meta text-muted">{t`Said by ${setter}`}</span>}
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
    .filter((printer) => printer.state !== 'paused' && printer.endsAt !== null)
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
 * so the block keeps its place when the plan arrives): when a person can go to its printers next,
 * who is on shift then and what each printer needs, as the server planned it with the shift's values
 * (spec 2.1.8, ADR 0017). Under it come the near misses, the viewer's own time when their values
 * give another one, the visit after, and when they will be called or that nobody is. Once the call
 * time has passed, the header says it is time to go. With more than one location the heading names
 * the location. The browser only formats the plan; it never works one out.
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
  const batches = sightBatches(attentionList(printers, now)).batches;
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
        <NextPresence locationId={location.id} now={now} />
      </div>
    );
  } else {
    const { plan } = entry;
    const { after, yours } = plan;
    const canGoAt = new Date(next.canGoAt);
    const shouldGoAt = next.shouldGoAt === null ? null : new Date(next.shouldGoAt);
    const wait = secondsUntil(canGoAt, now);
    const called = shouldGoAt !== null && secondsUntil(shouldGoAt, now) < NOW_WITHIN_S;
    // Seconds past the should-go time. Under a minute late is not worth saying.
    const late = shouldGoAt === null ? 0 : -secondsUntil(shouldGoAt, now);
    const idle = plan.idleWithinAllowance.length;
    // The reminder goes by the person's own values, the plan by the shift's.
    const ownCall = yours === null ? next.shouldGoAt : yours.shouldGoAt;
    const ownCallAt = ownCall === null ? null : new Date(ownCall);
    const remindClock =
      ownCallAt === null ||
      secondsUntil(ownCallAt, now) < NOW_WITHIN_S ||
      ownCallAt.getTime() <= canGoAt.getTime()
        ? null
        : time.clock(ownCallAt, now);
    const yoursAt = yours?.canGoAt === next.canGoAt ? yours.shouldGoAt : (yours?.canGoAt ?? null);
    const yoursClock = yoursAt === null ? null : time.clock(new Date(yoursAt), now);
    const thenNames =
      after === null ? '' : time.names(after.printers.map((printer) => printer.name));
    body = (
      <>
        <div className="grid gap-x-12 gap-y-2 desk:grid-cols-[minmax(13rem,17rem)_minmax(0,38rem)] desk:items-start">
          <div className="flex min-w-0 flex-col gap-1">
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
            <OnShift locationId={entry.location.id} at={wait > 0 ? canGoAt : now} now={now} />
          </div>
          <WalkList visit={next} now={now} batches={batches} />
        </div>
        {plan.nearMisses.map((miss) => (
          <NearMissLine key={miss.id} miss={miss} clearMinS={plan.inForce.clearMinS} now={now} />
        ))}
        {yoursClock !== null && (
          <p className="m-0 text-meta text-muted">
            <Trans>
              With your settings: <span className="mono">{yoursClock}</span>
            </Trans>
          </p>
        )}
        {after !== null && (
          <p className="m-0 flex flex-wrap items-baseline gap-x-2 text-meta text-muted">
            <span>
              <Trans>The visit after</Trans>
            </span>
            <span className="font-semibold text-text">
              <Moment at={new Date(after.canGoAt)} now={now} className="text-label" />
            </span>
            <span>{thenNames}</span>
          </p>
        )}
        {remindClock !== null && remindClock !== yoursClock && (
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
