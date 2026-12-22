import { type Clock, localDate, localToInstant, ringsInQuiet } from '@plastic-barrel/core';
import {
  type createPlasticBarrelClient,
  type paths,
  type ReadAnswer,
  readMany,
} from '@plastic-barrel/sdk';
import type { FarmEvent, VisitForecast } from './events-client.ts';
import type { ChannelLink, GroupSettings, LinkCache } from './links.ts';
import type { Language, PrinterStatus } from './messages.ts';
import { printerStatuses } from './status.ts';

type Client = ReturnType<typeof createPlasticBarrelClient>;
type Reply = GroupSettings['replies'][number];
type PresenceCalendar =
  paths['/api/presence/calendar']['get']['responses'][200]['content']['application/json'];

/** A printer as the head message reads it from `GET /api/printers`. */
export interface DayPrinter extends PrinterStatus {
  id: string;
  name: string;
  location: { id: string };
}

/** A person who works at one of the group's locations, on the day of the thread. */
export interface DayPerson {
  userId: string;
  username: string;
  /** When they are there that day, earliest first. */
  stretches: Array<{ from: string; to: string }>;
  /** The breaks that cut those stretches. */
  breaks: Array<{ from: string; to: string }>;
  /** Their week has hours that day, but they said they will not come, or have the day off. */
  away: boolean;
}

/** Everything the head message of a day thread is made from, read at one moment. */
export interface DaySnapshot {
  language: Language;
  /** The zone the group writes times in: the farm's. */
  timeZone: string;
  /** The local date of the thread, `YYYY-MM-DD`. */
  date: string;
  parts: GroupSettings['headParts'];
  /** Whether the farm has several locations, so a visit names its own. */
  several: boolean;
  /** The locations the group follows: one, or every location of the farm. */
  locations: Array<{ id: string; name: string }>;
  forecast: VisitForecast | null;
  /** Who said they are on their way, by location. */
  onMyWay: Array<{ locationId: string; userId: string | null; username: string }>;
  /** Visits of the day that are over, as instants. */
  past: string[];
  /** Who works there that day; null when it could not be read. */
  people: DayPerson[] | null;
  printers: DayPrinter[];
  /** Each person's own id in the channel, by user id, for a mention. */
  actors: ReadonlyMap<string, string>;
}

type Visit = VisitForecast['locations'][number]['visits'][number];

/** The next visit at the group's locations, by the forecast: the soonest one with printers. */
export function nextVisit(snapshot: DaySnapshot): Visit | null {
  const followed = new Set(snapshot.locations.map((location) => location.id));
  const visits = (snapshot.forecast?.locations ?? [])
    .filter((location) => followed.has(location.locationId))
    .flatMap((location) => location.visits)
    .filter((visit) => visit.printers.length > 0)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return visits[0] ?? null;
}

/** Whether a linked chat is a group that keeps a day thread now. */
export function keepsDayThread(link: ChannelLink): boolean {
  return (
    link.chatKind === 'group' &&
    link.settings?.dayThread === 'on' &&
    link.notify &&
    link.permissions.includes('printers.view')
  );
}

/** Whether the group keeps a day thread and its settings ask for this kind of reply. */
export function wantsReply(link: ChannelLink, reply: Reply): boolean {
  return keepsDayThread(link) && (link.settings?.replies ?? []).includes(reply);
}

/** Whether a notification warns of danger to the hardware, which rings even in quiet hours. */
export function isDanger(event: FarmEvent): boolean {
  return ringsInQuiet(event.kind, event.reason ?? null);
}

/**
 * Whether the day's thread opens now: at the opening time in the farm's zone, or once the shift
 * of the first person there has begun. Without presence it opens at 07:00.
 */
export function dayThreadOpens(space: ChannelLink, snapshot: DaySnapshot, now: Date): boolean {
  const openAt = space.settings?.openAt ?? '07:00';
  if (openAt === 'first_on_shift' && snapshot.people !== null) {
    return snapshot.people.some((person) =>
      person.stretches.some((stretch) => Date.parse(stretch.from) <= now.getTime()),
    );
  }
  const at = openAt === 'first_on_shift' ? '07:00' : openAt;
  return now.getTime() >= localToInstant(snapshot.date, at, space.timeZone).getTime();
}

/** What every group's head message reads from the farm at one look. */
export interface FarmNow {
  locations: Array<{ id: string; name: string; timeZone: string | null }>;
  forecast: DaySnapshot['forecast'];
  onMyWay: DaySnapshot['onMyWay'];
  printers: DayPrinter[];
  actors: Map<string, string>;
  /** Who works where on a date, read once a date; null where it could not be read. */
  presence: Map<string, Map<string, DayPerson[]> | null>;
}

