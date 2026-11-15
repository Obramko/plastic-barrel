import { Pedestrian } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useDevice } from '../../app/device.ts';
import {
  type CalendarDay,
  type DayPerson,
  fullHours,
  fullTime,
  shiftsOf,
  shortTime,
} from './data.ts';
import { useDayTitle, useWeekdays } from './MonthView.tsx';

/** One hour of the week's columns, in rem so a kiosk scales it. */
const HOUR_REM = 2.75;

/**
 * The hours the columns show: from an hour before the week's earliest start to an hour after its
 * latest end, at least 08:00 to 20:00 (presence calendar spec 6.1). In whole hours.
 */
export function hourRange(days: CalendarDay[]): [number, number] {
  const ends = days.flatMap((day) =>
    day.locations.flatMap((location) => [
      ...location.staffed.flatMap((s) => [s.from, s.to]),
      ...location.people.flatMap((p) => [
        ...p.pieces.flatMap((s) => [s.from, s.to]),
        ...(p.latest === undefined ? [] : [p.latest]),
      ]),
    ]),
  );
  const first = Math.min(8, ...ends.map((m) => Math.floor(m / 60) - 1));
  const last = Math.max(20, ...ends.map((m) => Math.ceil(m / 60) + 1));
  return [Math.max(0, first), Math.min(24, last)];
}

/** The whole hours from `from` up to `to`, `to` left out. */
const hoursOf = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, offset) => from + offset);

/** The people present that day, one entry per person and location. */
const presentOn = (day: CalendarDay) =>
  day.locations.flatMap((l) => l.people.filter((p) => p.away === null));

function Away({ day, grouped }: { day: CalendarDay; grouped: boolean }) {
  const away = day.locations.flatMap((l) => l.people.filter((p) => p.away !== null));
  const closed = day.locations.filter((l) => l.closed);
  if (away.length === 0 && closed.length === 0) return null;
  return (
    <span className="flex min-w-0 flex-col text-meta">
      {closed.map((location) => {
        const place = location.name;
        return (
          <span key={location.locationId} className="text-check">
            {grouped ? <Trans>{place} closed</Trans> : <Trans>closed</Trans>}
          </span>
        );
      })}
      {away.map((person) => (
        <span key={`${person.locationId}-${person.userId}`} className="break-words text-faint">
          <span className="line-through">{person.name}</span>{' '}
          {person.away?.kind === 'day_off' ? <Trans>day off</Trans> : <Trans>not coming</Trans>}
        </span>
      ))}
    </span>
  );
}

