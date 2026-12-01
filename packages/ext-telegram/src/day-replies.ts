import {
  type ButtonRow,
  DayReplies as ChannelDayReplies,
  type ChannelRecord,
  keepsDayThread,
  type LinkCache,
  type Mention,
  VISIT_DATA,
  type VisitMessagesOptions,
  wantsReply,
} from '@plastic-barrel/channel-kit';
import type { Clock } from '@plastic-barrel/core';
import type { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import type { Api } from 'grammy';
import type { DayThreads } from './day-thread.ts';
import { Marked } from './head.ts';

type Client = ReturnType<typeof createPlasticBarrelClient>;
type Visits = Pick<VisitMessagesOptions, 'send' | 'edit' | 'remove' | 'cannotEdit'>;

/**
 * A visit message a group with a day thread does not take: its head shows the next visit and who
 * is going, and its settings leave this kind of reply out. Not a failure.
 */
export class LeftOut extends Error {
  constructor(address: string) {
    super(`left a message to ${address} out of its day thread`);
    this.name = 'LeftOut';
  }
}

export interface DayRepliesDeps {
  client: Client;
  links: LinkCache;
  api: Pick<Api, 'sendMessage' | 'editMessageText'>;
  threads: Pick<DayThreads, 'headOf' | 'peopleToday' | 'nextVisitAt'>;
  clock: Clock;
  record?: ChannelRecord;
  onError?: (error: unknown) => void;
}

/** A line followed by mentions of people, which ring them when the message is new. */
function withMentions(line: string, mentions: Mention[], separator: string): Marked {
  const out = new Marked().add(line);
  mentions.forEach((mention, index) => {
    out.add(index === 0 ? separator : ' ').mention(mention.actor, mention.username);
  });
  return out;
}

function keyboard(rows: ButtonRow[]) {
  return rows.length === 0
    ? {}
    : {
        reply_markup: {
          inline_keyboard: rows.map((row) =>
            row.map((button) => ({ text: button.text, callback_data: button.data })),
          ),
        },
      };
}

/**
 * What the bot replies under a Telegram group's head message (Google spec 8.4, for Telegram): the
 * channel kit's `DayReplies` as replies quoting the day's head, and "time to go" from the visit
 * reminders, with a mention of each linked person on shift at the location, so it rings them.
 * Danger and "time to go" ring; a trace of presence goes out without a sound. Before the day's
 * head is posted, a reply goes out as a message of its own. A group with the day thread off gets
 * everything as before.
 */
export class DayReplies extends ChannelDayReplies<number> {
  readonly #deps: DayRepliesDeps;

  constructor(deps: DayRepliesDeps) {
    super({
      ...deps,
      reply: (address, said) =>
        sendToGroup(deps, address, withMentions(said.text, said.mentions, ' '), [], said.ring),
      edit: async (address, ref, said) => {
        const marked = withMentions(said.text, said.mentions, ' ');
        await deps.api.editMessageText(address, ref, marked.text, {
          ...(marked.entities.length === 0 ? {} : { entities: marked.entities }),
        });
      },
    });
    this.#deps = deps;
  }

  /**
   * The visit messages' `send` with day threads: in a group with one, a message that rings goes
   * under the head when the group's settings ask for "time to go", with a mention of each linked
   * person on shift at the location, and is then edited there as the visit goes on; nothing else
   * is sent there, since the head shows the next visit and who is going. Every other chat gets
   * them from `base`.
   */
  visits(base: Visits): Visits {
    return {
      ...base,
      send: async (address, text, rows, ring) => {
        const link = await this.#deps.links.get(address);
        if (link === null || !keepsDayThread(link)) return base.send(address, text, rows, ring);
        if (!ring || !wantsReply(link, 'time_to_go')) throw new LeftOut(address);
        const location = rows
          .flat()
          .map((button) => VISIT_DATA.exec(button.data)?.[2])
          .find((id) => id !== undefined);
        const mentions = await this.mentions(link, 'on_shift', location ?? null);
        return sendToGroup(this.#deps, address, withMentions(text, mentions, '\n'), rows, true);
      },
    };
  }
}

/** Sends into the group, quoting today's head once it is posted. */
async function sendToGroup(
  deps: Pick<DayRepliesDeps, 'api' | 'threads'>,
  address: string,
  said: Marked,
  rows: ButtonRow[],
  ring: boolean,
): Promise<number> {
  const head = deps.threads.headOf(address);
  const sent = await deps.api.sendMessage(address, said.text, {
    ...(said.entities.length === 0 ? {} : { entities: said.entities }),
    ...keyboard(rows),
    ...(ring ? {} : { disable_notification: true }),
    ...(head === null
      ? {}
      : { reply_parameters: { message_id: head, allow_sending_without_reply: true } }),
  });
  return sent.message_id;
}