/** People to mention in a group: their own id in the channel and their name. */
export interface Mention {
  actor: string;
  username: string;
}

export interface DayFarmOptions {
  client: Client;
  /** The linked chats of the channel; a private chat with an actor makes its person mentionable. */
  links: Pick<LinkCache, 'all'>;
  clock: Clock;
}

/**
 * What a day thread reads from the farm (Google spec 8.2), in any channel: the locations, the
 * visit forecast, who is on their way, the printers, who works where on a date and each person's
 * own id in the channel. A channel keeps its head messages and replies; this says what they show.
 */
export class DayFarm {
  readonly #options: DayFarmOptions;

  constructor(options: DayFarmOptions) {
    this.#options = options;
  }

  /**
   * The farm now, for one look at every group, in one request: the presence calendar of the day
   * of each time zone the linked chats live in comes with it (load test of 30.11, finding 3).
   */
  async read(): Promise<FarmNow> {
    const { client } = this.#options;
    const links = await this.#options.links.all();
    const now = this.#options.clock.now();
    const dates = [...new Set(links.map((link) => localDate(now, link.timeZone)))];
    const calendars = Object.fromEntries(
      dates.map((date) => [
        `calendar ${date}`,
        { path: '/api/presence/calendar', query: { from: date, to: date } } as const,
      ]),
    );
    const read = await readMany(client, {
      locations: { path: '/api/locations' },
      forecast: { path: '/api/visits/forecast' },
      visit: { path: '/api/visit' },
      printers: { path: '/api/printers' },
      runs: { path: '/api/print-runs', query: { open: true } },
      ...calendars,
    });
    const { locations, forecast, visit, printers, runs } = read;
    if (locations.data === undefined || printers.data === undefined) {
      throw new Error('Could not read the locations and printers for the day threads');
    }
    const answers: Record<string, ReadAnswer<unknown>> = read;
    const presence: FarmNow['presence'] = new Map();
    for (const date of dates) {
      const calendar = answers[`calendar ${date}`]?.data as PresenceCalendar | undefined;
      if (calendar !== undefined) presence.set(date, calendarPeople(calendar, date));
    }
    return {
      locations: locations.data,
      forecast: forecast.data ?? null,
      onMyWay: (visit.data?.locations ?? []).flatMap(({ location, plan }) =>
        plan.onMyWay === null
          ? []
          : [
              {
                locationId: location.id,
                userId: plan.onMyWay.userId,
                username: plan.onMyWay.username,
              },
            ],
      ),
      printers: printerStatuses(printers.data, runs.data, this.#options.clock.now()),
      actors: new Map(
        links.flatMap((link) =>
          link.chatKind === 'private' && link.actor !== null ? [[link.userId, link.actor]] : [],
        ),
      ),
      presence,
    };
  }

  /** The snapshot a group's head message is made from on `date`, with the visits that are over. */
  async snapshot(
    space: ChannelLink,
    date: string,
    farm: FarmNow,
    past: string[],
  ): Promise<DaySnapshot> {
    const settings = space.settings;
    const followed =
      settings?.locationId === null || settings?.locationId === undefined
        ? farm.locations
        : farm.locations.filter((location) => location.id === settings.locationId);
    const byLocation = await this.#people(farm, date, space.timeZone);
    const people =
      byLocation === null
        ? null
        : mergePeople(followed.flatMap((location) => byLocation.get(location.id) ?? []));
    return {
      language: space.language,
      timeZone: space.timeZone,
      date,
      parts: settings?.headParts ?? [],
      several: farm.locations.length > 1,
      locations: followed.map(({ id, name }) => ({ id, name })),
      forecast: farm.forecast,
      onMyWay: farm.onMyWay,
      past,
      people,
      printers: farm.printers,
      actors: farm.actors,
    };
  }

  /**
   * Who works today at the group's locations, or at `locationId` alone, with their own id in the
   * channel where their private chat is linked; null when presence cannot be read.
   */
  async peopleToday(
    space: ChannelLink,
    locationId: string | null = null,
  ): Promise<{ people: DayPerson[]; actors: ReadonlyMap<string, string> } | null> {
    const farm = await this.read();
    const date = localDate(this.#options.clock.now(), space.timeZone);
    const snapshot = await this.snapshot(space, date, farm, []);
    if (snapshot.people === null) return null;
    if (locationId === null) return { people: snapshot.people, actors: farm.actors };
    const byLocation = await this.#people(farm, date, space.timeZone);
    return { people: byLocation?.get(locationId) ?? [], actors: farm.actors };
  }

  /** Who works at each location on `date`, by location id; null when it cannot be read. */
  async #people(
    farm: FarmNow,
    date: string,
    zone: string,
  ): Promise<Map<string, DayPerson[]> | null> {
    if (farm.presence.has(date)) return farm.presence.get(date) ?? null;
    const people = await this.#calendar(date).then(
      (found) => found ?? this.#presence(farm, date, zone),
    );
    farm.presence.set(date, people);
    return people;
  }

