import { type DaySnapshot, nextVisit } from './day-thread.ts';
import { dayText, dayTitle, endTime, statusText } from './messages.ts';

/** A person as a head message names them; a channel mentions them where it can. */
export interface HeadPerson {
  userId: string | null;
  username: string;
}

/** "When to go": the next visit, or null when none is needed. */
export interface WhenToGo {
  part: 'when_to_go';
  header: string;
  visit: {
    locationId: string;
    /** "Next visit at 14:00", or "Visit now". */
    headline: string;
    /** "Luna, Mittens: clear the plate" and the like. */
    tasks: string[];
    /** Who said they are going. */
    going: HeadPerson | null;
  } | null;
}

/** "Visits today": the day's visit times, earliest first. */
export interface VisitsToday {
  part: 'visits_today';
  header: string;
  times: Array<{ time: string; kind: 'past' | 'next' | 'later' }>;
}

/** "Who will be there": one line a person. */
export interface WhoWillBeThere {
  part: 'who_will_be_there';
  header: string;
  /** The person and what follows their name: their hours and breaks, or that they will not come. */
  people: Array<{ person: HeadPerson; detail: string }>;
}

/** "Farm now": the printers by state, and the ones in trouble by name. */
export interface FarmNowPart {
  part: 'farm_now';
  header: string;
  counts: string;
  trouble: string[];
}

export type HeadPart = WhenToGo | VisitsToday | WhoWillBeThere | FarmNowPart;

/** What a day thread's head message says, before a channel writes it in its own markup. */
export interface DayHead {
  /** The date, written out, such as "Monday, 26 October". */
  title: string;
  /** The parts the group's settings keep, top to bottom. */
  parts: HeadPart[];
}

/** "14:00" in the zone; a time on another day also names the day. */
function timeOf(snapshot: DaySnapshot, at: string): string {
  const midday = `${snapshot.date}T12:00:00Z`;
  return endTime(snapshot.language, snapshot.timeZone, at, midday);
}

/** The local date of an instant in the zone, `YYYY-MM-DD`. */
function dateOf(at: string, zone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: zone, dateStyle: 'short' }).format(
    Date.parse(at),
  );
}

function whenToGo(snapshot: DaySnapshot, now: Date): WhenToGo {
  const texts = dayText(snapshot.language);
  const visit = nextVisit(snapshot);
  if (visit === null) return { part: 'when_to_go', header: texts.whenToGo, visit: null };
  const names = new Map(snapshot.printers.map((printer) => [printer.id, printer.name]));
  const named = (action: (typeof visit.printers)[number]['action']) =>
    visit.printers
      .filter((printer) => printer.action === action)
      .map((printer) => names.get(printer.printerId) ?? '?')
      .join(', ');
  const location = snapshot.several
    ? (snapshot.locations.find((place) => place.id === visit.locationId)?.name ?? '')
    : null;
  const headline =
    Date.parse(visit.at) <= now.getTime()
      ? texts.visitNow(location)
      : texts.nextVisit(timeOf(snapshot, visit.at), location);
  const tasks = [
    ...(named('clear') === '' ? [] : [texts.clear(named('clear'))]),
    ...(named('spool_change') === '' ? [] : [texts.spool(named('spool_change'))]),
    ...(named('look') === '' ? [] : [texts.look(named('look'))]),
  ];
  const way = snapshot.onMyWay.find((one) => one.locationId === visit.locationId);
  return {
    part: 'when_to_go',
    header: texts.whenToGo,
    visit: {
      locationId: visit.locationId,
      headline,
      tasks,
      going: way === undefined ? null : { userId: way.userId, username: way.username },
    },
  };
}