function Block({
  person,
  index,
  count,
  y,
  grouped,
  onOpen,
}: {
  person: DayPerson;
  index: number;
  count: number;
  y: (min: number) => number;
  grouped: boolean;
  onOpen: () => void;
}) {
  const { t } = useLingui();
  const left = `calc(${(index / count) * 100}% + 0.125rem)`;
  const width = `calc(${100 / count}% - 0.25rem)`;
  const shifts = shiftsOf(person);
  const end = shifts.at(-1)?.to ?? 0;
  const hours = shifts.map((s) => `${shortTime(s.from)}–${shortTime(s.to)}`).join(', ');
  const name = person.name;
  const place = person.locationName;
  const full = fullHours(shifts);
  const label = grouped ? t`${name}, ${place}: ${full}` : t`${name}: ${full}`;
  return (
    <>
      {person.pieces.map((piece, k) => (
        <button
          key={piece.from}
          type="button"
          aria-label={label}
          title={label}
          // One stop per person: the pieces after a break open the same day.
          {...(k === 0 ? {} : { tabIndex: -1, 'aria-hidden': true })}
          onClick={onOpen}
          className="absolute flex cursor-pointer flex-col items-start overflow-hidden rounded-sm border-0 border-l-4 px-1 py-0.5 text-left text-meta text-text outline-brass-hi focus-visible:outline-2"
          style={{
            left,
            width,
            top: `${y(piece.from)}rem`,
            height: `calc(${y(piece.to) - y(piece.from)}rem - 1px)`,
            borderColor: person.colour,
            backgroundColor: `color-mix(in oklab, ${person.colour} 28%, var(--color-ground))`,
          }}
        >
          {k === 0 && (
            <>
              <span className="max-w-full truncate font-medium">{person.name}</span>
              <span className="mono max-w-full truncate text-muted">{hours}</span>
              {grouped && <span className="max-w-full truncate text-muted">{place}</span>}
            </>
          )}
        </button>
      ))}
      {person.breaks.map((pause) => (
        <span
          key={`b${pause.from}`}
          aria-hidden="true"
          className="absolute border-l-2 border-dashed"
          style={{
            left: `calc(${(index / count) * 100}% + 0.1875rem)`,
            top: `${y(pause.from)}rem`,
            height: `${y(pause.to) - y(pause.from)}rem`,
            borderColor: person.colour,
          }}
        />
      ))}
      {person.latest !== undefined && (
        <span
          aria-hidden="true"
          className="absolute overflow-hidden rounded-sm border border-dashed px-1 text-meta text-muted"
          style={{
            left,
            width,
            top: `${y(end)}rem`,
            height: `calc(${y(person.latest) - y(end)}rem - 1px)`,
            borderColor: person.colour,
          }}
        >
          <span className="mono">…{shortTime(person.latest)}?</span>
        </span>
      )}
    </>
  );
}

