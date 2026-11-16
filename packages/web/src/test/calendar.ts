import type { LocationView } from '../app/locations.ts';
import type { CalendarData } from '../features/calendar/data.ts';

// A cat farm for the calendar's tests, in UTC. The cat tower is staffed Monday to Friday 09:00-18:00
// and closed on Friday 30 October. Murka works there Monday to Friday 09:00-18:00 with lunch
// 13:00-14:00 and has that Friday off; Barsik Monday, Wednesday and Friday 14:00-20:00, maybe until
// 22:00, and said he is not coming on Wednesday 28 October; Pushok at the weekend 10:00-16:00.
// Ryzhyk works in the attic on Tuesday and Thursday 10:00-19:00 and in the tower on Saturday
// 12:00-15:00.

export const TOWER: LocationView = {
  id: '00000000-0000-4000-8000-0000000000a1',
  name: 'Cat tower',
  timeZone: null,
  isDefault: true,
  sort: 0,
  lastVisitAt: null,
  powerSourceId: null,
};
export const ATTIC: LocationView = {
  ...TOWER,
  id: '00000000-0000-4000-8000-0000000000a2',
  name: 'Attic',
  isDefault: false,
  sort: 1,
};

export const MURKA = '00000000-0000-4000-8000-0000000000b1';
export const BARSIK = '00000000-0000-4000-8000-0000000000b2';
export const PUSHOK = '00000000-0000-4000-8000-0000000000b3';
export const RYZHYK = '00000000-0000-4000-8000-0000000000b4';
/** Operates printers but has nothing at any location yet. */
export const TIHON = '00000000-0000-4000-8000-0000000000b5';
export const MURKA_OFF = '00000000-0000-4000-8000-0000000000e1';
export const TOWER_CLOSED = '00000000-0000-4000-8000-0000000000e2';

type Week = { days: number[]; from: string; to: string; latest?: string; breakFrom?: string };

const TOWER_PEOPLE: Array<{ userId: string; username: string; week: Week }> = [
  {
    userId: BARSIK,
    username: 'barsik',
    week: { days: [1, 3, 5], from: '14:00', to: '20:00', latest: '22:00' },
  },
  {
    userId: MURKA,
    username: 'murka',
    week: { days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00', breakFrom: '13:00' },
  },
  { userId: PUSHOK, username: 'pushok', week: { days: [6, 7], from: '10:00', to: '16:00' } },
  { userId: RYZHYK, username: 'ryzhyk', week: { days: [6], from: '12:00', to: '15:00' } },
];
const ATTIC_PEOPLE: typeof TOWER_PEOPLE = [
  { userId: RYZHYK, username: 'ryzhyk', week: { days: [2, 4], from: '10:00', to: '19:00' } },
];

const addDays = (day: string, n: number) => {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + n);
  return date.toISOString().slice(0, 10);
};
const iso = (day: string) => ((new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7) + 1;
const at = (date: string, hhmm: string) => `${date}T${hhmm}:00.000Z`;
const hour = (hhmm: string) => `${String(Number(hhmm.slice(0, 2)) + 1).padStart(2, '0')}:00`;

function personDay(
  date: string,
  person: (typeof TOWER_PEOPLE)[number],
): CalendarData['locations'][number]['days'][number]['people'][number] | null {
  const { week } = person;
  if (!week.days.includes(iso(date))) return null;
  const base = { userId: person.userId, exceptionId: null, changes: [] };
  if (person.userId === MURKA && date === '2026-10-30') {
    return {
      ...base,
      stretches: [],
      breaks: [],
      away: { kind: 'day_off', by: { userId: null, username: 'whiskers' }, at: null },
      exceptionId: MURKA_OFF,
    };
  }
  if (person.userId === BARSIK && date === '2026-10-28') {
    return {
      ...base,
      stretches: [],
      breaks: [],
      away: {
        kind: 'not_coming',
        by: { userId: BARSIK, username: 'barsik' },
        at: '2026-10-26T08:00:00.000Z',
      },
    };
  }
  const latest = week.latest === undefined ? {} : { latestEnd: at(date, week.latest) };
  if (person.userId === BARSIK && date === '2026-10-26') {
    // Barsik said he stays until 21:00 that Monday; the flexible end is known then.
    return {
      ...base,
      stretches: [{ from: at(date, week.from), to: at(date, '21:00') }],
      breaks: [],
      away: null,
      changes: [
        {
          kind: 'stay_until',
          at: at(date, '21:00'),
          saidBy: { userId: BARSIK, username: 'barsik' },
          saidAt: '2026-10-26T18:00:00.000Z',
        },
      ],
    };
  }
  if (week.breakFrom !== undefined) {
    const back = hour(week.breakFrom);
    return {
      ...base,
      stretches: [
        { from: at(date, week.from), to: at(date, week.breakFrom) },
        { from: at(date, back), to: at(date, week.to), ...latest },
      ],
      breaks: [{ from: at(date, week.breakFrom), to: at(date, back) }],
      away: null,
    };
  }
  return {
    ...base,
    stretches: [{ from: at(date, week.from), to: at(date, week.to), ...latest }],
    breaks: [],
    away: null,
  };
}

/** The calendar of the cat farm from `from` to `to`, as the server answers it. */
export function calendarBody(from: string, to: string): CalendarData {
  const count = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
  const dates = Array.from({ length: count }, (_, i) => addDays(from, i));
  const location = (
    place: LocationView,
    people: typeof TOWER_PEOPLE,
    staffed: boolean,
  ): CalendarData['locations'][number] => ({
    locationId: place.id,
    name: place.name,
    timeZone: 'UTC',
    hours: staffed
      ? ([1, 2, 3, 4, 5] as const).map((day) => ({ day, from: '09:00', to: '18:00' }))
      : [],
    hoursBreaks: [],
    hoursFree: [],
    people: people.map(({ userId, username, week }) => ({
      userId,
      username,
      weekly: week.days.map((day) => ({
        day: day as 1,
        from: week.from,
        to: week.to,
        ...(week.latest === undefined ? {} : { latest: week.latest }),
      })),
      breaks:
        week.breakFrom === undefined
          ? []
          : [{ days: week.days as 1[], from: week.breakFrom, to: hour(week.breakFrom) }],
      freeHours: [],
    })),
    days: dates.map((date) => {
      const closed = staffed && date === '2026-10-30';
      return {
        date,
        staffed:
          staffed && !closed && iso(date) <= 5
            ? [{ from: at(date, '09:00'), to: at(date, '18:00') }]
            : [],
        closed,
        exceptionId: closed ? TOWER_CLOSED : null,
        people: people.flatMap((person) => {
          const day = personDay(date, person);
          return day === null ? [] : [day];
        }),
      };
    }),
  });
  return {
    from,
    to,
    operators: [
      { userId: BARSIK, username: 'barsik' },
      { userId: MURKA, username: 'murka' },
      { userId: PUSHOK, username: 'pushok' },
      { userId: RYZHYK, username: 'ryzhyk' },
      { userId: TIHON, username: 'tihon' },
    ],
    locations: [location(TOWER, TOWER_PEOPLE, true), location(ATTIC, ATTIC_PEOPLE, false)],
  };
}

/** The read's answer for one request, from its query. */
export function calendarAnswer(query: URLSearchParams) {
  return { status: 200, body: calendarBody(query.get('from') ?? '', query.get('to') ?? '') };
}
