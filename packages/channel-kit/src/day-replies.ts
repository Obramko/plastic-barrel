import { type Clock, chatDelivery, GROUP_RETURN_HOLD_S, NOW_JOIN_S } from '@plastic-barrel/core';
import {
  type DayPerson,
  isDanger,
  keepsDayThread,
  type Mention,
  pickMentions,
  wantsReply,
} from './day-thread.ts';
import type { FarmEvent } from './events-client.ts';
import {
  atPlace,
  followsLocationOf,
  groupsFor,
  type LocationName,
  otherPlace,
} from './group-chats.ts';
import type { ChannelLink, LinkCache } from './links.ts';
import { dayText, endTime, notificationLine, text } from './messages.ts';
import { type ParsedPresence, type PresenceChange, presenceTrace } from './presence.ts';
import type { ChannelRecord, MessageRef } from './record.ts';

/** A reply in a group's day thread, before the channel writes it. */
export interface DayReply {
  /** The line, plain text. */
  text: string;
  /** The people the reply mentions after its line, so it rings them. */
  mentions: Mention[];
  /** Whether it should ring: danger does, a trace of presence does not. */
  ring: boolean;
}

/** A change of presence someone made with a button in a group with a day thread. */
export interface GroupNoted {
  space: ChannelLink;
  /** The private chat of the person who said it. */
  sender: ChannelLink;
  parsed: ParsedPresence;
  change: PresenceChange;
  /** The zone of the location, which the change's times are written in. */
  zone: string;
}

export interface DayRepliesOptions<Ref extends MessageRef> {
  links: Pick<LinkCache, 'all'>;
  /** The group's day thread: who works today, and the visit its head shows as next. */
  threads: {
    peopleToday(
      space: ChannelLink,
      locationId: string | null,
    ): Promise<{ people: DayPerson[]; actors: ReadonlyMap<string, string> } | null>;
    nextVisitAt(address: string): string | null;
  };
  /** Names the location of danger for a group of another one; without it the name is left out. */
  locationName?: LocationName;
  clock: Clock;
  record?: ChannelRecord;
  /** Sends a reply into the group's day thread, or as a message of its own before it opens. */
  reply: (address: string, reply: DayReply) => Promise<Ref>;
  /**
   * Rewrites a reply the bot sent, which rings nobody. Without it every danger is a reply of its
   * own, as before warnings were folded.
   */
  edit?: (address: string, ref: Ref, reply: DayReply) => Promise<void>;
  onError?: (error: unknown) => void;
}

/**
 * What the bot replies in a group's day thread (Google spec 8.4), by the group's settings (8.7), in
 * any channel:
 *
 * - danger to the hardware, mentioning the people on shift, everyone who comes today, or nobody;
 * - a quiet trace of presence said with the group's buttons, with names and no mention;
 * - the trace of **I'm going** and **Not going** pressed in the group.
 *
 * "Time to go" comes from the visit messages; a channel sends it into the thread with `mentions`.
 * Ordinary printer notifications reach the group only when its settings add them
 * (`skipsNotification`). A group with the day thread off gets everything as before.
 */
/** A warning that cleared and came back this soon after the group heard of it is not told again. */
const RETURN_HOLD_MS = GROUP_RETURN_HOLD_S * 1000;

/** A danger reply a group got, kept so that what follows soon joins it or is held back. */
interface Told<Ref> {
  ref: Ref;
  /** When it was sent, by the clock. */
  at: number;
  lines: string[];
  mentions: Mention[];
  /** The printer, kind and reason of each danger in it. */
  causes: string[];
}

export class DayReplies<Ref extends MessageRef> {
  readonly #options: DayRepliesOptions<Ref>;
  /** The danger replies of the last `RETURN_HOLD_MS`, by group address. */
  readonly #told = new Map<string, Told<Ref>[]>();

  constructor(options: DayRepliesOptions<Ref>) {
    this.#options = options;
  }

  /**
   * Whether the notifier leaves the group out of a notification: a danger the group hears of
   * here, and every other one unless its settings add printer notifications.
   */
  skipsNotification(link: ChannelLink, event: FarmEvent): boolean {
    if (!keepsDayThread(link)) return false;
    if (isDanger(event) && wantsReply(link, 'danger')) return true;
    return !wantsReply(link, 'printer_notifications');
  }

