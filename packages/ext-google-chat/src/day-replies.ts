import {
  DayReplies as ChannelDayReplies,
  type ChannelRecord,
  type LinkCache,
  VISIT_DATA,
  type VisitMessagesOptions,
  wantsReply,
} from '@plastic-barrel/channel-kit';
import type { Clock } from '@plastic-barrel/core';
import type { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import { messageOf } from './cards.ts';
import { type DayThreads, keepsDayThread } from './day-thread.ts';
import { type ChatOutbox, LeftOut } from './outbox.ts';

export { wantsReply } from '@plastic-barrel/channel-kit';

type Client = ReturnType<typeof createPlasticBarrelClient>;
type Visits = Pick<VisitMessagesOptions<string>, 'send' | 'edit' | 'remove' | 'cannotEdit'>;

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

/** A space mentions a person by their own id in Chat, `<users/{id}>`. */
function mentionOf(actor: string): string {
  return `<${actor}>`;
}

/**
 * What the bot replies in a space's day thread (Google spec 8.4): the channel kit's `DayReplies`,
 * sent through the outbox into the thread, and "time to go" from the visit reminders, with a
 * mention of each linked person on shift at the location, so it rings them, and **I'm going** /
 * **Not going**.
 *
 * Mentions are written only into the text of new messages: an edit or a card rings nobody (Google
 * spec 1.9). Before the day's thread opens, a reply goes out as a message of its own. A space with
 * the day thread off gets everything as a Telegram group does.
 */
export class DayReplies extends ChannelDayReplies<string> {
  readonly #links: LinkCache;

  constructor(deps: DayRepliesDeps) {
    super({
      ...deps,
      reply: (address, reply) => {
        const mentions = reply.mentions.map((one) => mentionOf(one.actor));
        const line = mentions.length === 0 ? reply.text : `${reply.text} ${mentions.join(' ')}`;
        return deps.outbox.send(address, messageOf(line), true);
      },
      edit: (address, ref, reply) => {
        const mentions = reply.mentions.map((one) => mentionOf(one.actor));
        const line = mentions.length === 0 ? reply.text : `${reply.text} ${mentions.join(' ')}`;
        return deps.outbox.edit(address, ref, messageOf(line));
      },
    });
    this.#links = deps.links;
  }

  /**
   * The visit messages' `send` with day threads: in a space with one, a call that rings goes into
   * the thread when its settings ask for "time to go", with a mention of each linked person on
   * shift at the location, and is then edited there as the visit goes on; nothing else is sent
   * there, since the head message shows the next visit and who is going. Every other chat gets them
   * from `base`.
   */
  visits(base: Visits): Visits {
    return {
      ...base,
      send: async (address, text, rows, ring) => {
        const link = await this.#links.get(address);
        if (link === null || !keepsDayThread(link)) return base.send(address, text, rows, ring);
        if (!ring || !wantsReply(link, 'time_to_go')) throw new LeftOut(address);
        const location = rows
          .flat()
          .map((button) => VISIT_DATA.exec(button.data)?.[2])
          .find((id) => id !== undefined);
        const mentions = (await this.mentions(link, 'on_shift', location ?? null)).map((one) =>
          mentionOf(one.actor),
        );
        const withMentions = mentions.length === 0 ? text : `${text}\n${mentions.join(' ')}`;
        return base.send(address, withMentions, rows, ring);
      },
    };
  }
}
