import type { paths } from '@plastic-barrel/sdk';
import { useQuery } from '@tanstack/react-query';
import { ApiError, useApi } from '../../app/api.ts';
import type { VisitForecast } from '../../app/visits.ts';

/** Who is at the farm on a span of dates, as `GET /api/presence/calendar` answers. */
export type CalendarData =
  paths['/api/presence/calendar']['get']['responses'][200]['content']['application/json'];
type ApiLocation = CalendarData['locations'][number];
type ApiPerson = ApiLocation['days'][number]['people'][number];
export type SaidChange = ApiPerson['changes'][number];

/** Every read of the calendar; a change to presence fetches them again. */
export const CALENDAR_KEY = ['schedules', 'calendar'] as const;

/** The longest span the read takes: six weeks, a month grid. */
export const MAX_DAYS = 42;

/** `day` moved by `days` calendar days. */
export function addDays(day: string, days: number): string {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** The Monday of the week `day` falls in. */
export function mondayOf(day: string): string {
  const weekday = new Date(`${day}T12:00:00Z`).getUTCDay();
  return addDays(day, -((weekday + 6) % 7));
}

/** The first of the month after the one `day` falls in. */
export function nextMonth(day: string): string {
  const date = new Date(`${day.slice(0, 7)}-01T12:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + 1);
  return date.toISOString().slice(0, 10);
}

/** The first of the month before the one `day` falls in. */
export function previousMonth(day: string): string {
  const date = new Date(`${day.slice(0, 7)}-01T12:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() - 1);
  return date.toISOString().slice(0, 10);
}

/** The dates a month grid shows: whole weeks from Monday that hold the month of `day`. */
export function monthGrid(day: string): { from: string; to: string } {
  const from = mondayOf(`${day.slice(0, 7)}-01`);
  const last = addDays(nextMonth(day), -1);
  return { from, to: addDays(mondayOf(last), 6) };
}

const wallClocks = new Map<string, Intl.DateTimeFormat>();

/** The local date and the minutes since its midnight of `at` in `zone`. */
function wallClock(at: Date, zone: string): { date: string; minutes: number } {
  let format = wallClocks.get(zone);
  if (format === undefined) {
    format = new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    wallClocks.set(zone, format);
  }
  const parts = format.formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((one) => one.type === type)?.value ?? '00';
  return {
    date: `${part('year')}-${part('month')}-${part('day')}`,
    minutes: Number(part('hour')) * 60 + Number(part('minute')),
  };
}

/** The local date `at` falls on in `zone`. */
export function localDate(at: Date, zone: string): string {
  return wallClock(at, zone).date;
}

/**
 * Minutes from the local midnight that starts `date` to the wall-clock time of `iso` in `zone`, so a
 * stretch reads "09:00–18:00" on the day the clocks change too. The next midnight is 1440.
 */
export function minutesOn(iso: string, date: string, zone: string): number {
  const clock = wallClock(new Date(iso), zone);
  const days = Math.round(
    (Date.parse(`${clock.date}T12:00:00Z`) - Date.parse(`${date}T12:00:00Z`)) / 86_400_000,
  );
  return clock.minutes + days * 1440;
}

/** "9", "9:30", "24" from minutes. */
export function shortTime(min: number): string {
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return m === 0 ? String(h) : `${h}:${String(m).padStart(2, '0')}`;
}

/** "09:00" from minutes; the next midnight is "24:00". */
export function fullTime(min: number): string {
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** A span of a local day in minutes from its midnight. */
export interface Span {
  from: number;
  to: number;
}

/** A person on one date at one location, as the calendar draws them. */
export interface DayPerson {
  userId: string;
  name: string;
  colour: string;
  locationId: string;
  locationName: string;
  /** When they are there, cut by their breaks; empty when away. */
  pieces: Span[];
  breaks: Span[];
  /** A flexible end: they may stay until then. */
  latest?: number;
  away: { kind: 'day_off' | 'not_coming'; by: string | null; at: string | null } | null;
  exceptionId: string | null;
  changes: SaidChange[];
}

/** One location on one date. */
export interface LocationDay {
  locationId: string;
  name: string;
  zone: string;
  date: string;
  staffed: Span[];
  closed: boolean;
  exceptionId: string | null;
  /** Present first, by arrival; then the ones who are away. */
  people: DayPerson[];
}

/** A planned visit on a date, at a location. */
export interface DayVisit {
  locationId: string;
  at: number;
  printers: number;
  names: string[];
}

/** One date of the calendar: the locations shown that have anyone or staffed hours that day. */
export interface CalendarDay {
  date: string;
  locations: LocationDay[];
  visits: DayVisit[];
}

/** A person and their colour, for the legend. */
export interface LegendEntry {
  userId: string;
  name: string;
  colour: string;
}

/** The series colours people take, in the order the schedules page used. */
export const COLOURS = [
  'var(--color-series-1)',
  'var(--color-series-2)',
  'var(--color-series-4)',
  'var(--color-series-3)',
  'var(--color-series-5)',
  'var(--color-series-6)',
];

/** Each person's colour, the same at every location: by username over everyone in the read. */
export function colours(data: CalendarData): Map<string, LegendEntry> {
  const people = new Map<string, string>();
  for (const location of data.locations) {
    for (const person of location.people) people.set(person.userId, person.username);
  }
  const sorted = [...people].sort(([, a], [, b]) => a.localeCompare(b));
  return new Map(
    sorted.map(([userId, name], index) => [
      userId,
      { userId, name, colour: COLOURS[index % COLOURS.length] ?? '' },
    ]),
  );
}

/** The days of the read for the locations shown (`null`: all of them), with the planned visits. */
export function calendarDays(
  data: CalendarData,
  shown: string | null,
  forecast?: VisitForecast,
): CalendarDay[] {
  const palette = colours(data);
  const locations = data.locations.filter((l) => shown === null || l.locationId === shown);
  const names = new Map(
    data.locations.flatMap((l) => l.people.map((p) => [p.userId, p.username] as const)),
  );
  const count = locations[0]?.days.length ?? 0;
  return Array.from({ length: count }, (_, index) => {
    const date = locations[0]?.days[index]?.date ?? '';
    const days = locations.flatMap((location) => {
      const day = location.days[index];
      if (day === undefined) return [];
      const zone = location.timeZone;
      const span = (s: { from: string; to: string }): Span => ({
        from: minutesOn(s.from, date, zone),
        to: minutesOn(s.to, date, zone),
      });
      const people: DayPerson[] = day.people.map((person) => {
        const last = person.stretches.at(-1);
        return {
          userId: person.userId,
          name: palette.get(person.userId)?.name ?? '',
          colour: palette.get(person.userId)?.colour ?? '',
          locationId: location.locationId,
          locationName: location.name,
          pieces: person.stretches.map(span),
          breaks: person.breaks.map(span),
          ...(last?.latestEnd === undefined
            ? {}
            : { latest: minutesOn(last.latestEnd, date, zone) }),
          away:
            person.away === null
              ? null
              : {
                  kind: person.away.kind,
                  by: person.away.by?.username ?? null,
                  at: person.away.at,
                },
          exceptionId: person.exceptionId,
          changes: person.changes,
        };
      });
      people.sort(
        (a, b) =>
          (a.pieces[0]?.from ?? 9999) - (b.pieces[0]?.from ?? 9999) || a.name.localeCompare(b.name),
      );
      return [
        {
          locationId: location.locationId,
          name: location.name,
          zone,
          date,
          staffed: day.staffed.map(span),
          closed: day.closed,
          exceptionId: day.exceptionId,
          people,
        },
      ];
    });
    const visits = locations.flatMap((location) =>
      (forecast?.locations.find((l) => l.locationId === location.locationId)?.visits ?? [])
        .filter((visit) => localDate(new Date(visit.at), location.timeZone) === date)
        .map((visit) => ({
          locationId: location.locationId,
          at: minutesOn(visit.at, date, location.timeZone),
          printers: visit.printers.length,
          names: visit.userIds.map((id) => names.get(id) ?? '…'),
        })),
    );
    visits.sort((a, b) => a.at - b.at);
    return {
      date,
      // With every location shown, a location with nobody and no staffed hours that day is left out.
      locations:
        shown === null
          ? days.filter((d) => d.people.length > 0 || d.staffed.length > 0 || d.closed)
          : days,
      visits,
    };
  });
}

/** The people of the read for the locations shown, each once, by name. */
export function legendOf(data: CalendarData, shown: string | null): LegendEntry[] {
  const palette = colours(data);
  const ids = new Set(
    data.locations
      .filter((l) => shown === null || l.locationId === shown)
      .flatMap((l) => l.people.map((p) => p.userId)),
  );
  return [...palette.values()].filter((entry) => ids.has(entry.userId));
}

/** The calendar from `from` to `to`, both local dates and inclusive. */
export function useCalendar(from: string, to: string, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: [...CALENDAR_KEY, from, to],
    enabled,
    queryFn: async () => {
      const { data, response } = await api.GET('/api/presence/calendar', {
        params: { query: { from, to } },
      });
      if (data === undefined) throw new ApiError('GET /api/presence/calendar', response.status);
      return data;
    },
  });
}

/** A person's shifts that day: their pieces joined again across their breaks. */
export function shiftsOf(person: Pick<DayPerson, 'pieces' | 'breaks'>): Span[] {
  const shifts: Span[] = [];
  for (const piece of person.pieces) {
    const last = shifts.at(-1);
    const bridged = person.breaks.some(
      (b) => last !== undefined && b.from === last.to && b.to === piece.from,
    );
    if (last !== undefined && bridged) last.to = piece.to;
    else shifts.push({ ...piece });
  }
  return shifts;
}

/** "9–18…22": a person's shifts in short hours with a flexible end, for a month cell. */
export function shortHours(person: DayPerson): string {
  const text = shiftsOf(person)
    .map((s) => `${shortTime(s.from)}–${shortTime(s.to)}`)
    .join(', ');
  return person.latest === undefined ? text : `${text}…${shortTime(person.latest)}`;
}

/** "09:00–18:00, 19:00–21:00": spans in full hours. */
export function fullHours(spans: Span[]): string {
  return spans.map((s) => `${fullTime(s.from)}–${fullTime(s.to)}`).join(', ');
}
