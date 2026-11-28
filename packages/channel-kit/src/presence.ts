import {
  addDays,
  type Clock,
  localDate,
  localToInstant,
  readClockTime,
} from '@plastic-barrel/core';
import type { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import type { ButtonRow } from './controls.ts';
import type { ChannelLink } from './links.ts';
import { dayText, endTime, type Language, type PresenceCommand, text } from './messages.ts';
import type { MessageRef } from './record.ts';

type Client = ReturnType<typeof createPlasticBarrelClient>;

/** The presence commands, as a chat reads them. */
export const PRESENCE_COMMANDS: readonly PresenceCommand[] = [
  'leaving',
  'break',
  'staying',
  'skip',
  'coming',
  'dropby',
];

export function isPresenceCommand(name: string): name is PresenceCommand {
  return (PRESENCE_COMMANDS as readonly string[]).includes(name);
}

type Day = 'today' | 'tomorrow';

/** A command as typed, before it is placed in a location's time zone. */
export type ParsedPresence =
  | { kind: 'leaving'; time: string | null }
  | { kind: 'staying' | 'break'; time: string }
  | { kind: 'skip'; day: Day; part: 'all' | 'morning' | 'afternoon' }
  | { kind: 'coming' | 'dropby'; day: Day; from: string; to: string };

/**
 * One time of day in one or two words, as the web app reads it: "18", "18:30", "18.30", "18 30"
 * (see `readClockTime`). Null for anything else.
 */
function timeOf(words: string[]): string | null {
  return words.length === 0 || words.length > 2 ? null : readClockTime(words.join(' '));
}

/**
 * Two times of day, such as "10:00-20:00", "10-20", "10:00 20:00" or "10 30 20 00": the words are
 * split at the one place that leaves a time on each side. Null when no place or more than one does,
 * as with "10 20 21", which reads as 10:00-20:21 and as 10:20-21:00.
 */
function rangeOf(words: string[]): { from: string; to: string } | null {
  const pieces = words.flatMap((word) => word.split('-')).filter(Boolean);
  const ranges = pieces.slice(1).flatMap((_, index) => {
    const from = timeOf(pieces.slice(0, index + 1));
    const to = timeOf(pieces.slice(index + 1));
    return from === null || to === null ? [] : [{ from, to }];
  });
  return ranges.length === 1 ? (ranges[0] ?? null) : null;
}

/**
 * The words after the command, in a fixed grammar: `/leaving [time]`, `/staying time`, `/break time`,
 * `/skip today|tomorrow [morning|afternoon]`, `/coming [today|tomorrow] from-to` and the same for
 * `/dropby`, which also takes one time: a drop-in whose `to` equals its `from`, as long as the farm's
 * `dropInMin`. Null when they do not fit.
 */
export function parsePresence(command: PresenceCommand, words: string[]): ParsedPresence | null {
  const rest = [...words];
  const day = (): Day | null => {
    const word = rest[0];
    if (word !== 'today' && word !== 'tomorrow') return null;
    rest.shift();
    return word;
  };
  switch (command) {
    case 'leaving': {
      if (rest.length === 0 || (rest.length === 1 && rest[0] === 'now'))
        return { kind: 'leaving', time: null };
      const time = timeOf(rest);
      return time === null ? null : { kind: 'leaving', time };
    }
    case 'staying':
    case 'break': {
      const time = timeOf(rest);
      return time === null ? null : { kind: command, time };
    }
    case 'skip': {
      const skipped = day();
      if (skipped === null) return null;
      if (rest.length === 0) return { kind: 'skip', day: skipped, part: 'all' };
      const part = rest[0];
      return rest.length === 1 && (part === 'morning' || part === 'afternoon')
        ? { kind: 'skip', day: skipped, part }
        : null;
    }
    case 'coming':
    case 'dropby': {
      const when = day() ?? 'today';
      const range = rangeOf(rest);
      if (range !== null) return { kind: command, day: when, ...range };
      const time = command === 'dropby' ? timeOf(rest) : null;
      return time === null ? null : { kind: command, day: when, from: time, to: time };
    }
  }
}

/** The change as `POST /api/channel-links/{channel}/{address}/presence` takes it. */
export interface PresenceChange {
  kind: 'stay_until' | 'leave_at' | 'not_coming' | 'coming';
  until?: string;
  at?: string;
  from?: string;
  to?: string;
}

/** The change of a parsed command: wall times read in `zone` on the day `now` falls in there. */
export function presenceChange(parsed: ParsedPresence, zone: string, now: Date): PresenceChange {
  const today = localDate(now, zone);
  const at = (date: string, time: string) => localToInstant(date, time, zone).toISOString();
  // A time that has passed today means the next time it is that time.
  const next = (time: string) => {
    const instant = localToInstant(today, time, zone);
    return (instant < now ? localToInstant(addDays(today, 1), time, zone) : instant).toISOString();
  };
  switch (parsed.kind) {
    case 'leaving':
      return { kind: 'leave_at', at: parsed.time === null ? now.toISOString() : next(parsed.time) };
    case 'staying':
      return { kind: 'stay_until', until: next(parsed.time) };
    // A break is away from now until its end (scheduler spec 4.2).
    case 'break':
      return { kind: 'not_coming', from: now.toISOString(), to: next(parsed.time) };
    case 'skip': {
      const date = parsed.day === 'today' ? today : addDays(today, 1);
      const parts = {
        all: ['00:00', '24:00'],
        morning: ['00:00', '12:00'],
        afternoon: ['12:00', '24:00'],
      } as const;
      const [from, to] = parts[parsed.part];
      return {
        kind: 'not_coming',
        from: at(date, from),
        to: to === '24:00' ? at(addDays(date, 1), '00:00') : at(date, to),
      };
    }
    case 'coming':
    case 'dropby': {
      const date = parsed.day === 'today' ? today : addDays(today, 1);
      // 22:00-02:00 ends the next morning.
      const end = parsed.to < parsed.from ? addDays(date, 1) : date;
      return { kind: 'coming', from: at(date, parsed.from), to: at(end, parsed.to) };
    }
  }
}

/** Ukrainian words a person may type for the words of the grammar. */
const UK_WORDS: Record<string, string> = {
  сьогодні: 'today',
  завтра: 'tomorrow',
  зранку: 'morning',
  вранці: 'morning',
  вдень: 'afternoon',
  зараз: 'now',
};

/** The words after a command, in lower case, with Ukrainian words of the grammar in English. */
export function presenceWords(typed: string): string[] {
  const phrase = typed
    .trim()
    .toLowerCase()
    .replaceAll('після обіду', 'afternoon')
    .replaceAll('по обіді', 'afternoon');
  return phrase
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => UK_WORDS[word] ?? word);
}

