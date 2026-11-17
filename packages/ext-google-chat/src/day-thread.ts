import {
  type ChannelLink,
  type ChannelRecord,
  type LinkCache,
  type RecordedMessage,
  waitingToStart,
} from '@plastic-barrel/channel-kit';
import { type Clock, localDate, localToInstant } from '@plastic-barrel/core';
import type { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import { EDIT_MASK } from './cards.ts';
import { type ChatApi, ChatApiError } from './chat-api.ts';
import type { CardWidget, ChatMessage } from './chat-types.ts';
import {
  type DayPerson,
  type DayPrinter,
  type DaySnapshot,
  headMessage,
  nextVisit,
  shownTimes,
} from './head.ts';
import { cannotEdit } from './outbox.ts';

type Client = ReturnType<typeof createPlasticBarrelClient>;
type HeadPart = NonNullable<ChannelLink['settings']>['headParts'][number];

export interface DayThreadsOptions {
  client: Client;
  /** The linked chats of Google Chat; the spaces among them with a day thread get one. */
  links: LinkCache;
  chat: Pick<ChatApi, 'create' | 'patch' | 'get'>;
  record?: ChannelRecord;
  clock: Clock;
  /** How often the farm is read again for the head messages, in ms; 30 seconds by default. */
  pollMs?: number;
  /**
   * Widgets to add under a part of the head message of a space, such as presence buttons;
   * `several` says the space follows a farm of several locations as a whole.
   */
  extra?: (space: ChannelLink, several: boolean) => Partial<Record<HeadPart, CardWidget[]>>;
  onError?: (error: unknown) => void;
}

/** The head message of a space on one day. */
interface Head {
  date: string;
  /** Which head of the day it is: the first, or one sent again after the one before was lost. */
  n: number;
  /** What it shows now, so an unchanged head is not edited; null to edit it at the next look. */
  shown: string | null;
  /** When it was last edited, by the clock, in ms. */
  editedAt: number;
  /** The visits of the day that are over, as instants. */
  past: string[];
  /** The visit it showed as next, as an instant. */
  next: string | null;
}

/** The head message's own id: a space knows it by it, so a restart finds it again. */
export function headId(date: string, n = 1): string {
  return `client-pb-day-${date}${n === 1 ? '' : `-${n}`}`;
}

/** The thread of a space's day: every head and reply of the day goes into it. */
export function threadKey(date: string): string {
  return `pb-day-${date}`;
}

/** How many used ids a head skips before it gives up for this look. */
const MAX_RESENDS = 5;

const HEAD_REF = /\/messages\/client-pb-day-(\d{4}-\d{2}-\d{2})(?:-(\d+))?$/;

/** What every space's head message reads from the farm at one look. */
interface FarmNow {
  locations: Array<{ id: string; name: string; timeZone: string | null }>;
  forecast: DaySnapshot['forecast'];
  onMyWay: DaySnapshot['onMyWay'];
  printers: DayPrinter[];
  actors: Map<string, string>;
  /** Who works where on a date, read once a date; null where it could not be read. */
  presence: Map<string, Map<string, DayPerson[]> | null>;
}

/**
 * The day thread of each linked space whose settings keep one (Google spec 8.2, 8.7). Each day, at
 * the opening time in the farm's time zone or once the first person's shift has begun, the bot
 * starts a thread with a head message, its key `pb-day-YYYY-MM-DD`, so every reply of the day lands
 * in it. The head message has its own id, `client-pb-day-YYYY-MM-DD`, and is kept in the record of
 * sent messages: after a restart the same head is edited again, never a second thread opened.
 *
 * The farm is read every `pollMs` and whenever `refresh` is called. A head whose content changed
 * is edited, at most once per the farm's grouping window; edits make no sound. A head that cannot
 * be edited any more (deleted) is sent again into the thread. The visits that are over are the ones
 * the head showed as next and whose time passed; after a restart they are read back from the head.
 * A space with notifications switched off, or whose linker may not see printers, gets no thread.
 */
export class DayThreads {
  readonly #options: DayThreadsOptions;
  readonly #heads = new Map<string, Head>();
  /** Heads found in the record: the newest of each space and date. */
  readonly #recorded = new Map<string, number>();
  readonly #timers = new Map<string, ReturnType<typeof setTimeout>>();
  #poller: ReturnType<typeof setInterval> | null = null;
  #running: Promise<void> | null = null;
  #again = false;
  #stopped = false;

  constructor(options: DayThreadsOptions) {
    this.#options = options;
  }

  /** Remembers the heads sent before a restart, from the record of sent messages. */
  restore(recorded: readonly RecordedMessage[]): void {
    for (const message of recorded) {
      const match = HEAD_REF.exec(message.ref);
      if (match === null || message.removedAt !== null) continue;
      const key = `${message.address}|${match[1]}`;
      const n = Number(match[2] ?? '1');
      if (n > (this.#recorded.get(key) ?? 0)) this.#recorded.set(key, n);
    }
  }

  /** Looks at the farm now, and then every `pollMs`. */
  async start(): Promise<void> {
    await this.refresh();
    this.#poller = setInterval(() => void this.refresh(), this.#options.pollMs ?? 30_000);
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    if (this.#poller !== null) clearInterval(this.#poller);
    this.#poller = null;
    for (const timer of this.#timers.values()) clearTimeout(timer);
    this.#timers.clear();
    await this.#running;
  }

  /**
   * Looks at the farm now, or once more right after the look in progress, and resolves when that
   * is done; errors go to `onError`. Call it when something the head shows may have changed.
   */
  refresh(): Promise<void> {
    if (this.#running !== null) {
      this.#again = true;
      return this.#running;
    }
    this.#running = (async () => {
      do {
        this.#again = false;
        try {
          await this.poll();
        } catch (error) {
          this.#options.onError?.(error);
        }
      } while (this.#again && !this.#stopped);
    })().finally(() => {
      this.#running = null;
    });
    return this.#running;
  }

  /** The key of the space's thread today, or null while it has none open. */
  threadOf(address: string): string | null {
    const head = this.#heads.get(address);
    return head === undefined ? null : threadKey(head.date);
  }

  /** The visit the space's head message shows as next today, as an instant; null without one. */
  nextVisitAt(address: string): string | null {
    return this.#heads.get(address)?.next ?? null;
  }

  /**
   * Who works today at the space's locations, or at `locationId` alone, with their own id in
   * Google Chat where their direct message is linked; null when presence cannot be read.
   */
  async peopleToday(
    space: ChannelLink,
    locationId: string | null = null,
  ): Promise<{ people: DayPerson[]; actors: ReadonlyMap<string, string> } | null> {
    const farm = await this.#farm();
    const date = localDate(this.#options.clock.now(), space.timeZone);
    const snapshot = await this.#snapshot(space, date, farm, []);
    if (snapshot.people === null) return null;
    if (locationId === null) return { people: snapshot.people, actors: farm.actors };
    const byLocation = await this.#people(farm, date, space.timeZone);
    return { people: byLocation?.get(locationId) ?? [], actors: farm.actors };
  }

  /** Opens and brings up to date the head message of every space with a day thread. */
  async poll(): Promise<void> {
    const spaces = (await this.#options.links.all()).filter(keepsDayThread);
    for (const address of this.#heads.keys()) {
      if (!spaces.some((space) => space.address === address)) this.#heads.delete(address);
    }
    if (spaces.length === 0) return;
    const now = this.#options.clock.now();
    const farm = await this.#farm();
    for (const space of spaces) {
      try {
        await this.#space(space, farm, now);
      } catch (error) {
        this.#options.onError?.(error);
      }
    }
  }

  async #farm(): Promise<FarmNow> {
    const { client } = this.#options;
    const [locations, forecast, visit, printers, runs, decisions, links] = await Promise.all([
      client.GET('/api/locations'),
      client.GET('/api/visits/forecast'),
      client.GET('/api/visit'),
      client.GET('/api/printers'),
      client.GET('/api/print-runs', { params: { query: { open: true } } }),
      client.GET('/api/scheduler/decisions'),
      this.#options.links.all(),
    ]);
    if (locations.data === undefined || printers.data === undefined) {
      throw new Error('Could not read the locations and printers for the day threads');
    }
    const starting = waitingToStart(decisions.data, runs.data);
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
      printers: printers.data.map((printer) => ({
        ...printer,
        waitsToStart: starting.has(printer.id),
      })),
      actors: new Map(
        links.flatMap((link) =>
          link.chatKind === 'private' && link.actor !== null ? [[link.userId, link.actor]] : [],
        ),
      ),
      presence: new Map(),
    };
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
    if (data === undefined) return null;
    return new Map(
      data.locations.map((location) => {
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

  async #snapshot(space: ChannelLink, date: string, farm: FarmNow, past: string[]) {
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
    const snapshot: DaySnapshot = {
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
    return snapshot;
  }

  async #space(space: ChannelLink, farm: FarmNow, now: Date): Promise<void> {
    const date = localDate(now, space.timeZone);
    let head = this.#heads.get(space.address);
    if (head?.date !== date) {
      const recorded = this.#recorded.get(`${space.address}|${date}`);
      if (recorded === undefined) {
        const snapshot = await this.#snapshot(space, date, farm, []);
        if (!opens(space, snapshot, now)) {
          this.#heads.delete(space.address);
          return;
        }
      }
      head = await this.#found(space, date, recorded);
      this.#heads.set(space.address, head);
    }
    const snapshot = await this.#snapshot(space, date, farm, head.past);
    const next = nextVisit(snapshot)?.at ?? null;
    if (head.next !== null && head.next !== next && Date.parse(head.next) <= now.getTime()) {
      if (!head.past.includes(head.next)) head.past.push(head.next);
    }
    head.next = next;
    const several = snapshot.several && (space.settings?.locationId ?? null) === null;
    const message = headMessage(snapshot, now, this.#options.extra?.(space, several) ?? {});
    const shown = JSON.stringify(message);
    if (head.n === 0) {
      await this.#send(space, head, message, 1);
      head.shown = shown;
      head.editedAt = now.getTime();
      return;
    }
    if (head.shown === shown) return;
    const waitMs = head.editedAt + space.groupS * 1000 - now.getTime();
    if (waitMs > 0) {
      this.#later(space.address, waitMs);
      return;
    }
    const name = `${space.address}/messages/${headId(date, head.n)}`;
    try {
      await this.#options.chat.patch(name, message, EDIT_MASK);
      this.#options.record?.edited(space.address, name);
    } catch (error) {
      if (!cannotEdit(error)) throw error;
      // Someone deleted it: the thread gets a new one.
      await this.#send(space, head, message, head.n + 1);
    }
    head.shown = shown;
    head.editedAt = now.getTime();
  }

  /**
   * The head of the date as a run before this one left it: number `recorded` from the record, else
   * the first, found by its own id when the record lost it. What it showed is read back. A head
   * not found is to be sent (`n` 0), unless the record knows it: then it was deleted and is sent
   * again at the next edit.
   */
  async #found(space: ChannelLink, date: string, recorded: number | undefined): Promise<Head> {
    this.#recorded.delete(`${space.address}|${date}`);
    const head: Head = {
      date,
      n: recorded ?? 1,
      shown: null,
      editedAt: Number.NEGATIVE_INFINITY,
      past: [],
      next: null,
    };
    const message = await this.#options.chat.get(
      `${space.address}/messages/${headId(date, head.n)}`,
    );
    if (message === null) {
      if (recorded === undefined) head.n = 0;
      return head;
    }
    const times = shownTimes(message);
    const instant = (time: string) => localToInstant(date, time, space.timeZone).toISOString();
    head.past = times.struck.map(instant);
    head.next = times.next === null ? null : instant(times.next);
    return head;
  }

  /**
   * Sends head number `n` of the day into the day's thread, and records it. An id a run before this
   * one used is that run's head, which is edited instead; once that one is gone too, the next
   * number is sent.
   */
  async #send(space: ChannelLink, head: Head, message: ChatMessage, n: number): Promise<void> {
    const body = { ...message, thread: { threadKey: threadKey(head.date) } };
    for (let number = n; ; number++) {
      const id = headId(head.date, number);
      const name = `${space.address}/messages/${id}`;
      try {
        const created = await this.#options.chat.create(space.address, body, { id, reply: true });
        // A run before this one sent this id: Chat answers with that head, as it was.
        if (
          created.text !== message.text ||
          JSON.stringify(created.cardsV2) !== JSON.stringify(message.cardsV2)
        ) {
          await this.#options.chat.patch(name, message, EDIT_MASK);
        }
      } catch (error) {
        if (!(error instanceof ChatApiError && error.status === 409) || number >= n + MAX_RESENDS) {
          throw error;
        }
        try {
          await this.#options.chat.patch(name, message, EDIT_MASK);
        } catch (failure) {
          if (cannotEdit(failure)) continue;
          throw failure;
        }
      }
      head.n = number;
      this.#options.record?.sent(space.address, name, {
        shelf: 'visit',
        state: null,
        locationId: space.settings?.locationId ?? null,
      });
      return;
    }
  }

  /** Looks again in `ms`, once the grouping window since the last edit has passed. */
  #later(address: string, ms: number): void {
    if (this.#timers.has(address) || this.#stopped) return;
    this.#timers.set(
      address,
      setTimeout(() => {
        this.#timers.delete(address);
        void this.refresh();
      }, ms),
    );
  }
}

/** Whether a linked chat is a space that keeps a day thread now. */
export function keepsDayThread(link: ChannelLink): boolean {
  return (
    link.chatKind === 'group' &&
    link.settings?.dayThread === 'on' &&
    link.notify &&
    link.permissions.includes('printers.view')
  );
}

/**
 * Whether the day's thread opens now: at the opening time in the farm's zone, or once the shift
 * of the first person there has begun. Without presence it opens at 07:00.
 */
function opens(space: ChannelLink, snapshot: DaySnapshot, now: Date): boolean {
  const openAt = space.settings?.openAt ?? '07:00';
  if (openAt === 'first_on_shift' && snapshot.people !== null) {
    return snapshot.people.some((person) =>
      person.stretches.some((stretch) => Date.parse(stretch.from) <= now.getTime()),
    );
  }
  const at = openAt === 'first_on_shift' ? '07:00' : openAt;
  return now.getTime() >= localToInstant(snapshot.date, at, space.timeZone).getTime();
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
