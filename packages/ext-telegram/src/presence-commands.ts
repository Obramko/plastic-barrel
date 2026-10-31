import { addDays, type Clock, localDate, localToInstant } from '@plastic-barrel/core';
import type { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import type { Bot, CommandContext, Context } from 'grammy';
import type { LinkCache } from './links.ts';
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
  | { kind: 'staying'; time: string }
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
 * The words after the command, in a fixed grammar: `/leaving [time]`, `/staying time`,
 * `/skip today|tomorrow [morning|afternoon]`, `/coming [today|tomorrow] from-to` and the same for
 * `/dropby`. Null when they do not fit.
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
      if (rest.length === 0) return { kind: 'leaving', time: null };
      const time = timeOf(rest[0]);
      return rest.length === 1 && time !== null ? { kind: 'leaving', time } : null;
    }
    case 'staying': {
      const time = timeOf(rest[0]);
      return rest.length === 1 && time !== null ? { kind: 'staying', time } : null;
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
  kind: 'stay_until' | 'leave_at' | 'not_coming' | 'coming';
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

/**
 * Presence commands of a private chat (scheduler spec 4.2): the chat's user says when they leave,
 * stay, skip a day or come, at a location. Times are read in the location's time zone and echoed in
 * the person's too when it writes them differently. With several locations the location name is
 * the last word; with one it is implied.
 */
export function addPresenceCommands(bot: Bot, deps: PresenceDeps): void {
  const run = async (ctx: CommandContext<Context>, command: PresenceCommand) => {
    const chat = await deps.links.get(String(ctx.chat?.id ?? ''));
    if (chat === null) return ctx.reply(text(languageOf(ctx.from?.language_code)).help);
    const texts = text(chat.language);
    if (chat.chatKind !== 'private') return ctx.reply(texts.presenceGroup);
    if (!chat.permissions.includes('printers.operate')) return ctx.reply(texts.cannotOperate);

    const [locations, settings] = await Promise.all([
      deps.client.GET('/api/locations'),
      deps.client.GET('/api/settings'),
    ]);
    if (locations.data === undefined || settings.data === undefined)
      return ctx.reply(texts.apiDown);
    const several = locations.data.length > 1;
    const names = locations.data.map((location) => location.name);
    const usage = () => ctx.reply(texts.presenceUsage(command, several));

    const words = ctx.match.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const isNamed = (ending: string[]) =>
      locations.data.find(
        (candidate) => candidate.name.toLowerCase().split(/\s+/).join(' ') === ending.join(' '),
      );
    let location = locations.data[0];
    let rest = words;
    if (several) {
      // The longest ending that is a location's name; names may have spaces.
      let start = 0;
      while (start < words.length && !isNamed(words.slice(start))) start++;
      const named = start < words.length ? isNamed(words.slice(start)) : undefined;
      if (named === undefined) {
        if (parsePresence(command, words) !== null) return ctx.reply(texts.locationNeeded(names));
        const unnamed = words.slice(0, -1);
        if (words.length > 0 && parsePresence(command, unnamed) !== null) {
          const typed = ctx.match.trim().split(/\s+/).at(-1) ?? '';
          return ctx.reply(texts.unknownLocation(typed, names));
        }
        return usage();
      }
      location = named;
      rest = words.slice(0, start);
    }
    const parsed = parsePresence(command, rest);
    if (location === undefined || parsed === null) return usage();

    const now = deps.clock.now();
    const zone = location.timeZone ?? settings.data.farm.timeZone;
    const body = bodyOf(parsed, zone, now);
    const { response, error } = await deps.client.POST(
      '/api/channel-links/{channel}/{address}/presence',
      {
        params: { path: { channel: 'telegram', address: chat.address } },
        body: { ...body, locationId: location.id },
      },
    );
    if (!response.ok) {
      if (response.status === 403) return ctx.reply(texts.cannotOperate);
      if (error?.code === 'link_not_found') return ctx.reply(texts.notLinked);
      if (error?.code === 'location_not_found') return ctx.reply(texts.locationGone);
      return ctx.reply(texts.apiDown);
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
        default:
          return texts.span(time(body.from), time(body.to));
      }
    };
    const there = clause(zone);
    // "Leaving now" names no time.
    const here = parsed.kind === 'leaving' && parsed.time === null ? there : clause(chat.timeZone);
    const what = {
      leaving: (when: string) =>
        texts.leaving(parsed.kind === 'leaving' && parsed.time === null ? null : when),
      staying: texts.staying,
      skip: texts.skipping,
      coming: texts.coming,
      dropby: texts.droppingBy,
    }[parsed.kind];
    return ctx.reply(
      texts.presenceNoted(
        what(there),
        several ? location.name : null,
        here === there ? null : here,
      ),
    );
  };

  for (const command of ['leaving', 'staying', 'skip', 'coming', 'dropby'] as const) {
    bot.command(command, (ctx) => run(ctx, command));
  }
}
