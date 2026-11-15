import { Pedestrian } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useDevice } from '../../app/device.ts';
import { DayList, type DayListProps, Swatch } from './DayList.tsx';
import {
  type CalendarDay,
  type DayPerson,
  fullHours,
  fullTime,
  type LocationDay,
  shiftsOf,
  shortHours,
  shortTime,
} from './data.ts';

/** A cell lists at most this many people; the rest become "+2 more" (spec 5.2). */
const MAX_LINES = 5;
/** A phone's cell shows at most this many dots (spec 5.5). */
const MAX_DOTS = 4;

/** Short weekday names from Monday, in the interface language. */
export function useWeekdays(style: 'short' | 'narrow' = 'short'): string[] {
  const { i18n } = useLingui();
  return ISO_DAYS.map((iso) =>
    i18n.date(new Date(Date.UTC(2026, 10, 15 + iso, 12)), { weekday: style, timeZone: 'UTC' }),
  );
}

/** The ISO weekdays, Monday first. */
const ISO_DAYS = [1, 2, 3, 4, 5, 6, 7] as const;

/** "20 November, Friday": a day's title. */
export function useDayTitle() {
  const { i18n } = useLingui();
  return (date: string) => {
    const at = new Date(`${date}T12:00:00Z`);
    const day = i18n.date(at, { day: 'numeric', month: 'long', timeZone: 'UTC' });
    const weekday = i18n.date(at, { weekday: 'long', timeZone: 'UTC' });
    return `${day}, ${weekday}`;
  };
}

/** "3 visits from 15:20" (spec 8.3). */
function useVisitsLine() {
  const { t } = useLingui();
  return (day: CalendarDay) => {
    const count = day.visits.length;
    const first = fullTime(day.visits[0]?.at ?? 0);
    return t({
      message: plural(count, { one: `# visit from ${first}`, other: `# visits from ${first}` }),
    });
  };
}

/**
 * What a cell says to a screen reader (spec 5.4): "Friday 20 November: Cat tower closed, Barsik
 * 14:00–20:00, Murka day off".
 */
function useCellName() {
  const { t, i18n } = useLingui();
  const visitsLine = useVisitsLine();
  return (day: CalendarDay) => {
    const at = new Date(`${day.date}T12:00:00Z`);
    const title = i18n.date(at, {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      timeZone: 'UTC',
    });
    const parts = day.locations.flatMap((location) => {
      const place = location.name;
      const hours = fullHours(location.staffed);
      return [
        location.closed
          ? t`${place} closed`
          : location.staffed.length > 0
            ? t`${place} ${hours}`
            : place,
        ...location.people.map((person) => {
          const name = person.name;
          if (person.away?.kind === 'day_off') return t`${name} day off`;
          if (person.away?.kind === 'not_coming') return t`${name} not coming`;
          return `${name} ${fullHours(shiftsOf(person))}`;
        }),
      ];
    });
    if (day.visits.length > 0) parts.push(visitsLine(day));
    return parts.length === 0 ? title : `${title}: ${parts.join(', ')}`;
  };
}

function StaffedShort({ location }: { location: LocationDay }) {
  if (location.closed) {
    return (
      <span className="shrink-0 text-meta text-check">
        <Trans>closed</Trans>
      </span>
    );
  }
  if (location.staffed.length === 0) return null;
  return (
    <span className="mono shrink-0 text-meta text-faint">
      {location.staffed.map((s) => `${shortTime(s.from)}–${shortTime(s.to)}`).join(', ')}
    </span>
  );
}

function PersonLine({ person }: { person: DayPerson }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-meta">
      <Swatch colour={person.colour} />
      {person.away === null ? (
        <>
          <span className="truncate">{person.name}</span>
          <span className="mono ml-auto shrink-0 text-muted">{shortHours(person)}</span>
        </>
      ) : (
        <>
          <span className="truncate text-faint line-through">{person.name}</span>
          <span className="ml-auto shrink-0 text-faint">
            {person.away.kind === 'day_off' ? <Trans>day off</Trans> : <Trans>not coming</Trans>}
          </span>
        </>
      )}
    </span>
  );
}