/** How long a question waits for its answer. */
const QUESTION_MS = 10 * 60_000;

/** The buttons of a question carry the index of their option. */
export const PRESENCE_OPTION_DATA = /^pp:(\d+)$/;

/** What a button of a question does: answers it, picks a location or a day, or asks to type. */
interface Option {
  label: string;
  words?: string[];
  locationId?: string;
  day?: Day;
  /** Ask the person to type the rest; the words already chosen come first. */
  typed?: string[];
}

/** A question waiting in a chat: one per chat, the newest wins. */
interface Question {
  command: PresenceCommand;
  locationId: string | null;
  messageId: MessageRef;
  options: Option[];
  /** Set once the person was asked to type: the words chosen so far. */
  typed: string[] | null;
  /** The group chat whose button asked it, or null for a command in the private chat. */
  origin: string | null;
  expiresAt: number;
}

type Location = { id: string; name: string; timeZone: string | null };
type Texts = ReturnType<typeof text>;

/** "18:05": the local time in the zone, rounded up to five minutes. */
function clockTime(at: Date, zone: string): string {
  const rounded = new Date(Math.ceil(at.getTime() / 300_000) * 300_000);
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(rounded);
}

/** The buttons of a question, one option a row, each carrying its index. */
function optionRows(options: Option[]): ButtonRow[] {
  return options.map((option, index) => [{ text: option.label, data: `pp:${index}` }]);
}

/** A change of presence the flow wrote for the person of a private chat. */
export interface PresenceNoted {
  /** The private chat of the person who said it. */
  chat: ChannelLink;
  parsed: ParsedPresence;
  change: PresenceChange;
  /** The zone of the location, which the change's times are written in. */
  zone: string;
  /** The group chat whose button started it, or null for a command in the private chat. */
  origin: string | null;
}

export interface PresenceFlowDeps {
  client: Client;
  /** The channel whose chats these are, such as `telegram`. */
  channel: string;
  clock: Clock;
  /** Called once a change was written, so a day thread can follow it. */
  onNoted?: (noted: PresenceNoted) => Promise<void> | void;
}