function DayColumn({
  day,
  from,
  to,
  grouped,
  onOpen,
}: {
  day: CalendarDay;
  from: number;
  to: number;
  grouped: boolean;
  onOpen: () => void;
}) {
  const { t } = useLingui();
  const here = presentOn(day);
  const y = (min: number) => ((min - from * 60) / 60) * HOUR_REM;
  return (
    <div
      className="relative min-w-0 border-rule border-l"
      style={{ height: `${(to - from) * HOUR_REM}rem` }}
    >
      {hoursOf(from, to).map((hour) => (
        <span
          key={hour}
          aria-hidden="true"
          className="absolute inset-x-0 border-rule border-t"
          style={{ top: `${(hour - from) * HOUR_REM}rem` }}
        />
      ))}
      {day.locations.flatMap((location) =>
        location.staffed.map((s) => (
          <span
            key={`${location.locationId}-${s.from}`}
            aria-hidden="true"
            className="absolute inset-x-0 bg-field"
            style={{ top: `${y(s.from)}rem`, height: `${y(s.to) - y(s.from)}rem` }}
          />
        )),
      )}
      {here.map((person, index) => (
        <Block
          key={`${person.locationId}-${person.userId}`}
          person={person}
          index={index}
          count={Math.max(1, here.length)}
          y={y}
          grouped={grouped}
          onOpen={onOpen}
        />
      ))}
      {day.visits.map((visit) => {
        const time = fullTime(visit.at);
        const printers = visit.printers;
        return (
          <div
            key={`${visit.locationId}-${visit.at}`}
            className="pointer-events-none absolute inset-x-0 z-10 flex items-center border-brass-hi border-t-2"
            style={{ top: `${y(visit.at)}rem` }}
          >
            <span
              role="img"
              aria-label={t({
                message: plural(printers, {
                  one: `Planned visit at ${time}, # printer`,
                  other: `Planned visit at ${time}, # printers`,
                }),
              })}
              className="mono ml-auto inline-flex items-center gap-1 rounded-b-sm bg-brass-hi px-1 text-meta text-on-brass"
            >
              <Pedestrian size={12} aria-hidden="true" />
              {time} · {printers}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function HourScale({ from, to }: { from: number; to: number }) {
  return (
    <div aria-hidden="true" className="relative" style={{ height: `${(to - from) * HOUR_REM}rem` }}>
      {hoursOf(from, to).map((hour) => (
        <span
          key={hour}
          className="mono absolute right-2 -translate-y-1/2 text-meta text-faint"
          style={{ top: `${(hour - from) * HOUR_REM}rem` }}
        >
          {hour === from ? '' : String(hour).padStart(2, '0')}
        </span>
      ))}
    </div>
  );
}

export interface WeekViewProps {
  days: CalendarDay[];
  today: string;
  grouped: boolean;
  chosen: string | null;
  onChoose: (date: string) => void;
  onOpen: (date: string) => void;
}

/**
 * The week (presence calendar spec 6): seven columns of hours with a block per person, breaks cut
 * out, flexible ends dashed and planned visits across the column in brass. On a phone, a strip of
 * the seven days and one day's column under it.
 */
export function WeekView({ days, today, grouped, chosen, onChoose, onOpen }: WeekViewProps) {
  const { t } = useLingui();
  const device = useDevice();
  const weekdays = useWeekdays();
  const dayTitle = useDayTitle();
  const [from, to] = hourRange(days);
  const head = (day: CalendarDay, index: number) => (
    <button
      type="button"
      aria-label={t`Open ${dayTitle(day.date)}`}
      onClick={() => onOpen(day.date)}
      className="flex min-h-16 min-w-0 cursor-pointer flex-col items-start gap-0.5 border-0 border-rule border-l bg-transparent px-2 pb-2 text-left text-text outline-brass-hi hover:bg-surface-hover focus-visible:outline-2"
    >
      <span className="flex items-center gap-1.5">
        <span className="text-meta text-muted capitalize">{weekdays[index]}</span>
        <span
          className={`mono inline-flex h-7 min-w-7 items-center justify-center rounded-full ${day.date === today ? 'border-2 border-brass-hi font-semibold' : ''}`}
        >
          {Number(day.date.slice(8))}
        </span>
      </span>
      <Away day={day} grouped={grouped} />
    </button>
  );
  if (device === 'phone') {
    const pick = chosen ?? days.find((d) => d.date === today)?.date ?? days[0]?.date ?? '';
    const day = days.find((d) => d.date === pick);
    return (
      <div className="flex flex-col gap-3">
        <div className="grid grid-cols-7 gap-1">
          {days.map((d, index) => (
            <button
              key={d.date}
              type="button"
              aria-pressed={d.date === pick}
              aria-label={dayTitle(d.date)}
              onClick={() => onChoose(d.date)}
              className={`flex min-h-11 min-w-0 cursor-pointer flex-col items-center rounded-control border-0 py-1 text-text outline-brass-hi focus-visible:outline-2 ${d.date === pick ? 'bg-brass-tint' : 'bg-transparent'}`}
            >
              <span className="text-meta text-muted capitalize">{weekdays[index]}</span>
              <span
                className={`mono inline-flex h-7 min-w-7 items-center justify-center rounded-full ${d.date === today ? 'border-2 border-brass-hi font-semibold' : ''}`}
              >
                {Number(d.date.slice(8))}
              </span>
            </button>
          ))}
        </div>
        {day !== undefined && (
          <>
            <Away day={day} grouped={grouped} />
            <div className="grid grid-cols-[2.5rem_minmax(0,1fr)]">
              <HourScale from={from} to={to} />
              <DayColumn
                day={day}
                from={from}
                to={to}
                grouped={grouped}
                onOpen={() => onOpen(day.date)}
              />
            </div>
          </>
        )}
      </div>
    );
  }
  return (
    <div className="grid grid-cols-[3rem_repeat(7,minmax(0,1fr))] border-rule border-r">
      <span />
      {days.map((day, index) => (
        <div key={day.date} className="contents">
          {head(day, index)}
        </div>
      ))}
      <HourScale from={from} to={to} />
      {days.map((day) => (
        <DayColumn
          key={day.date}
          day={day}
          from={from}
          to={to}
          grouped={grouped}
          onOpen={() => onOpen(day.date)}
        />
      ))}
    </div>
  );
}
