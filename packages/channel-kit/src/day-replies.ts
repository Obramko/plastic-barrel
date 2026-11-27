import type { Clock } from '@plastic-barrel/core';
import type { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import {
  type DayPerson,
  isDanger,
  keepsDayThread,
  type Mention,
  pickMentions,
  wantsReply,
} from './day-thread.ts';
import type { FarmEvent } from './events-client.ts';
import type { ChannelLink, LinkCache } from './links.ts';
import { dayText, endTime, notificationLine } from './messages.ts';
import { type ParsedPresence, type PresenceChange, presenceTrace } from './presence.ts';
import type { ChannelRecord, MessageRef } from './record.ts';

type Client = ReturnType<typeof createPlasticBarrelClient>;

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
  client: Client;
  links: Pick<LinkCache, 'all'>;
  /** The group's day thread: who works today, and the visit its head shows as next. */
  threads: {
    peopleToday(
      space: ChannelLink,
      locationId: string | null,
    ): Promise<{ people: DayPerson[]; actors: ReadonlyMap<string, string> } | null>;
    nextVisitAt(address: string): string | null;
  };
  clock: Clock;
  record?: ChannelRecord;
  /** Sends a reply into the group's day thread, or as a message of its own before it opens. */
  reply: (address: string, reply: DayReply) => Promise<Ref>;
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
export class DayReplies<Ref extends MessageRef> {
  readonly #options: DayRepliesOptions<Ref>;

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

  /** A reply about danger in each group that asks for one, with the chosen mentions. */
  async notification(event: FarmEvent): Promise<void> {
    if (!isDanger(event) || event.toGroupChats === false) return;
    const spaces = (await this.#options.links.all()).filter(
      (link) => wantsReply(link, 'danger') && link.permissions.includes('notifications.view'),
    );
    if (spaces.length === 0) return;
    const { data: printers } = await this.#options.client.GET('/api/printers');
    const locationId =
      printers?.find((printer) => printer.id === event.printerId)?.location.id ?? null;
    for (const space of spaces) {
      const own = space.settings?.locationId ?? null;
      if (own !== null && locationId !== null && own !== locationId) continue;
      try {
        const line = notificationLine(
          space.language,
          event.kind,
          event.printerName,
          event.reason ?? null,
          event.bed ?? null,
          event.upload ?? null,
        );
        const who = space.settings?.mentionOnDanger ?? 'on_shift';
        const mentions = who === 'nobody' ? [] : await this.mentions(space, who, own);
        const ref = await this.#options.reply(space.address, { text: line, mentions, ring: true });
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