/** What the bot answers to a presence command: a text and the buttons under it. */
export interface PresenceAnswer {
  text: string;
  rows: ButtonRow[];
  /**
   * Set when the answer asks a question: the channel calls it with the message the answer went out
   * in, so a press of one of its buttons is matched to it.
   */
  asked?: (messageId: MessageRef) => void;
  /** Set when the answer says a change was written. */
  noted?: true;
}

/** What a press of a question's button does. */
export type PresenceOptionResult =
  /** The press is refused, or its question has expired: a notice, and the message stays. */
  | { notice: string }
  /** The question's message now says this, with these buttons. */
  | { edit: string; rows: ButtonRow[] };

/**
 * Presence commands of a private chat (scheduler spec 4.2), in any channel: the chat's user says
 * when they leave, take a break, stay, skip a day or come, at a location. Times are read in the
 * location's time zone and echoed in the person's too when it writes them differently. With several
 * locations the location name is the last word; with one it is implied.
 *
 * A command without its time asks for it: buttons for the usual answers (now, in an hour, today,
 * the person's hours from their schedule) and "Other time…", after which the next message in the
 * chat is the answer. A question lasts ten minutes and lives in memory only. The channel sends and
 * edits the messages; this decides what they say.
 */
export class PresenceFlow {
  readonly #deps: PresenceFlowDeps;
  readonly #questions = new Map<string, Question>();

  constructor(deps: PresenceFlowDeps) {
    this.#deps = deps;
  }

