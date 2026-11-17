import type { createPlasticBarrelClient, paths } from '@plastic-barrel/sdk';
import { type Bot, GrammyError } from 'grammy';
import type { LinkCache, TelegramLink } from './links.ts';
import { endTime, type Language, languageOf, text } from './messages.ts';
import type { ChannelRecord } from './record.ts';

type Client = ReturnType<typeof createPlasticBarrelClient>;

/** Callback data of the "I'm going" button under a reminder (spec 4.8.6a). */
export const GOING = 'on_my_way';
/** Callback data of the "Not going" button the person on the way gets. */
export const NOT_GOING = 'on_my_way_cancel';

/**
 * The callback data of a button of one location's reminder: the kind, a colon and the location id,
 * 47 and 53 bytes with a UUID, within Telegram's limit of 64. Buttons on messages from before
 * locations carry the kind alone; the core takes that for the only location.
 */
export function buttonData(kind: typeof GOING | typeof NOT_GOING, locationId: string): string {
  return `${kind}:${locationId}`;
}

/** Matches the callback data of both buttons; group 1 is `_cancel` for "Not going", group 2 the location. */
export const BUTTON_DATA = /^on_my_way(_cancel)?(?::(.+))?$/;

/** An inline button: what it says and the callback data it sends. */
export interface ReminderButton {
  text: string;
  data: string;
}

export interface VisitRemindersOptions {
  client: Client;
  links: LinkCache;
  /** Sends one message to a chat and returns its message id; throws a Bot API error on failure. */
  send: (address: string, text: string, buttons: ReminderButton[]) => Promise<number>;
  /** Replaces the text and buttons of a message sent before; throws a Bot API error on failure. */
  edit: (
    address: string,
    messageId: number,
    text: string,
    buttons: ReminderButton[],
  ) => Promise<unknown>;
  /** How often the core is asked for due reminders; a reminder goes out at most this late. */
  pollMs?: number;
  /** Where each message sent and edited is reported (notifications plan R2). */
  record?: ChannelRecord;
  onError?: (error: unknown) => void;
}

/** `send` and `edit` through a grammY bot, with the buttons as an inline keyboard. */
export function botOutbox(api: Bot['api']): Pick<VisitRemindersOptions, 'send' | 'edit'> {
  const markup = (buttons: ReminderButton[]) => ({
    reply_markup: {
      inline_keyboard: buttons.map((button) => [{ text: button.text, callback_data: button.data }]),
    },
  });
  return {
    send: async (address, message, buttons) =>
      (await api.sendMessage(address, message, markup(buttons))).message_id,
    edit: (address, messageId, message, buttons) =>
      api.editMessageText(address, messageId, message, markup(buttons)),
  };
}

/** What the core says is due for a chat: one per location, a chat may have several at once. */
type Reminder =
  paths['/api/channel-links/visit-reminders']['get']['responses'][200]['content']['application/json'][number];

/** A reminder message the bot sent and may still edit. */
interface SentMessage {
  id: number;
  /** The location's name when the farm has several, else null; the message names it. */
  location: string | null;
  names: string[];
  /** The text and buttons it shows now, so an unchanged message is not edited again. */
  shown: string;
}

/** What a chat was last reminded of, and the message that reminded it. */
interface Sent {
  address: string;
  shouldGoMinute: number;
  printerIds: Set<string>;
  repeatedAt: string | null;
  message: SentMessage | null;
}

const NOTIFICATIONS_VIEW = 'notifications.view';
const PRINTERS_OPERATE = 'printers.operate';

interface View {
  text: string;
  buttons: ReminderButton[];
}

const showKey = (view: View) => JSON.stringify(view);

/** Bot API refusals that say a message will never be editable again. */
const NOT_EDITABLE = /message to edit not found|message can't be edited|message_id_invalid/i;

export function cannotEdit(error: unknown): boolean {
  return (
    error instanceof GrammyError && error.error_code === 400 && NOT_EDITABLE.test(error.description)
  );
}

/** The location a reminder names: only when the farm has several, so one location reads as ever. */
function locationName(reminder: Reminder): string | null {
  return reminder.severalLocations ? reminder.location.name : null;
}

