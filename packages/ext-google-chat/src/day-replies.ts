import {
  BUTTON_DATA,
  type ChannelLink,
  type ChannelRecord,
  dayText,
  endTime,
  type FarmEvent,
  type GroupSettings,
  type LinkCache,
  notificationLine,
  presenceTrace,
  type VisitRemindersOptions,
} from '@plastic-barrel/channel-kit';
import { type Clock, ringsInQuiet } from '@plastic-barrel/core';
import type { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import { messageOf } from './cards.ts';
import { type DayThreads, keepsDayThread } from './day-thread.ts';
import { type ChatOutbox, LeftOut } from './outbox.ts';
import type { SpaceNoted } from './space-presence.ts';

type Client = ReturnType<typeof createPlasticBarrelClient>;
type Reply = GroupSettings['replies'][number];
type Reminders = Pick<VisitRemindersOptions<string>, 'send' | 'edit' | 'cannotEdit'>;

export interface DayRepliesDeps {
  client: Client;
  links: LinkCache;
  /** Sends into a space's day thread once it is open (its `threadOf` names the thread). */
  outbox: ChatOutbox;
  threads: Pick<DayThreads, 'peopleToday' | 'nextVisitAt'>;
  clock: Clock;
  record?: ChannelRecord;
  onError?: (error: unknown) => void;
}

/** Whether a notification warns of danger to the hardware, which rings even in quiet hours. */
function isDanger(event: FarmEvent): boolean {
  return ringsInQuiet(event.kind, event.reason ?? null);
}

/** Whether the space keeps a day thread and its settings ask for this kind of reply. */
export function wantsReply(link: ChannelLink, reply: Reply): boolean {
  return keepsDayThread(link) && (link.settings?.replies ?? []).includes(reply);
}

/**
 * What the bot replies in a space's day thread (Google spec 8.4), by the space's settings (8.7):
 *
 * - "time to go", from the visit reminders, with a mention of each linked person on shift at the
 *   location, so it rings them, and **I'm going** / **Not going**;
 * - danger to the hardware, mentioning the people on shift, everyone who comes today, or nobody;
 * - a quiet trace of presence said with the buttons of the space, with names and no mention;
 * - ordinary printer notifications with their buttons, only when the settings add them.
 *
 * Mentions are written only into the text of new messages: an edit or a card rings nobody (Google
 * spec 1.9). Before the day's thread opens, a reply goes out as a message of its own. A space with
 * the day thread off gets everything as a Telegram group does.
 */
export class DayReplies {
  readonly #deps: DayRepliesDeps;

  constructor(deps: DayRepliesDeps) {
    this.#deps = deps;
  }

  /**
   * Whether the notifier leaves the space out of a notification: a danger the space hears of here,
   * and every other one unless its settings add printer notifications.
   */
  skipsNotification(link: ChannelLink, event: FarmEvent): boolean {
    if (!keepsDayThread(link)) return false;
    if (isDanger(event) && wantsReply(link, 'danger')) return true;
    return !wantsReply(link, 'printer_notifications');
  }

  /** A reply about danger in each space that asks for one, with the chosen mentions. */
  async notification(event: FarmEvent): Promise<void> {
    if (!isDanger(event) || event.toGroupChats === false) return;
    const spaces = (await this.#deps.links.all()).filter(
      (link) => wantsReply(link, 'danger') && link.permissions.includes('notifications.view'),
    );
    if (spaces.length === 0) return;
    const { data: printers } = await this.#deps.client.GET('/api/printers');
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
        const mentions = who === 'nobody' ? [] : await this.#mentions(space, who, own);
        const text = mentions.length === 0 ? line : `${line} ${mentions.join(' ')}`;
        const name = await this.#deps.outbox.send(space.address, messageOf(text), true);
        this.#deps.record?.sent(space.address, name, {
          shelf: 'now',
          notificationIds: [event.id],
          printerIds: event.printerId === null ? [] : [event.printerId],
        });
      } catch (error) {
        this.#deps.onError?.(error);
      }
    }
  }

  /** The trace of a change someone made with a presence button in the space. */
  async noted(noted: SpaceNoted): Promise<void> {
    const { space, sender, parsed, change } = noted;
    const now = this.#deps.clock.now();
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

  /** The trace of **I'm going** or **Not going** pressed in the space. */
  async onMyWay(space: ChannelLink, sender: ChannelLink, going: boolean): Promise<void> {
    const texts = dayText(space.language);
    if (!going) {
      await this.#trace(space, texts.traceNotGoing(sender.username));
      return;
    }
    const at = this.#deps.threads.nextVisitAt(space.address);
    const now = this.#deps.clock.now().toISOString();
    const time =
      at === null || Date.parse(at) <= Date.parse(now)
        ? null
        : endTime(space.language, space.timeZone, at, now);
    await this.#trace(space, texts.traceGoing(sender.username, time));
  }

  /**
   * The visit reminders' `send` and `edit` with day threads: in a space with one, a reminder with
   * **I'm going** goes into the thread when its settings ask for "time to go", with a mention of
   * each linked person on shift at the location; anything else a reminder sends there is left out,
   * since the head message says who is going. Every other chat gets them from `base` as before.
   */
  reminders(base: Reminders): Reminders {
    return {
      ...base,
      send: async (address, text, buttons) => {
        const link = await this.#deps.links.get(address);
        if (link === null || !keepsDayThread(link)) return base.send(address, text, buttons);
        const going = buttons
          .map((button) => BUTTON_DATA.exec(button.data))
          .find((match) => match !== null && match[1] === undefined);
        if (going === undefined || going === null || !wantsReply(link, 'time_to_go')) {
          throw new LeftOut(address);
        }
        const mentions = await this.#mentions(link, 'on_shift', going[2] ?? null);
        const withMentions = mentions.length === 0 ? text : `${text}\n${mentions.join(' ')}`;
        return base.send(address, withMentions, buttons);
      },
    };
  }

  /** A quiet reply in the space's thread, when its settings ask for a presence trace. */
  async #trace(space: ChannelLink, line: string): Promise<void> {
    if (!wantsReply(space, 'presence_trace')) return;
    try {
      const name = await this.#deps.outbox.send(space.address, messageOf(line), true);
      this.#deps.record?.sent(space.address, name, { shelf: 'log' });
    } catch (error) {
      this.#deps.onError?.(error);
    }
  }

  /**
   * The mentions of the linked people on shift now, or of everyone who comes today, at the space's
   * locations or at `locationId`. People without a linked direct message cannot be mentioned.
   */
  async #mentions(
    space: ChannelLink,
    who: 'on_shift' | 'coming_today',
    locationId: string | null,
  ): Promise<string[]> {
    const found = await this.#deps.threads.peopleToday(space, locationId);
    if (found === null) return [];
    const now = this.#deps.clock.now().getTime();
    const there = found.people.filter((person) =>
      who === 'coming_today'
        ? person.stretches.length > 0
        : person.stretches.some(
            (stretch) => Date.parse(stretch.from) <= now && now < Date.parse(stretch.to),
          ),
    );
    return [
      ...new Set(
        there.flatMap((person) => {
          const actor = found.actors.get(person.userId);
          return actor === undefined ? [] : [`<${actor}>`];
        }),
      ),
    ];
  }
}