function MonthCell({
  day,
  today,
  inMonth,
  grouped,
  onOpen,
}: {
  day: CalendarDay;
  today: string;
  inMonth: boolean;
  grouped: boolean;
  onOpen: () => void;
}) {
  const name = useCellName()(day);
  const visitsLine = useVisitsLine();
  const isToday = day.date === today;
  const single = grouped ? undefined : day.locations[0];
  let left = MAX_LINES;
  const groups = day.locations.map((location) => {
    const shown = location.people.slice(0, Math.max(0, left));
    left -= shown.length;
    return { location, shown };
  });
  const hidden = day.locations.reduce((sum, l) => sum + l.people.length, 0) - MAX_LINES;
  return (
    <button
      type="button"
      aria-label={name}
      onClick={onOpen}
      className={`flex min-h-32 min-w-0 cursor-pointer flex-col items-stretch gap-1 border-0 border-rule border-t border-l bg-transparent p-2 text-left text-text outline-brass-hi hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 ${inMonth ? '' : 'opacity-60'}`}
    >
      <span className="flex items-center justify-between gap-2">
        <span
          className={`mono inline-flex h-7 min-w-7 items-center justify-center rounded-full px-1 ${isToday ? 'border-2 border-brass-hi font-semibold' : inMonth ? '' : 'text-faint'}`}
        >
          {Number(day.date.slice(8))}
        </span>
        {single !== undefined && <StaffedShort location={single} />}
      </span>
      {groups.map(({ location, shown }) => (
        <span key={location.locationId} className="flex min-w-0 flex-col gap-0.5">
          {grouped && (
            <span className="flex min-w-0 items-baseline justify-between gap-2 text-meta">
              <span className="truncate text-muted">{location.name}</span>
              <StaffedShort location={location} />
            </span>
          )}
          {shown.map((person) => (
            <PersonLine key={`${location.locationId}-${person.userId}`} person={person} />
          ))}
        </span>
      ))}
      {hidden > 0 && (
        <span className="text-meta text-muted">
          <Trans>+{hidden} more</Trans>
        </span>
      )}
      {day.visits.length > 0 && (
        <span className="mt-auto flex min-w-0 items-center gap-1.5 text-meta text-brass-hi">
          <Pedestrian size={14} aria-hidden="true" className="shrink-0" />
          <span className="truncate">{visitsLine(day)}</span>
        </span>
      )}
    </button>
  );
}

function PhoneMonth({
  days,
  month,
  today,
  chosen,
  onChoose,
}: {
  days: CalendarDay[];
  month: string;
  today: string;
  chosen: string;
  onChoose: (date: string) => void;
}) {
  const name = useCellName();
  const weekdays = useWeekdays('narrow');
  return (
    <div>
      <div aria-hidden="true" className="grid grid-cols-7 pb-1 text-center text-meta text-muted">
        {ISO_DAYS.map((iso) => (
          <span key={iso}>{weekdays[iso - 1]}</span>
        ))}
      </div>
      <div className="grid grid-cols-7">
        {days.map((day) => {
          const inMonth = day.date.slice(0, 7) === month;
          const here = [
            ...new Map(
              day.locations
                .flatMap((l) => l.people)
                .filter((p) => p.away === null)
                .map((p) => [p.userId, p]),
            ).values(),
          ];
          return (
            <button
              key={day.date}
              type="button"
              aria-label={name(day)}
              aria-pressed={day.date === chosen}
              onClick={() => onChoose(day.date)}
              className={`flex min-h-14 min-w-0 cursor-pointer flex-col items-center gap-1 rounded-control border-0 py-1 text-text outline-brass-hi focus-visible:outline-2 ${day.date === chosen ? 'bg-brass-tint' : 'bg-transparent'} ${inMonth ? '' : 'opacity-50'}`}
            >
              <span
                className={`mono inline-flex h-7 min-w-7 items-center justify-center rounded-full ${day.date === today ? 'border-2 border-brass-hi font-semibold' : ''}`}
              >
                {Number(day.date.slice(8))}
              </span>
              <span className="flex gap-0.5">
                {here.slice(0, MAX_DOTS).map((person) => (
                  <span
                    key={person.userId}
                    className="size-1.5 rounded-full"
                    style={{ backgroundColor: person.colour }}
                  />
                ))}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export interface MonthViewProps
  extends Pick<DayListProps, 'todayAt' | 'rights' | 'operators' | 'weekOf'> {
  days: CalendarDay[];
  /** "YYYY-MM": the month shown; the days around it are dimmed. */
  month: string;
  today: string;
  grouped: boolean;
  /** The day chosen on a phone; null for today, or the first of the month. */
  chosen: string | null;
  onChoose: (date: string) => void;
  /** Opens the day on a computer. */
  onOpen: (date: string) => void;
}

/**
 * The month (presence calendar spec 5): a grid of the weeks that hold it, Monday first, on
 * hairlines. On a phone, seven columns of dates with a dot per person and the chosen day as a list
 * under the grid.
 */
export function MonthView({
  days,
  month,
  today,
  grouped,
  chosen,
  onChoose,
  onOpen,
  ...day
}: MonthViewProps) {
  const device = useDevice();
  const weekdays = useWeekdays();
  const dayTitle = useDayTitle();
  if (device === 'phone') {
    const pick = chosen ?? (today.slice(0, 7) === month ? today : `${month}-01`);
    const picked = days.find((d) => d.date === pick);
    return (
      <div className="flex flex-col gap-4">
        <PhoneMonth days={days} month={month} today={today} chosen={pick} onChoose={onChoose} />
        {picked !== undefined && (
          <section aria-label={dayTitle(picked.date)} className="flex flex-col gap-3">
            <h2 className="m-0 text-heading font-semibold">{dayTitle(picked.date)}</h2>
            <DayList day={picked} grouped={grouped} {...day} />
          </section>
        )}
      </div>
    );
  }
  return (
    <div className="grid grid-cols-7 border-rule border-r border-b">
      {weekdays.map((weekday) => (
        <div
          key={weekday}
          aria-hidden="true"
          className="border-rule border-l px-2 pb-1 text-meta text-muted capitalize"
        >
          {weekday}
        </div>
      ))}
      {days.map((d) => (
        <MonthCell
          key={d.date}
          day={d}
          today={today}
          inMonth={d.date.slice(0, 7) === month}
          grouped={grouped}
          onOpen={() => onOpen(d.date)}
        />
      ))}
    </div>
  );
}