  /** The chat when it may announce presence, or the answer that says why not. */
  #allowed(
    chat: ChannelLink | null,
    fallback: Language,
  ): { chat: ChannelLink; texts: Texts } | { refusal: string; texts: Texts } {
    if (chat === null) return { refusal: text(fallback).help, texts: text(fallback) };
    const texts = text(chat.language);
    if (chat.chatKind !== 'private') return { refusal: texts.presenceGroup, texts: text(fallback) };
    if (!chat.permissions.includes('printers.operate')) {
      return { refusal: texts.cannotOperate, texts: text(fallback) };
    }
    return { chat, texts };
  }

  async #places() {
    const [locations, settings] = await Promise.all([
      this.#deps.client.GET('/api/locations'),
      this.#deps.client.GET('/api/settings'),
    ]);
    if (locations.data === undefined || settings.data === undefined) return null;
    const farmZone = settings.data.farm.timeZone;
    return {
      locations: locations.data as Location[],
      zoneOf: (location: Location) => location.timeZone ?? farmZone,
    };
  }

  /** Writes the change and answers what was noted, or why it was not. */
  async #record(
    chat: ChannelLink,
    texts: Texts,
    location: Location,
    zone: string,
    several: boolean,
    parsed: ParsedPresence,
    origin: string | null,
  ): Promise<{ text: string; noted: boolean }> {
    const now = this.#deps.clock.now();
    const body = presenceChange(parsed, zone, now);
    const { response, error } = await this.#deps.client.POST(
      '/api/channel-links/{channel}/{address}/presence',
      {
        params: { path: { channel: this.#deps.channel, address: chat.address } },
        body: { ...body, locationId: location.id },
      },
    );
    if (!response.ok) {
      const refusal =
        response.status === 403
          ? texts.cannotOperate
          : error?.code === 'link_not_found'
            ? texts.notLinked
            : error?.code === 'location_not_found'
              ? texts.locationGone
              : texts.apiDown;
      return { text: refusal, noted: false };
    }
    await this.#deps.onNoted?.({ chat, parsed, change: body, zone, origin });
    const said = notedText(
      chat.language,
      parsed,
      body,
      zone,
      chat.timeZone,
      several ? location.name : null,
      now,
    );
    return { text: said, noted: true };
  }

  /** The question for a command at a location, with its buttons. */
  #questionFor(
    texts: Texts,
    command: PresenceCommand,
    zone: string,
  ): { text: string; options: Option[] } {
    const now = this.#deps.clock.now();
    const later = (minutes: number) => clockTime(new Date(now.getTime() + minutes * 60_000), zone);
    switch (command) {
      case 'leaving':
        return {
          text: texts.askLeaving,
          options: [
            { label: texts.optionNow, words: ['now'] },
            { label: texts.optionIn30, words: [later(30)] },
            { label: texts.optionIn60, words: [later(60)] },
            { label: texts.optionOther, typed: [] },
          ],
        };
      case 'break':
        return {
          text: texts.askBreak,
          options: [
            { label: texts.optionFor30, words: [later(30)] },
            { label: texts.optionFor60, words: [later(60)] },
            { label: texts.optionOther, typed: [] },
          ],
        };
      case 'staying': {
        // "Until 23:00" only while that is later than two more hours, the same night.
        const lateEnough = later(120) > later(0) && later(120) < '23:00';
        return {
          text: texts.askStaying,
          options: [
            { label: texts.optionMore60, words: [later(60)] },
            { label: texts.optionMore120, words: [later(120)] },
            ...(lateEnough ? [{ label: texts.optionUntil('23:00'), words: ['23:00'] }] : []),
            { label: texts.optionOther, typed: [] },
          ],
        };
      }
      case 'skip':
        return {
          text: texts.askSkip,
          options: [
            { label: texts.optionToday, words: ['today'] },
            { label: texts.optionTodayAfternoon, words: ['today', 'afternoon'] },
            { label: texts.optionTomorrow, words: ['tomorrow'] },
            { label: texts.optionTomorrowMorning, words: ['tomorrow', 'morning'] },
            { label: texts.optionTomorrowAfternoon, words: ['tomorrow', 'afternoon'] },
          ],
        };
      case 'coming':
      case 'dropby':
        return {
          text: command === 'coming' ? texts.askComingDay : texts.askDropbyDay,
          options: [
            { label: texts.optionToday, day: 'today' },
            { label: texts.optionTomorrow, day: 'tomorrow' },
          ],
        };
    }
    return { text: '', options: [] };
  }

  /**
   * The hours to offer for a day: the person's own at the location from their schedule, else the
   * location's staffed hours, then "Other time…".
   */
  async #hoursFor(
    chat: ChannelLink,
    texts: Texts,
    location: Location,
    zone: string,
    day: Day,
  ): Promise<Option[]> {
    const today = localDate(this.#deps.clock.now(), zone);
    const date = day === 'today' ? today : addDays(today, 1);
    const start = localToInstant(date, '00:00', zone);
    const end = localToInstant(addDays(date, 1), '00:00', zone);
    const { data } = await this.#deps.client.GET('/api/presence', {
      params: {
        query: { locationId: location.id, from: start.toISOString(), to: end.toISOString() },
      },
    });
    const range = (stretch: { from: string; to: string }) => {
      const from = clockTime(new Date(Math.max(Date.parse(stretch.from), start.getTime())), zone);
      const to = clockTime(new Date(Math.min(Date.parse(stretch.to), end.getTime())), zone);
      return { from, to: to === '00:00' ? '23:59' : to };
    };
    const own = (data ?? []).filter((stretch) => stretch.userId === chat.userId);
    const staffed = (data ?? []).filter((stretch) => stretch.userId === null);
    const offered = (own.length > 0 ? own : staffed).slice(0, 3).map((stretch) => {
      const { from, to } = range(stretch);
      return {
        label: own.length > 0 ? texts.optionUsual(from, to) : texts.optionStaffed(from, to),
        words: [day, `${from}-${to}`],
      };
    });
    return [...offered, { label: texts.optionOther, typed: [day] }];
  }

  #remember(address: string, question: Omit<Question, 'expiresAt'>): void {
    this.#questions.set(address, {
      ...question,
      expiresAt: this.#deps.clock.now().getTime() + QUESTION_MS,
    });
  }

  /** A question that asks for `options`, remembered once the channel says which message it is. */
  #asking(
    address: string,
    question: Omit<Question, 'expiresAt' | 'messageId'>,
    text: string,
  ): PresenceAnswer {
    return {
      text,
      rows: optionRows(question.options),
      asked: (messageId) => this.#remember(address, { ...question, messageId }),
    };
  }

  /**
   * The answer to `/<command> <typed>` in the chat linked as `chat` (null when it is not linked);
   * `fallback` is the language of the person's app. `origin` is the group chat whose button asked
   * for it on the person's behalf, which `onNoted` hears of.
   */
  async command(
    chat: ChannelLink | null,
    fallback: Language,
    command: PresenceCommand,
    typed: string,
    origin: string | null = null,
  ): Promise<PresenceAnswer> {
    const access = this.#allowed(chat, fallback);
    if ('refusal' in access) return { text: access.refusal, rows: [] };
    const { texts } = access;
    const linked = access.chat;
    const found = await this.#places();
    if (found === null) return { text: texts.apiDown, rows: [] };
    const { locations } = found;
    const several = locations.length > 1;
    const names = locations.map((location) => location.name);
    const usage = { text: texts.presenceUsage(command, several), rows: [] };

    const words = presenceWords(typed);
    const isNamed = (ending: string[]) =>
      locations.find(
        (candidate) => candidate.name.toLowerCase().split(/\s+/).join(' ') === ending.join(' '),
      );
    let location = several ? undefined : locations[0];
    let rest = words;
    if (several && words.length > 0) {
      // The longest ending that is a location's name; names may have spaces.
      let start = 0;
      while (start < words.length && !isNamed(words.slice(start))) start++;
      const named = start < words.length ? isNamed(words.slice(start)) : undefined;
      if (named === undefined) {
        if (parsePresence(command, words) !== null) {
          return { text: texts.locationNeeded(names), rows: [] };
        }
        const unnamed = words.slice(0, -1);
        if (parsePresence(command, unnamed) !== null && unnamed.length > 0) {
          const last = typed.trim().split(/\s+/).at(-1) ?? '';
          return { text: texts.unknownLocation(last, names), rows: [] };
        }
        return usage;
      }
      location = named;
      rest = words.slice(0, start);
    }

    // Nothing but the command, and maybe the location: ask.
    if (rest.length === 0) {
      if (location === undefined) {
        const options = locations.map((place) => ({ label: place.name, locationId: place.id }));
        return this.#asking(
          linked.address,
          { command, locationId: null, options, typed: null, origin },
          texts.askLocation,
        );
      }
      const question = this.#questionFor(texts, command, found.zoneOf(location));
      return this.#asking(
        linked.address,
        { command, locationId: location.id, options: question.options, typed: null, origin },
        question.text,
      );
    }

    const parsed = parsePresence(command, rest);
    if (location === undefined || parsed === null) return usage;
    this.#questions.delete(linked.address);
    const written = await this.#record(
      linked,
      texts,
      location,
      found.zoneOf(location),
      several,
      parsed,
      origin,
    );
    return { text: written.text, rows: [], ...(written.noted ? { noted: true as const } : {}) };
  }

  /**
   * A press of option `index` under the message `messageId` in the chat at `address`, linked as
   * `chat`.
   */
  async option(
    chat: ChannelLink | null,
    fallback: Language,
    address: string,
    messageId: MessageRef | null,
    index: number,
  ): Promise<PresenceOptionResult> {
    const question = this.#questions.get(address);
    const access = this.#allowed(chat, fallback);
    const { texts } = access;
    const option = question?.options[index];
    if (
      question === undefined ||
      option === undefined ||
      String(question.messageId) !== String(messageId) ||
      question.expiresAt < this.#deps.clock.now().getTime()
    ) {
      return { notice: texts.questionExpired };
    }
    if ('refusal' in access) return { edit: access.refusal, rows: [] };
    const linked = access.chat;
    const found = await this.#places();
    if (found === null) return { edit: texts.apiDown, rows: [] };
    const locationId = option.locationId ?? question.locationId;
    const location = found.locations.find((place) => place.id === locationId);
    if (location === undefined) {
      this.#questions.delete(address);
      return { edit: texts.locationGone, rows: [] };
    }
    const zone = found.zoneOf(location);
    const several = found.locations.length > 1;

    if (option.locationId !== undefined) {
      const next = this.#questionFor(texts, question.command, zone);
      this.#remember(address, { ...question, locationId: location.id, options: next.options });
      return { edit: next.text, rows: optionRows(next.options) };
    }
    if (option.day !== undefined) {
      const options = await this.#hoursFor(linked, texts, location, zone, option.day);
      this.#remember(address, { ...question, locationId: location.id, options });
      return { edit: texts.askTime, rows: optionRows(options) };
    }
    if (option.typed !== undefined) {
      this.#remember(address, {
        ...question,
        locationId: location.id,
        options: [],
        typed: option.typed,
      });
      return { edit: texts.typePrompt(question.command), rows: [] };
    }
    const parsed = parsePresence(question.command, option.words ?? []);
    this.#questions.delete(address);
    if (parsed === null) return { edit: texts.questionExpired, rows: [] };
    const written = await this.#record(
      linked,
      texts,
      location,
      zone,
      several,
      parsed,
      question.origin,
    );
    return { edit: written.text, rows: [] };
  }

  /** Whether the chat at `address` was asked to type a time and may still answer. */
  awaitsText(address: string): boolean {
    const question = this.#questions.get(address);
    return (
      question?.typed !== undefined &&
      question.typed !== null &&
      question.expiresAt >= this.#deps.clock.now().getTime()
    );
  }

  /**
   * The answer to a message typed after "Other time…" in the chat at `address`, or null when the
   * chat waits for none (the message is someone else's business).
   */
  async typed(
    chat: ChannelLink | null,
    fallback: Language,
    address: string,
    typed: string,
  ): Promise<string | null> {
    const question = this.#questions.get(address);
    if (question?.typed === undefined || question.typed === null) return null;
    if (question.expiresAt < this.#deps.clock.now().getTime()) {
      this.#questions.delete(address);
      return null;
    }
    const access = this.#allowed(chat, fallback);
    if ('refusal' in access) return access.refusal;
    const { texts } = access;
    const found = await this.#places();
    if (found === null) return texts.apiDown;
    const location = found.locations.find((place) => place.id === question.locationId);
    if (location === undefined) {
      this.#questions.delete(address);
      return texts.locationGone;
    }
    const parsed = parsePresence(question.command, [...question.typed, ...presenceWords(typed)]);
    if (parsed === null) return texts.typePrompt(question.command);
    this.#questions.delete(address);
    const several = found.locations.length > 1;
    const written = await this.#record(
      access.chat,
      texts,
      location,
      found.zoneOf(location),
      several,
      parsed,
      question.origin,
    );
    return written.text;
  }
}