  /** The presence calendar of the date, which also says who will not come; null without it. */
  async #calendar(date: string): Promise<Map<string, DayPerson[]> | null> {
    const { data } = await this.#options.client.GET('/api/presence/calendar', {
      params: { query: { from: date, to: date } },
    });
    return data === undefined ? null : calendarPeople(data, date);
  }

  /**
   * Who will be at each location on the date from the stretches and breaks of presence, for a
   * token that may not read the calendar: it cannot tell who will not come.
   */
  async #presence(
    farm: FarmNow,
    date: string,
    zone: string,
  ): Promise<Map<string, DayPerson[]> | null> {
    const from = localToInstant(date, '00:00', zone).toISOString();
    const to = new Date(Date.parse(from) + 24 * 3_600_000).toISOString();
    const result = new Map<string, DayPerson[]>();
    for (const location of farm.locations) {
      const query = { locationId: location.id, from, to };
      const [stretches, breaks] = await Promise.all([
        this.#options.client.GET('/api/presence', { params: { query } }),
        this.#options.client.GET('/api/presence/breaks', { params: { query } }),
      ]);
      if (stretches.data === undefined) return null;
      const people = new Map<string, DayPerson>();
      for (const stretch of stretches.data) {
        if (stretch.userId === null) continue;
        const person = people.get(stretch.userId) ?? {
          userId: stretch.userId,
          username: stretch.username ?? '?',
          stretches: [],
          breaks: [],
          away: false,
        };
        person.stretches.push({ from: stretch.from, to: stretch.to });
        people.set(stretch.userId, person);
      }
      for (const one of breaks.data ?? []) {
        if (one.userId !== null)
          people.get(one.userId)?.breaks.push({ from: one.from, to: one.to });
      }
      result.set(location.id, [...people.values()]);
    }
    return result;
  }
}

/**
 * The linked people among `found` on shift at `now`, or everyone who comes that day; one mention
 * a person. People without a linked private chat have no actor and cannot be mentioned.
 */
export function pickMentions(
  found: { people: DayPerson[]; actors: ReadonlyMap<string, string> },
  who: 'on_shift' | 'coming_today',
  now: Date,
): Mention[] {
  const at = now.getTime();
  const there = found.people.filter((person) =>
    who === 'coming_today'
      ? person.stretches.length > 0
      : person.stretches.some(
          (stretch) => Date.parse(stretch.from) <= at && at < Date.parse(stretch.to),
        ),
  );
  const mentions = new Map<string, Mention>();
  for (const person of there) {
    const actor = found.actors.get(person.userId);
    if (actor !== undefined) mentions.set(actor, { actor, username: person.username });
  }
  return [...mentions.values()];
}

/** One entry a person over several locations. */
function mergePeople(people: DayPerson[]): DayPerson[] {
  const merged = new Map<string, DayPerson>();
  for (const person of people) {
    const known = merged.get(person.userId);
    if (known === undefined) {
      merged.set(person.userId, {
        ...person,
        stretches: [...person.stretches],
        breaks: [...person.breaks],
      });
      continue;
    }
    known.stretches.push(...person.stretches);
    known.breaks.push(...person.breaks);
    known.away = known.away && person.away;
  }
  for (const person of merged.values()) {
    person.stretches.sort((a, b) => Date.parse(a.from) - Date.parse(b.from));
    if (person.stretches.length > 0) person.away = false;
  }
  return [...merged.values()];
}

/** Who works at each location on `date`, by location id, from the presence calendar of that day. */
function calendarPeople(calendar: PresenceCalendar, date: string): Map<string, DayPerson[]> {
  return new Map(
    calendar.locations.map((location) => {
      const names = new Map(location.people.map((person) => [person.userId, person.username]));
      const day = location.days.find((one) => one.date === date);
      const people = (day?.people ?? []).map((person) => ({
        userId: person.userId,
        username: names.get(person.userId) ?? '?',
        stretches: person.stretches.map(({ from, to }) => ({ from, to })),
        breaks: person.breaks,
        away: person.away !== null,
      }));
      return [location.locationId, people];
    }),
  );
}