  /**
   * A reply about danger in each group that asks for one and whose Now row is not off, with the
   * chosen mentions. Dangers within `NOW_JOIN_S` of a reply join it, by an edit that rings nobody;
   * one the group heard of from the same printer within `RETURN_HOLD_MS`, a warning that cleared
   * and came back, is held back (load test of 30.11, fix 8).
   */
  async notification(event: FarmEvent): Promise<void> {
    if (!isDanger(event)) return;
    const { groups } = groupsFor(event, await this.#options.links.all());
    const spaces = groups.filter(
      (link) => wantsReply(link, 'danger') && link.permissions.includes('notifications.view'),
    );
    for (const space of spaces) {
      // Danger at a location no group follows is for the people there, not for the group's own.
      const own = followsLocationOf(space, event)
        ? (space.settings?.locationId ?? null)
        : (event.locationIds?.[0] ?? null);
      const delivery = chatDelivery(space.routing, { kind: event.kind, shelf: 'now' }, true);
      if (delivery === 'off') continue;
      const now = this.#options.clock.now().getTime();
      const told = (this.#told.get(space.address) ?? []).filter(
        (reply) => now - reply.at < RETURN_HOLD_MS,
      );
      this.#told.set(space.address, told);
      const cause = `${event.printerId ?? ''}|${event.kind}|${event.reason ?? ''}`;
      if (told.some((reply) => reply.causes.includes(cause))) continue;
      try {
        const place = await otherPlace(space, event, this.#options.locationName);
        const said = notificationLine(
          space.language,
          event.kind,
          event.printerName,
          event.reason ?? null,
          event.bed ?? null,
          event.upload ?? null,
          null,
          event.kind === 'spool_change_now' ? (event.detail ?? null) : null,
          space.timeZone,
        );
        const line = atPlace(place, said);
        const joined = told.at(-1);
        const edit = this.#options.edit;
        if (edit !== undefined && joined !== undefined && now - joined.at < NOW_JOIN_S * 1000) {
          joined.lines.push(line);
          joined.causes.push(cause);
          const lines = [text(space.language).group(joined.lines.length), ...joined.lines];
          await edit(space.address, joined.ref, {
            text: lines.join('\n'),
            mentions: joined.mentions,
            ring: false,
          });
          this.#options.record?.edited(space.address, joined.ref);
          continue;
        }
        const who = space.settings?.mentionOnDanger ?? 'on_shift';
        const mentions = who === 'nobody' ? [] : await this.mentions(space, who, own);
        const ref = await this.#options.reply(space.address, {
          text: line,
          mentions,
          ring: delivery === 'ring',
        });
        told.push({ ref, at: now, lines: [line], mentions, causes: [cause] });
        this.#options.record?.sent(space.address, ref, {
          shelf: 'now',
          notificationIds: [event.id],
          printerIds: event.printerId === null ? [] : [event.printerId],
        });
      } catch (error) {
        this.#options.onError?.(error);
      }
    }
  }

  /** The trace of a change someone made with a presence button in the group. */
  async noted(noted: GroupNoted): Promise<void> {
    const { space, sender, parsed, change } = noted;
    const now = this.#options.clock.now();
    const line = presenceTrace(
      space.language,
      sender.username,
      parsed,
      change,
      space.timeZone,
      now,
    );
    await this.#trace(space, line);
  }

  /** The trace of **I'm going** or **Not going** pressed in the group. */
  async onMyWay(space: ChannelLink, sender: ChannelLink, going: boolean): Promise<void> {
    const texts = dayText(space.language);
    if (!going) {
      await this.#trace(space, texts.traceNotGoing(sender.username));
      return;
    }
    const at = this.#options.threads.nextVisitAt(space.address);
    const now = this.#options.clock.now().toISOString();
    const time =
      at === null || Date.parse(at) <= Date.parse(now)
        ? null
        : endTime(space.language, space.timeZone, at, now);
    await this.#trace(space, texts.traceGoing(sender.username, time));
  }

  /**
   * The linked people on shift now, or everyone who comes today, at the group's locations or at
   * `locationId`. People without a linked private chat cannot be mentioned.
   */
  async mentions(
    space: ChannelLink,
    who: 'on_shift' | 'coming_today',
    locationId: string | null,
  ): Promise<Mention[]> {
    const found = await this.#options.threads.peopleToday(space, locationId);
    if (found === null) return [];
    return pickMentions(found, who, this.#options.clock.now());
  }

  /** A quiet reply in the group's thread, when its settings ask for a presence trace. */
  async #trace(space: ChannelLink, line: string): Promise<void> {
    if (!wantsReply(space, 'presence_trace')) return;
    try {
      const ref = await this.#options.reply(space.address, {
        text: line,
        mentions: [],
        ring: false,
      });
      this.#options.record?.sent(space.address, ref, { shelf: 'log' });
    } catch (error) {
      this.#options.onError?.(error);
    }
  }
}