/**
 * What the bot answers once a change of presence is noted: what was said, at which location when
 * the farm has several, with times as the location writes them, and as the person does in
 * `ownZone` when that reads differently.
 */
export function notedText(
  language: Language,
  parsed: ParsedPresence,
  body: PresenceChange,
  zone: string,
  ownZone: string,
  location: string | null,
  now: Date,
): string {
  const texts = text(language);
  // The times as the location writes them, and as the person does when that reads differently.
  const reference = now.toISOString();
  const clause = (timeZone: string) => {
    const time = (iso: string | undefined) =>
      endTime(language, timeZone, iso ?? reference, reference);
    switch (body.kind) {
      case 'stay_until':
        return texts.until(time(body.until));
      case 'leave_at':
        return texts.atTime(time(body.at));
      default:
        if (parsed.kind === 'break') return texts.until(time(body.to));
        // A drop-in at one time (`to` equals `from`) lasts as long as the farm says.
        return body.from === body.to
          ? texts.atTime(time(body.from))
          : texts.span(time(body.from), time(body.to));
    }
  };
  const there = clause(zone);
  // "Leaving now" names no time.
  const timeless = parsed.kind === 'leaving' && parsed.time === null;
  const here = timeless ? there : clause(ownZone);
  const what = {
    leaving: (when: string) =>
      texts.leaving(parsed.kind === 'leaving' && parsed.time === null ? null : when),
    staying: texts.staying,
    break: texts.onBreak,
    skip: texts.skipping,
    coming: texts.coming,
    dropby: texts.droppingBy,
  }[parsed.kind];
  return texts.presenceNoted(what(there), location, here === there ? null : here);
}

