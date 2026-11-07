import type { FarmEvent } from './events-client.ts';
import type { LinkCache, TelegramLink } from './links.ts';
import {
  closedSuffix,
  holdText,
  isHoldKind,
  type Language,
  notificationLine,
  text,
} from './messages.ts';

export interface NotifierOptions {
  links: LinkCache;
  /** Sends one message to a chat and returns it; throws a Bot API error on failure. */
  send: (address: string, text: string) => Promise<{ message_id: number }>;
  /** Replaces the text of a message the bot sent, without buttons; throws a Bot API error on failure. */
  edit: (address: string, messageId: number, text: string) => Promise<unknown>;
  onError?: (error: unknown) => void;
}

/** At most this many notifications are listed in one message; the rest are counted. */
const MAX_LINES = 20;
const NOTIFICATIONS_VIEW = 'notifications.view';
/** Clearing holds are announced to everyone who clears plates, too (spec 4.2.15). */
const PRINTERS_OPERATE = 'printers.operate';
/** How long a sent message is remembered for marking: the time Telegram lets a bot edit it. */
const EDITABLE_MS = 48 * 3_600_000;

interface Pending {
  events: FarmEvent[];
  timer: ReturnType<typeof setTimeout>;
}

/** A message the bot sent, kept so its lines can be marked once their notifications close. */
interface Sent {
  address: string;
  messageId: number;
  sentAt: number;
  /** The reasons of the notifications in it that closed, by notification id. */
  closed: Map<string, string>;
  /** Writes the message again with the closed lines marked. */
  render: (closed: ReadonlyMap<string, string>) => string;
  /** What the chat shows now. */
  text: string;
  /** The edit in flight; one at a time, so the last edit carries every mark. */
  editing: Promise<void> | null;
  /** A line closed since the edit in flight rendered the message. */
  dirty: boolean;
}

function canReceive(link: TelegramLink | null): link is TelegramLink {
  return link?.permissions.includes(NOTIFICATIONS_VIEW) === true;
}

/**
 * Whether the notification is for this chat (H10): a private chat of one of its recipients, or of
 * anyone when it names nobody, unless it stays out of private chats; a group chat when it goes to
 * the group chats.
 */
function addressedTo(event: FarmEvent, link: TelegramLink): boolean {
  if (link.chatKind === 'group') return event.toGroupChats ?? true;
  if (event.toPrivateChats === false) return false;
  const recipients = event.recipientIds ?? null;
  return recipients === null || recipients.includes(link.userId);
}

function canReceiveHold(link: TelegramLink): boolean {
  return [NOTIFICATIONS_VIEW, PRINTERS_OPERATE].some((name) => link.permissions.includes(name));
}

function retryAfterS(error: unknown): number | null {
  const candidate = error as { error_code?: number; parameters?: { retry_after?: number } };
  return candidate?.error_code === 429 ? (candidate.parameters?.retry_after ?? 1) : null;
}

/**
 * Delivers notifications to linked chats (spec 4.8.5). Notifications for one chat are collected for
 * the chat's grouping window (its user's `notificationGroupS` in a private chat, the farm's in a
 * group) and sent as one message in the link's language. When a notification closes (notification
 * cleanup spec 1.4), its line leaves the messages still collected, and a message left empty is not
 * sent; a chat whose `closedMessages` is `mark` gets the messages already sent edited, the closed
 * line ending in "✓" and why. Sent messages are remembered in memory for the 48 hours Telegram lets
 * a bot edit them, so after a restart earlier ones are left as they are.
 * Permissions are checked when a notification arrives and again right before sending, so a user who
 * loses `notifications.view` stops getting messages. A clearing hold is announced at once, outside
 * the window, to every chat the hold is addressed to (those it names, else all) whose user has
 * `notifications.view` or `printers.operate`, with times in the link's time zone (spec 4.2.15). A
 * chat that fails (blocked bot, rate limit) never holds up the others.
 */
