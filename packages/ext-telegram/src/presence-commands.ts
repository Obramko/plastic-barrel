import { addDays, type Clock, localDate, localToInstant } from '@plastic-barrel/core';
import type { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import type { Bot, CommandContext, Context } from 'grammy';
import type { LinkCache, TelegramLink } from './links.ts';
import { endTime, languageOf, type PresenceCommand, text } from './messages.ts';

type Client = ReturnType<typeof createPlasticBarrelClient>;

export interface PresenceDeps {
  client: Client;
  links: LinkCache;
  clock: Clock;
}

type Day = 'today' | 'tomorrow';

/** A command as typed, before it is placed in a location's time zone. */
type Parsed =
  | { kind: 'leaving'; time: string | null }
  | { kind: 'staying' | 'break' | 'free'; time: string }
  | { kind: 'busy' }
  | { kind: 'skip'; day: Day; part: 'all' | 'morning' | 'afternoon' }
  | { kind: 'coming' | 'dropby'; day: Day; from: string; to: string };

/** "9:30" and "09:30" as "09:30"; null for anything that is not a time of day. */
function timeOf(word: string | undefined): string | null {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(word ?? '');
  return match === null ? null : `${(match[1] ?? '').padStart(2, '0')}:${match[2]}`;
}

/** "10:00-20:00" or "10:00 20:00" as two times. */
function rangeOf(words: string[]): { from: string; to: string } | null {
  const [first, second] = words.length === 1 ? (words[0] ?? '').split('-') : words;
  const from = timeOf(first);
  const to = timeOf(second);
  return from === null || to === null || words.length > 2 ? null : { from, to };
}

/**
 * The words after the command, in a fixed grammar: `/leaving [time]`, `/staying time`, `/break time`,
 * `/skip today|tomorrow [morning|afternoon]`, `/coming [today|tomorrow] from-to` and the same for
 * `/dropby`, `/free time` and `/busy` alone. Null when they do not fit.
 */
export function parsePresence(command: PresenceCommand, words: string[]): Parsed | null {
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
      const time = timeOf(rest[0]);
      return rest.length === 1 && time !== null ? { kind: 'leaving', time } : null;
    }
    case 'busy':
      return rest.length === 0 ? { kind: 'busy' } : null;
    case 'staying':
    case 'break':
    case 'free': {
      const time = timeOf(rest[0]);
      return rest.length === 1 && time !== null ? { kind: command, time } : null;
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
      return range === null ? null : { kind: command, day: when, ...range };
    }
  }
}

/** The change as `POST /api/channel-links/{channel}/{address}/presence` takes it. */
interface Body {
  kind: 'stay_until' | 'leave_at' | 'not_coming' | 'coming' | 'free' | 'busy';
  until?: string;
  at?: string;
  from?: string;
  to?: string;
}