function visitsToday(snapshot: DaySnapshot): VisitsToday {
  const followed = new Set(snapshot.locations.map((location) => location.id));
  const next = nextVisit(snapshot);
  const planned = (snapshot.forecast?.locations ?? [])
    .filter((location) => followed.has(location.locationId))
    .flatMap((location) => location.visits)
    .filter((visit) => visit.printers.length > 0)
    .map((visit) => visit.at)
    .filter((at) => dateOf(at, snapshot.timeZone) === snapshot.date || at === next?.at);
  const times = new Map<string, { at: number; kind: 'past' | 'next' | 'later' }>();
  for (const at of snapshot.past) {
    times.set(timeOf(snapshot, at), { at: Date.parse(at), kind: 'past' });
  }
  for (const at of planned) {
    const kind = at === next?.at ? 'next' : 'later';
    times.set(timeOf(snapshot, at), { at: Date.parse(at), kind });
  }
  return {
    part: 'visits_today',
    header: dayText(snapshot.language).visitsToday,
    times: [...times]
      .sort(([, a], [, b]) => a.at - b.at)
      .map(([time, { kind }]) => ({ time, kind })),
  };
}

function whoWillBeThere(snapshot: DaySnapshot): WhoWillBeThere {
  const texts = dayText(snapshot.language);
  const people = snapshot.people ?? [];
  const coming = people
    .filter((person) => person.stretches.length > 0)
    .sort(
      (a, b) => Date.parse(a.stretches[0]?.from ?? '') - Date.parse(b.stretches[0]?.from ?? ''),
    );
  const away = people
    .filter((person) => person.stretches.length === 0 && person.away)
    .sort((a, b) => a.username.localeCompare(b.username));
  const span = (stretch: { from: string; to: string }) =>
    texts.span(timeOf(snapshot, stretch.from), timeOf(snapshot, stretch.to));
  const personOf = (person: { userId: string; username: string }) => ({
    userId: person.userId,
    username: person.username,
  });
  return {
    part: 'who_will_be_there',
    header: texts.whoWillBeThere,
    people: [
      ...coming.map((person) => {
        const hours = person.stretches.map(span).join(', ');
        const breaks = person.breaks.map((one) =>
          texts.onBreak(timeOf(snapshot, one.from), timeOf(snapshot, one.to)),
        );
        return { person: personOf(person), detail: [hours, ...breaks].join(', ') };
      }),
      ...away.map((person) => ({ person: personOf(person), detail: texts.notComing })),
    ],
  };
}

/**
 * "Farm now": the printers by state, as `/status` counts them, and the ones in trouble by name. A
 * printer out of service is being repaired on purpose, so its error names no problem.
 */
function farmNow(snapshot: DaySnapshot, now: Date): FarmNowPart {
  const followed = new Set(snapshot.locations.map((location) => location.id));
  const printers = snapshot.printers.filter((printer) => followed.has(printer.location.id));
  return {
    part: 'farm_now',
    header: dayText(snapshot.language).farmNow,
    counts: statusText(snapshot.language, snapshot.timeZone, printers, now.toISOString()),
    trouble: printers
      .filter((printer) => printer.state === 'error' && printer.mode !== 'out_of_service')
      .map((printer) => printer.name),
  };
}

/**
 * What the head message of a group's day thread says (Google spec 8.2), from what the farm said at
 * `now`: when to go, today's visits, who will be there and the farm now, top to bottom, leaving out
 * the parts the group's settings turn off. Texts are plain; each channel adds its own markup,
 * mentions and buttons.
 */
export function dayHead(snapshot: DaySnapshot, now: Date): DayHead {
  const parts = {
    when_to_go: () => whenToGo(snapshot, now),
    visits_today: () => visitsToday(snapshot),
    who_will_be_there: () => whoWillBeThere(snapshot),
    farm_now: () => farmNow(snapshot, now),
  } as const;
  const order = ['when_to_go', 'visits_today', 'who_will_be_there', 'farm_now'] as const;
  return {
    title: dayTitle(snapshot.language, snapshot.date),
    parts: order.filter((part) => snapshot.parts.includes(part)).map((part) => parts[part]()),
  };
}