export class Notifier {
  readonly #options: NotifierOptions;
  readonly #pending = new Map<string, Pending>();
  readonly #sending = new Set<Promise<void>>();
  readonly #announcing = new Map<string, Promise<void>>();
  /** The messages sent with each notification in them, by notification id. */
  readonly #sent = new Map<string, Sent[]>();
  /**
   * Recent closings, by notification id, so one that closes while its notification is being
   * queued or sent still counts.
   */
  readonly #closed = new Map<string, { reason: string; at: number }>();

  constructor(options: NotifierOptions) {
    this.#options = options;
  }

  async push(event: FarmEvent): Promise<void> {
    if (isHoldKind(event.kind) && event.hold != null) {
      await this.#announceHold(event, {
        kind: event.kind,
        hold: event.hold,
        createdAt: event.createdAt,
      });
      return;
    }
    const links = await this.#options.links.all();
    // It closed while the links were read: there is nothing to tell any more.
    if (this.#closed.has(event.id)) return;
    for (const link of links) {
      if (!canReceive(link) || !addressedTo(event, link)) continue;
      const pending = this.#pending.get(link.address);
      if (pending !== undefined) {
        pending.events.push(event);
        continue;
      }
      const timer = setTimeout(() => this.#flush(link.address), link.groupS * 1000);
      this.#pending.set(link.address, { events: [event], timer });
    }
  }

  /**
   * A notification closed: its line leaves every message still collected, and the messages sent
   * with it are marked in the chats that ask for it. Closing it again does nothing.
   */
  async close(id: string, reason: string): Promise<void> {
    const now = performance.now();
    for (const [closedId, closing] of this.#closed) {
      if (now - closing.at > EDITABLE_MS) this.#closed.delete(closedId);
    }
    if (this.#closed.has(id)) return;
    this.#closed.set(id, { reason, at: now });
    for (const [address, pending] of this.#pending) {
      pending.events = pending.events.filter((event) => event.id !== id);
      if (pending.events.length > 0) continue;
      clearTimeout(pending.timer);
      this.#pending.delete(address);
    }
    const sent = this.#sent.get(id) ?? [];
    this.#sent.delete(id);
    await Promise.all(
      sent.map((message) => {
        message.closed.set(id, reason);
        return this.#mark(message);
      }),
    );
  }

  /**
   * Brings the marks of a sent message up to date, in a chat that asks for marks. Edits of one
   * message go one at a time, and a line that closes meanwhile is marked by one more edit, so the
   * last edit carries every mark. Resolves when the message is current.
   */
  #mark(message: Sent): Promise<void> {
    message.dirty = true;
    if (message.editing !== null) return message.editing;
    const editing = (async () => {
      try {
        while (message.dirty) {
          message.dirty = false;
          await this.#editOnce(message).catch((error: unknown) => this.#options.onError?.(error));
        }
      } finally {
        message.editing = null;
      }
    })();
    message.editing = editing;
    this.#sending.add(editing);
    void editing.finally(() => this.#sending.delete(editing));
    return editing;
  }

  async #editOnce(message: Sent): Promise<void> {
    const link = await this.#options.links.get(message.address);
    if (link?.closedMessages !== 'mark') return;
    const marked = message.render(message.closed);
    // Telegram refuses an edit that changes nothing, as for a line hidden behind "and N more".
    if (marked === message.text) return;
    await this.#retrying(() => this.#options.edit(message.address, message.messageId, marked));
    message.text = marked;
  }

  /** Sends everything still collected and waits for messages in flight. */
  async stop(): Promise<void> {
    for (const [address, pending] of this.#pending) {
      clearTimeout(pending.timer);
      this.#flush(address);
    }
    await Promise.all(this.#sending);
  }

  #flush(address: string): void {
    const pending = this.#pending.get(address);
    if (pending === undefined) return;
    this.#pending.delete(address);
    const sending = this.#deliver(address, pending.events).catch((error: unknown) =>
      this.#options.onError?.(error),
    );
    this.#sending.add(sending);
    void sending.finally(() => this.#sending.delete(sending));
  }

  async #announceHold(event: FarmEvent, message: Parameters<typeof holdText>[2]): Promise<void> {
    for (const link of await this.#options.links.all()) {
      if (!canReceiveHold(link) || !addressedTo(event, link)) continue;
      const text = holdText(link.language, link.timeZone, message);
      const render = (closed: ReadonlyMap<string, string>) => {
        const reason = closed.get(event.id);
        return reason === undefined ? text : `${text} ${closedSuffix(link.language, reason)}`;
      };
      // Announcements to one chat go out in order: set, then changed, then ended.
      const previous = this.#announcing.get(link.address) ?? Promise.resolve();
      const sending = previous
        .then(() => this.#sendRemembered(link.address, [event], render))
        .catch((error: unknown) => this.#options.onError?.(error));
      this.#announcing.set(link.address, sending);
      this.#sending.add(sending);
      void sending.finally(() => {
        this.#sending.delete(sending);
        if (this.#announcing.get(link.address) === sending) this.#announcing.delete(link.address);
      });
    }
  }

  async #deliver(address: string, events: FarmEvent[]): Promise<void> {
    const link = await this.#options.links.get(address);
    if (!canReceive(link)) return;
    await this.#sendRemembered(address, events, (closed) =>
      this.#render(link.language, events, closed),
    );
  }

  /** Sends a message about `events` and remembers it under each of them, for marking later. */
  async #sendRemembered(
    address: string,
    events: FarmEvent[],
    render: Sent['render'],
  ): Promise<void> {
    const text = render(new Map());
    const { message_id: messageId } = await this.#send(address, text);
    const now = performance.now();
    for (const [id, sent] of this.#sent) {
      const fresh = sent.filter((message) => now - message.sentAt < EDITABLE_MS);
      if (fresh.length === 0) this.#sent.delete(id);
      else this.#sent.set(id, fresh);
    }
    const message: Sent = {
      address,
      messageId,
      sentAt: now,
      closed: new Map(),
      render,
      text,
      editing: null,
      dirty: false,
    };
    for (const event of events) {
      // It closed while the message was on its way: mark it at once rather than remember it.
      const closing = this.#closed.get(event.id);
      if (closing === undefined) {
        this.#sent.set(event.id, [...(this.#sent.get(event.id) ?? []), message]);
      } else {
        message.closed.set(event.id, closing.reason);
      }
    }
    if (message.closed.size > 0) await this.#mark(message);
  }

  /** Sends one message, waiting out a rate limit once. */
  #send(address: string, message: string): Promise<{ message_id: number }> {
    return this.#retrying(() => this.#options.send(address, message));
  }

  /** Makes one Bot API call, waiting out a rate limit once. */
  async #retrying<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      const waitS = retryAfterS(error);
      if (waitS === null) throw error;
      await new Promise((resolve) => setTimeout(resolve, waitS * 1000));
      return await call();
    }
  }

  #render(
    language: Language,
    events: FarmEvent[],
    closed: ReadonlyMap<string, string> = new Map(),
  ): string {
    const lines = events.slice(0, MAX_LINES).map((event) => {
      const line = notificationLine(
        language,
        event.kind,
        event.printerName,
        event.reason ?? null,
        event.bed ?? null,
        event.upload ?? null,
      );
      const reason = closed.get(event.id);
      return reason === undefined ? line : `${line} ${closedSuffix(language, reason)}`;
    });
    if (events.length === 1) return lines[0] ?? '';
    const more = events.length - MAX_LINES;
    return [
      text(language).group(events.length),
      ...lines,
      ...(more > 0 ? [text(language).more(more)] : []),
    ].join('\n');
  }
}