/** The change of a parsed command: wall times read in `zone` on the day `now` falls in there. */
function bodyOf(parsed: Parsed, zone: string, now: Date): Body {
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
    // Free from now until then; busy from now on (scheduler spec 17.4). Neither changes presence.
    case 'free':
      return { kind: 'free', from: now.toISOString(), to: next(parsed.time) };
    case 'busy':
      return { kind: 'busy', at: now.toISOString() };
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
const OPTION_DATA = /^pp:(\d+)$/;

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
  messageId: number;
  options: Option[];
  /** Set once the person was asked to type: the words chosen so far. */
  typed: string[] | null;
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

function keyboard(options: Option[]) {
  return {
    inline_keyboard: options.map((option, index) => [
      { text: option.label, callback_data: `pp:${index}` },
    ]),
  };
}

/**
 * Presence commands of a private chat (scheduler spec 4.2): the chat's user says when they leave,
 * take a break, stay, skip a day or come, at a location. Times are read in the location's time zone
 * and echoed in the person's too when it writes them differently. With several locations the
 * location name is the last word; with one it is implied.
 *
 * A command without its time asks for it: buttons for the usual answers (now, in an hour, today,
 * the person's hours from their schedule) and "Other time…", after which the next message in the
 * chat is the answer. A question lasts ten minutes and lives in memory only.
 */
export function addPresenceCommands(bot: Bot, deps: PresenceDeps): void {
  const questions = new Map<string, Question>();

  /** The chat when it may announce presence, or the answer that says why not. */
  const allowed = async (ctx: Context) => {
    const chat = await deps.links.get(String(ctx.chat?.id ?? ''));
    if (chat === null) return { refusal: text(languageOf(ctx.from?.language_code)).help };
    const texts = text(chat.language);
    if (chat.chatKind !== 'private') return { refusal: texts.presenceGroup };
    if (!chat.permissions.includes('printers.operate')) return { refusal: texts.cannotOperate };
    return { chat, texts };
  };

  const places = async () => {
    const [locations, settings] = await Promise.all([
      deps.client.GET('/api/locations'),
      deps.client.GET('/api/settings'),
    ]);
    if (locations.data === undefined || settings.data === undefined) return null;
    const farmZone = settings.data.farm.timeZone;
    return {
      locations: locations.data as Location[],
      zoneOf: (location: Location) => location.timeZone ?? farmZone,
    };
  };

  /** Writes the change and answers what was noted, or why it was not. */
  const record = async (
    chat: TelegramLink,
    texts: Texts,
    location: Location,
    zone: string,
    several: boolean,
    parsed: Parsed,
  ): Promise<string> => {
    const now = deps.clock.now();
    const body = bodyOf(parsed, zone, now);
    const { response, error } = await deps.client.POST(
      '/api/channel-links/{channel}/{address}/presence',
      {
        params: { path: { channel: 'telegram', address: chat.address } },
        body: { ...body, locationId: location.id },
      },
    );
    if (!response.ok) {
      if (response.status === 403) return texts.cannotOperate;
      if (error?.code === 'link_not_found') return texts.notLinked;
      if (error?.code === 'location_not_found') return texts.locationGone;
      return texts.apiDown;
    }

    // The times as the location writes them, and as the person does when that reads differently.
    const reference = now.toISOString();
    const clause = (timeZone: string) => {
      const time = (iso: string | undefined) =>
        endTime(chat.language, timeZone, iso ?? reference, reference);
      switch (body.kind) {
        case 'stay_until':
          return texts.until(time(body.until));
        case 'leave_at':
          return texts.atTime(time(body.at));
        case 'busy':
          return '';
        default:
          return parsed.kind === 'break' || parsed.kind === 'free'
            ? texts.until(time(body.to))
            : texts.span(time(body.from), time(body.to));
      }
    };
    const there = clause(zone);
    // "Leaving now" and "busy" name no time.
    const timeless = (parsed.kind === 'leaving' && parsed.time === null) || parsed.kind === 'busy';
    const here = timeless ? there : clause(chat.timeZone);
    const what = {
      leaving: (when: string) =>
        texts.leaving(parsed.kind === 'leaving' && parsed.time === null ? null : when),
      staying: texts.staying,
      break: texts.onBreak,
      skip: texts.skipping,
      coming: texts.coming,
      dropby: texts.droppingBy,
      free: texts.free,
      busy: () => texts.busy,
    }[parsed.kind];
    return texts.presenceNoted(
      what(there),
      several ? location.name : null,
      here === there ? null : here,
    );
  };

  /** The question for a command at a location, with its buttons. */
  const questionFor = async (
    texts: Texts,
    command: PresenceCommand,
    zone: string,
  ): Promise<{ text: string; options: Option[] }> => {
    const now = deps.clock.now();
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
      case 'free':
        return {
          text: texts.askFree,
          options: [
            { label: texts.optionFor60, words: [later(60)] },
            { label: texts.optionFor120, words: [later(120)] },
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
  };

  /**
   * The hours to offer for a day: the person's own at the location from their schedule, else the
   * location's staffed hours, then "Other time…".
   */
  const hoursFor = async (
    chat: TelegramLink,
    texts: Texts,
    location: Location,
    zone: string,
    day: Day,
  ): Promise<Option[]> => {
    const today = localDate(deps.clock.now(), zone);
    const date = day === 'today' ? today : addDays(today, 1);
    const start = localToInstant(date, '00:00', zone);
    const end = localToInstant(addDays(date, 1), '00:00', zone);
    const { data } = await deps.client.GET('/api/presence', {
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
  };

  const remember = (address: string, question: Omit<Question, 'expiresAt'>) =>
    questions.set(address, { ...question, expiresAt: deps.clock.now().getTime() + QUESTION_MS });

  const run = async (ctx: CommandContext<Context>, command: PresenceCommand) => {
    const access = await allowed(ctx);
    if (access.chat === undefined) return ctx.reply(access.refusal);
    const { chat, texts } = access;
    const found = await places();
    if (found === null) return ctx.reply(texts.apiDown);
    const { locations } = found;
    const several = locations.length > 1;
    const names = locations.map((location) => location.name);
    const usage = () => ctx.reply(texts.presenceUsage(command, several));

    const words = presenceWords(ctx.match);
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
        if (parsePresence(command, words) !== null) return ctx.reply(texts.locationNeeded(names));
        const unnamed = words.slice(0, -1);
        if (parsePresence(command, unnamed) !== null && unnamed.length > 0) {
          const typed = ctx.match.trim().split(/\s+/).at(-1) ?? '';
          return ctx.reply(texts.unknownLocation(typed, names));
        }
        return usage();
      }
      location = named;
      rest = words.slice(0, start);
    }

    // Nothing but the command, and maybe the location: ask. "Busy" takes nothing else.
    if (rest.length === 0 && !(command === 'busy' && location !== undefined)) {
      if (location === undefined) {
        const options = locations.map((place) => ({ label: place.name, locationId: place.id }));
        const sent = await ctx.reply(texts.askLocation, { reply_markup: keyboard(options) });
        remember(chat.address, {
          command,
          locationId: null,
          messageId: sent.message_id,
          options,
          typed: null,
        });
        return;
      }
      const question = await questionFor(texts, command, found.zoneOf(location));
      const sent = await ctx.reply(question.text, { reply_markup: keyboard(question.options) });
      remember(chat.address, {
        command,
        locationId: location.id,
        messageId: sent.message_id,
        options: question.options,
        typed: null,
      });
      return;
    }

    const parsed = parsePresence(command, rest);
    if (location === undefined || parsed === null) return usage();
    questions.delete(chat.address);
    return ctx.reply(await record(chat, texts, location, found.zoneOf(location), several, parsed));
  };

  for (const command of [
    'leaving',
    'break',
    'staying',
    'skip',
    'coming',
    'dropby',
    'free',
    'busy',
  ] as const) {
    bot.command(command, (ctx) => run(ctx, command));
  }

  bot.callbackQuery(OPTION_DATA, async (ctx) => {
    const address = String(ctx.chat?.id ?? '');
    const question = questions.get(address);
    const messageId = ctx.callbackQuery.message?.message_id;
    const access = await allowed(ctx);
    const texts = access.texts ?? text(languageOf(ctx.from?.language_code));
    const option = question?.options[Number(ctx.match[1])];
    if (
      question === undefined ||
      option === undefined ||
      question.messageId !== messageId ||
      question.expiresAt < deps.clock.now().getTime()
    ) {
      await ctx.answerCallbackQuery({ text: texts.questionExpired, show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery();
    if (access.chat === undefined) return ctx.editMessageText(access.refusal);
    const { chat } = access;
    const found = await places();
    if (found === null) return ctx.editMessageText(texts.apiDown);
    const locationId = option.locationId ?? question.locationId;
    const location = found.locations.find((place) => place.id === locationId);
    if (location === undefined) {
      questions.delete(address);
      return ctx.editMessageText(texts.locationGone);
    }
    const zone = found.zoneOf(location);

    if (option.locationId !== undefined && question.command === 'busy') {
      questions.delete(address);
      const several = found.locations.length > 1;
      return ctx.editMessageText(
        await record(chat, texts, location, zone, several, { kind: 'busy' }),
      );
    }
    if (option.locationId !== undefined) {
      const next = await questionFor(texts, question.command, zone);
      remember(address, { ...question, locationId: location.id, options: next.options });
      return ctx.editMessageText(next.text, { reply_markup: keyboard(next.options) });
    }
    if (option.day !== undefined) {
      const options = await hoursFor(chat, texts, location, zone, option.day);
      remember(address, { ...question, locationId: location.id, options });
      return ctx.editMessageText(texts.askTime, { reply_markup: keyboard(options) });
    }
    if (option.typed !== undefined) {
      remember(address, { ...question, locationId: location.id, options: [], typed: option.typed });
      return ctx.editMessageText(texts.typePrompt(question.command));
    }
    const parsed = parsePresence(question.command, option.words ?? []);
    questions.delete(address);
    if (parsed === null) return ctx.editMessageText(texts.questionExpired);
    const several = found.locations.length > 1;
    return ctx.editMessageText(await record(chat, texts, location, zone, several, parsed));
  });

  // The answer typed after "Other time…".
  bot.on('message:text', async (ctx, next) => {
    const address = String(ctx.chat.id);
    const question = questions.get(address);
    if (question?.typed === undefined || question.typed === null) return next();
    if (question.expiresAt < deps.clock.now().getTime()) {
      questions.delete(address);
      return next();
    }
    const access = await allowed(ctx);
    if (access.chat === undefined) return ctx.reply(access.refusal);
    const { chat, texts } = access;
    const found = await places();
    if (found === null) return ctx.reply(texts.apiDown);
    const location = found.locations.find((place) => place.id === question.locationId);
    if (location === undefined) {
      questions.delete(address);
      return ctx.reply(texts.locationGone);
    }
    const parsed = parsePresence(question.command, [
      ...question.typed,
      ...presenceWords(ctx.message.text),
    ]);
    if (parsed === null) return ctx.reply(texts.typePrompt(question.command));
    questions.delete(address);
    const several = found.locations.length > 1;
    return ctx.reply(await record(chat, texts, location, found.zoneOf(location), several, parsed));
  });
}