/**
 * What a reminder says in a chat now (spec 4.8.6a). Nobody on the way: the reminder and an "I'm
 * going" button, in a group and for a person who may clear plates. The person on the way sees that
 * they are, with a "Not going" button; everyone else sees who is coming and no button. A reminder
 * no longer due (`reminder` null) keeps its text and loses its buttons.
 */
function viewOf(
  names: string[],
  location: string | null,
  language: Language,
  link: TelegramLink,
  reminder: Reminder | null,
): View {
  const texts = text(language);
  const base = texts.visitReminder(names, location);
  if (reminder === null) return { text: base, buttons: [] };
  const way = reminder.onMyWay;
  const locationId = reminder.location.id;
  if (way === null) {
    const canAnswer = link.chatKind === 'group' || link.permissions.includes(PRINTERS_OPERATE);
    const going = { text: texts.goingButton, data: buttonData(GOING, locationId) };
    return { text: base, buttons: canAnswer ? [going] : [] };
  }
  const time = (at: string) => endTime(language, link.timeZone, at, way.since);
  if (!reminder.quiet) {
    return {
      text: `${base}\n\n${texts.youAreOnYourWay(time(way.until))}`,
      buttons: [{ text: texts.notGoingButton, data: buttonData(NOT_GOING, locationId) }],
    };
  }
  return { text: `${base}\n\n${texts.onTheWay(way.username, time(way.since))}`, buttons: [] };
}

/**
 * Reminds linked chats when it is time to go to the farm (spec 4.8.6). The core works out which
 * visits are due for which chat, with the chat's settings (`GET /api/channel-links/visit-reminders`);
 * this asks every `pollMs` and sends each reminder once. A chat gets one reminder per location, each
 * remembered, edited and replaced on its own; the text names the location only when the farm has
 * several. A reminder with the same should-go minute, any of the same printers and the same
 * `repeatedAt` as the last one sent to that chat for that location is the same visit, so printers that join it later send nothing more; the reminder sent is edited to name them. What is already due at the first poll
 * counts as sent, so a restart does not repeat it. Only chats whose user may see notifications get
 * reminders.
 *
 * The reminder carries an "I'm going" button (spec 4.8.6a). While someone is on the way, a chat the
 * core marks `quiet` gets no new reminder, and every poll edits the reminders sent so far to say who
 * is coming; a new reminder or one no longer due loses its buttons. A quiet chat also gets one new
 * message per answer saying who is on the way and that it need not go, since an edit rings no
 * phone. Message ids are kept in memory only, so after a restart older reminders are not edited.
 */
export class VisitReminders {
  readonly #options: VisitRemindersOptions;
  readonly #sent = new Map<string, Sent>();
  /** When the answer each chat and location was last told of began, by the key of `#sent`. */
  readonly #toldWays = new Map<string, string>();
  #primed = false;
  #timer: ReturnType<typeof setInterval> | null = null;
  #running: Promise<void> | null = null;
  #again = false;

  constructor(options: VisitRemindersOptions) {
    this.#options = options;
  }

  /** Polls once now, remembering what is already due, and then every `pollMs`. */
  async start(): Promise<void> {
    await this.refresh();
    this.#timer = setInterval(() => void this.refresh(), this.#options.pollMs ?? 30_000);
  }

