import {
  type ChannelLink,
  type ChannelRecord,
  DayFarm,
  type DayPerson,
  dayThreadOpens,
  type FarmNow,
  keepsDayThread,
  type LinkCache,
  nextVisit,
  type RecordedMessage,
} from '@plastic-barrel/channel-kit';
import { type Clock, localDate, localToInstant } from '@plastic-barrel/core';
import type { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import { type Api, GrammyError } from 'grammy';
import { type HeadMessage, headMessage, shownTimes } from './head.ts';
import { cannotEdit } from './reminders.ts';

type Client = ReturnType<typeof createPlasticBarrelClient>;

export type DayThreadsApi = Pick<
  Api,
  'sendMessage' | 'editMessageText' | 'pinChatMessage' | 'unpinChatMessage' | 'getChat'
>;

export interface DayThreadsOptions {
  client: Client;
  /** The linked Telegram chats; the groups among them with a day thread get one. */
  links: LinkCache;
  api: DayThreadsApi;
  /** The bot's own Telegram id, so a pinned message is known as its own; null until known. */
  botId: () => number | null;
  record?: ChannelRecord;
  clock: Clock;
  /** How often the farm is read again for the head messages, in ms; 30 seconds by default. */
  pollMs?: number;
  onError?: (error: unknown) => void;
}

/** The head message of a group on one day. */
interface Head {
  date: string;
  /** Its Telegram message id; null while it is still to be sent. */
  messageId: number | null;
  /** What it shows now, so an unchanged head is not edited; null to edit it at the next look. */
  shown: string | null;
  /** When it was last edited, by the clock, in ms. */
  editedAt: number;
  /** The visits of the day that are over, as instants. */
  past: string[];
  /** The visit it showed as next, as an instant. */
  next: string | null;
}

/** A head the record knows, from before a restart. */
interface Recorded {
  messageId: number;
  sentAt: string;
}

/** The Bot API's answer when an edit would change nothing: the head already says it. */
const NOT_MODIFIED = /message is not modified/i;

/**
 * The day thread of each linked Telegram group whose settings keep one (Google spec 8.2 and 8.7,
 * for Telegram). Each day, at the opening time in the farm's time zone or once the first person's
 * shift has begun, the bot posts a head message without a sound, pins it without a sound and
 * unpins the day before's. The head is edited as the farm changes, at most once per the farm's
 * grouping window; edits make no sound. The day's replies quote it (`headOf`).
 *
 * A group where the bot may not pin keeps its head unpinned; nothing else changes. A head that
 * cannot be edited any more (deleted) is posted again and pinned. The record of sent messages keeps
 * each head (shelf `visit`, no state), so after a restart the same head is edited, never a second
 * one posted; the visits it struck through are read back from the pinned message. A group with
 * notifications switched off, or whose linker may not see printers, gets no thread.
 */
export class DayThreads {
  readonly #options: DayThreadsOptions;
  readonly #farm: DayFarm;
  readonly #heads = new Map<string, Head>();
  /** The newest head of each group the record knows, from before a restart. */
  readonly #recorded = new Map<string, Recorded>();
  /** The head of an earlier day still pinned in a group, to unpin once today's is pinned. */
  readonly #earlier = new Map<string, number>();
  /** The groups and dates whose pinned message was looked at already, as `address|date`. */
  readonly #looked = new Set<string>();
  readonly #timers = new Map<string, ReturnType<typeof setTimeout>>();
  #poller: ReturnType<typeof setInterval> | null = null;
  #running: Promise<void> | null = null;
  #again = false;
  #stopped = false;

  constructor(options: DayThreadsOptions) {
    this.#options = options;
    this.#farm = new DayFarm({
      client: options.client,
      links: options.links,
      clock: options.clock,
    });
  }

  /** Remembers the heads sent before a restart, from the record of sent messages. */
  restore(recorded: readonly RecordedMessage[]): void {
    for (const message of recorded) {
      if (!isHead(message)) continue;
      const messageId = Number(message.ref);
      if (!Number.isSafeInteger(messageId)) continue;
      const known = this.#recorded.get(message.address);
      if (known === undefined || Date.parse(known.sentAt) < Date.parse(message.sentAt)) {
        this.#recorded.set(message.address, { messageId, sentAt: message.sentAt });
      }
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

  /** The message id of the group's head today, which replies quote; null while none is open. */
  headOf(address: string): number | null {
    return this.#heads.get(address)?.messageId ?? null;
  }

  /** The visit the group's head message shows as next today, as an instant; null without one. */
  nextVisitAt(address: string): string | null {
    return this.#heads.get(address)?.next ?? null;
  }

  /**
   * Who works today at the group's locations, or at `locationId` alone, with their Telegram id
   * where their private chat is linked; null when presence cannot be read.
   */
  peopleToday(
    space: ChannelLink,
    locationId: string | null = null,
  ): Promise<{ people: DayPerson[]; actors: ReadonlyMap<string, string> } | null> {
    return this.#farm.peopleToday(space, locationId);
  }

  /** Opens and brings up to date the head message of every group with a day thread. */
  async poll(): Promise<void> {
    const groups = (await this.#options.links.all()).filter(keepsDayThread);
    for (const address of this.#heads.keys()) {
      if (!groups.some((group) => group.address === address)) this.#heads.delete(address);
    }
    if (groups.length === 0) return;
    const now = this.#options.clock.now();
    const farm = await this.#farm.read();
    for (const group of groups) {
      try {
        await this.#group(group, farm, now);
      } catch (error) {
        this.#options.onError?.(error);
      }
    }
  }

  async #group(group: ChannelLink, farm: FarmNow, now: Date): Promise<void> {
    const date = localDate(now, group.timeZone);
    let head = this.#heads.get(group.address);
    const before = head;
    if (head?.date !== date) {
      const found = await this.#found(group, date);
      if (found === null) {
        const snapshot = await this.#farm.snapshot(group, date, farm, []);
        if (!dayThreadOpens(group, snapshot, now)) {
          if (before?.messageId != null) this.#earlier.set(group.address, before.messageId);
          this.#heads.delete(group.address);
          return;
        }
      }
      head = found ?? {
        date,
        messageId: null,
        shown: null,
        editedAt: Number.NEGATIVE_INFINITY,
        past: [],
        next: null,
      };
      this.#heads.set(group.address, head);
    }
    const snapshot = await this.#farm.snapshot(group, date, farm, head.past);
    const next = nextVisit(snapshot)?.at ?? null;
    if (head.next !== null && head.next !== next && Date.parse(head.next) <= now.getTime()) {
      if (!head.past.includes(head.next)) head.past.push(head.next);
    }
    head.next = next;
    const message = headMessage(snapshot, now);
    const shown = JSON.stringify(message);
    if (head.messageId === null) {
      const replaced = before?.messageId ?? this.#earlier.get(group.address) ?? null;
      this.#earlier.delete(group.address);
      await this.#send(group, head, message, replaced);
      head.shown = shown;
      head.editedAt = now.getTime();
      return;
    }
    if (head.shown === shown) return;
    const waitMs = head.editedAt + group.groupS * 1000 - now.getTime();
    if (waitMs > 0) {
      this.#later(group.address, waitMs);
      return;
    }
    try {
      await this.#options.api.editMessageText(group.address, head.messageId, message.text, {
        entities: message.entities,
        reply_markup: keyboard(message),
      });
      this.#options.record?.edited(group.address, head.messageId);
    } catch (error) {
      if (cannotEdit(error)) {
        // Someone deleted it: the group gets a new one, pinned in its place.
        await this.#send(group, head, message, head.messageId);
      } else if (!(error instanceof GrammyError && NOT_MODIFIED.test(error.description))) {
        throw error;
      }
    }
    head.shown = shown;
    head.editedAt = now.getTime();
  }

  /**
   * The head of the date as a run before this one left it: the record's, else the bot's own
   * message pinned in the group that day. What it showed is read back from the pinned message. A
   * head of an earlier day is kept to unpin. Null when there is none; the pinned message is looked
   * at once a group and date.
   */
  async #found(group: ChannelLink, date: string): Promise<Head | null> {
    const recorded = this.#recorded.get(group.address);
    this.#recorded.delete(group.address);
    const recordedDate =
      recorded === undefined ? null : localDate(new Date(recorded.sentAt), group.timeZone);
    if (recorded !== undefined && recordedDate !== null && recordedDate < date) {
      this.#earlier.set(group.address, recorded.messageId);
    }
    const known = recordedDate === date ? (recorded?.messageId ?? null) : null;
    const look = `${group.address}|${date}`;
    if (known === null && this.#looked.has(look)) return null;
    this.#looked.add(look);
    const pinned = await this.#pinned(group);
    const own = pinned !== null && pinned.from?.id === this.#options.botId() ? pinned : null;
    const ownDate = own === null ? null : localDate(new Date(own.date * 1000), group.timeZone);
    if (own !== null && ownDate !== null && ownDate < date && known === null) {
      this.#earlier.set(group.address, own.message_id);
    }
    const messageId = known ?? (ownDate === date ? (own?.message_id ?? null) : null);
    if (messageId === null) return null;
    const head: Head = {
      date,
      messageId,
      shown: null,
      editedAt: Number.NEGATIVE_INFINITY,
      past: [],
      next: null,
    };
    if (pinned?.message_id === messageId) {
      const times = shownTimes(pinned);
      const instant = (time: string) => localToInstant(date, time, group.timeZone).toISOString();
      head.past = times.struck.map(instant);
      head.next = times.next === null ? null : instant(times.next);
    }
    return head;
  }

  /** The group's pinned message, or null when it has none or the chat cannot be read. */
  async #pinned(group: ChannelLink) {
    try {
      const chat = await this.#options.api.getChat(group.address);
      return chat.pinned_message ?? null;
    } catch (error) {
      this.#options.onError?.(error);
      return null;
    }
  }

  /**
   * Posts the head without a sound, records it, pins it without a sound and unpins `replaced`, the
   * head it takes the place of. A group where the bot may not pin keeps the head unpinned.
   */
  async #send(
    group: ChannelLink,
    head: Head,
    message: HeadMessage,
    replaced: number | null,
  ): Promise<void> {
    const sent = await this.#options.api.sendMessage(group.address, message.text, {
      entities: message.entities,
      reply_markup: keyboard(message),
      disable_notification: true,
    });
    head.messageId = sent.message_id;
    this.#options.record?.sent(group.address, sent.message_id, {
      shelf: 'visit',
      state: null,
      rang: false,
      locationId: group.settings?.locationId ?? null,
    });
    const pinned = await this.#options.api
      .pinChatMessage(group.address, sent.message_id, { disable_notification: true })
      .then(
        () => true,
        (error: unknown) => {
          if (!mayNotPin(error)) this.#options.onError?.(error);
          return false;
        },
      );
    if (!pinned || replaced === null || replaced === sent.message_id) return;
    await this.#options.api.unpinChatMessage(group.address, replaced).catch((error: unknown) => {
      if (!mayNotPin(error) && !cannotEdit(error)) this.#options.onError?.(error);
    });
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

/** Whether a recorded message is a day thread's head: a group's visit message without a state. */
/** Whether a recorded message is the head of a group's day: a visit message of no visit in a group. */
export function isHead(message: RecordedMessage): boolean {
  return (
    message.chatKind === 'group' &&
    message.shelf === 'visit' &&
    message.state === null &&
    message.removedAt === null
  );
}

/** The Bot API's refusals that say the bot may not pin or unpin in the chat. */
function mayNotPin(error: unknown): boolean {
  return (
    error instanceof GrammyError &&
    error.error_code === 400 &&
    /not enough rights|CHAT_ADMIN_REQUIRED|message to unpin not found/i.test(error.description)
  );
}

function keyboard(message: HeadMessage) {
  return {
    inline_keyboard: message.rows.map((row) =>
      row.map((button) => ({ text: button.text, callback_data: button.data })),
    ),
  };
}