/**
 * The quiet trace a day thread gets of a change of presence (Google spec 8.4): "Ginger stays until
 * 20:00", in the third person, the person by name and without a mention, times in `timeZone`.
 */
export function presenceTrace(
  language: Language,
  who: string,
  parsed: ParsedPresence,
  change: PresenceChange,
  timeZone: string,
  now: Date,
): string {
  const texts = dayText(language);
  const reference = now.toISOString();
  const time = (iso: string | undefined) =>
    endTime(language, timeZone, iso ?? reference, reference);
  switch (parsed.kind) {
    case 'staying':
      return texts.traceStaying(who, time(change.until));
    case 'leaving':
      return parsed.time === null
        ? texts.traceLeavingNow(who)
        : texts.traceLeaving(who, time(change.at));
    case 'break':
      return texts.traceBreak(who, time(change.to));
    case 'skip':
      return parsed.day === 'today' && parsed.part === 'all'
        ? texts.traceAwayToday(who)
        : texts.traceAway(who, time(change.from), time(change.to));
    case 'coming':
      return texts.traceComing(who, time(change.from), time(change.to));
    case 'dropby':
      return change.from === change.to
        ? texts.traceDropbyAt(who, time(change.from))
        : texts.traceDropby(who, time(change.from), time(change.to));
  }
}