  async stop(): Promise<void> {
    if (this.#timer !== null) clearInterval(this.#timer);
    this.#timer = null;
    await this.#running;
  }

  /**
   * Polls now, or once more right after the poll in progress, and resolves when that poll is done;
   * errors go to `onError`. Call it when someone may have said they are on the way.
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
      } while (this.#again);
    })().finally(() => {
      this.#running = null;
    });
    return this.#running;
  }

  /** Asks for the reminders due now, sends those not sent yet and edits the ones sent before. */
  async poll(): Promise<void> {
    const { data } = await this.#options.client.GET('/api/channel-links/visit-reminders', {
      params: { query: { channel: 'telegram' } },
    });
    if (data === undefined) throw new Error('Could not read visit reminders');
    const primed = this.#primed;
    this.#primed = true;
    const due = new Set<string>();
    for (const reminder of data) {
      const { address, visit } = reminder;
      if (visit.shouldGoAt === null) continue;
      const key = `${address}|${reminder.location.id}`;
      due.add(key);
      const link = await this.#options.links.get(address);
      // A chat with notifications off gets no new reminder, and the one it has stays as it is.
      if (link !== null && !link.notify) continue;
      const shouldGoMinute = Math.floor(Date.parse(visit.shouldGoAt) / 60_000);
      const printerIds = new Set(visit.printers.map((printer) => printer.id));
      const last = this.#sent.get(key);
      const same =
        last !== undefined &&
        last.shouldGoMinute === shouldGoMinute &&
        last.repeatedAt === reminder.repeatedAt &&
        [...printerIds].some((id) => last.printerIds.has(id));
      const entry: Sent = same
        ? last
        : {
            address,
            shouldGoMinute,
            printerIds,
            repeatedAt: reminder.repeatedAt,
            message: last?.message ?? null,
          };
      this.#sent.set(key, entry);
      if (link === null || !link.permissions.includes(NOTIFICATIONS_VIEW)) continue;
      const language = languageOf(reminder.language);
      if (!same && primed && !reminder.quiet) {
        await this.#replace(entry, link, language, reminder);
      } else if (entry.message !== null) {
        // The message the chat has stands for the visit due now, so it names its printers.
        entry.message.names = reminder.visit.printers.map((printer) => printer.name);
        entry.message.location = locationName(reminder);
        const view = viewOf(entry.message.names, entry.message.location, language, link, reminder);
        if (!(await this.#show(entry.message, link, view))) entry.message = null;
      }
      const way = reminder.onMyWay;
      if (reminder.quiet && way !== null && this.#toldWays.get(key) !== way.since) {
        this.#toldWays.set(key, way.since);
        if (primed) {
          const since = endTime(language, link.timeZone, way.since, way.since);
          const notice = text(language).onTheWayNotice(way.username, since, locationName(reminder));
          try {
            const id = await this.#options.send(link.address, notice, []);
            this.#options.record?.sent(link.address, id, {
              shelf: 'visit',
              state: 'on_the_way',
              locationId: reminder.location.id,
            });
          } catch (error) {
            this.#options.onError?.(error);
          }
        }
      }
    }
    for (const [key, entry] of this.#sent) {
      if (due.has(key) || entry.message === null) continue;
      const message = entry.message;
      entry.message = null;
      const link = await this.#options.links.get(entry.address);
      if (link !== null) {
        const view = viewOf(message.names, message.location, link.language, link, null);
        await this.#show(message, link, view);
      }
    }
  }

  /** Sends a new reminder; the one sent before keeps its text and loses its buttons. */
  async #replace(
    entry: Sent,
    link: TelegramLink,
    language: Language,
    reminder: Reminder,
  ): Promise<void> {
    const previous = entry.message;
    entry.message = null;
    if (previous !== null) {
      const view = viewOf(previous.names, previous.location, language, link, null);
      await this.#show(previous, link, view);
    }
    const names = reminder.visit.printers.map((printer) => printer.name);
    const location = locationName(reminder);
    const view = viewOf(names, location, language, link, reminder);
    try {
      const id = await this.#options.send(link.address, view.text, view.buttons);
      this.#options.record?.sent(link.address, id, {
        shelf: 'visit',
        state: 'time_to_go',
        locationId: reminder.location.id,
        printerIds: reminder.visit.printers.map((printer) => printer.id),
      });
      entry.message = { id, location, names, shown: showKey(view) };
    } catch (error) {
      this.#options.onError?.(error);
    }
  }

  /** Edits a sent reminder to show `view`, unless it already does. */
  /**
   * Edits a sent reminder to show `view`, unless it already does. Returns false when the message
   * is gone or can no longer be edited (someone deleted it, or it is too old), so it is forgotten;
   * other failures are reported and tried again on the next poll.
   */
  async #show(message: SentMessage, link: TelegramLink, view: View): Promise<boolean> {
    const shown = showKey(view);
    if (message.shown === shown) return true;
    try {
      await this.#options.edit(link.address, message.id, view.text, view.buttons);
      this.#options.record?.edited(link.address, message.id);
      message.shown = shown;
    } catch (error) {
      if (cannotEdit(error)) return false;
      this.#options.onError?.(error);
    }
    return true;
  }
}
