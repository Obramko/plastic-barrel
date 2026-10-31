import type { FarmEvent } from './events-client.ts';
import type { LinkCache, TelegramLink } from './links.ts';
import { holdText, isHoldKind, type Language, notificationLine, text } from './messages.ts';

export interface NotifierOptions {
  links: LinkCache;
  /** Sends one message to a chat; throws a Bot API error on failure. */
  send: (address: string, text: string) => Promise<unknown>;
  onError?: (error: unknown) => void;
}

/** At most this many notifications are listed in one message; the rest are counted. */
const MAX_LINES = 20;
const NOTIFICATIONS_VIEW = 'notifications.view';
/** Clearing holds are announced to everyone who clears plates, too (spec 4.2.15). */
const PRINTERS_OPERATE = 'printers.operate';

interface Pending {
  events: FarmEvent[];
  timer: ReturnType<typeof setTimeout>;
}

function canReceive(link: TelegramLink | null): link is TelegramLink {
  return link?.permissions.includes(NOTIFICATIONS_VIEW) === true;
}

/**
 * Whether the notification is for this chat (H10): a private chat of one of its recipients, or of
 * anyone when it names nobody; a group chat when it goes to the group chats.
 */
function addressedTo(event: FarmEvent, link: TelegramLink): boolean {
  if (link.chatKind === 'group') return event.toGroupChats ?? true;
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
 * the farm's group window (setting `telegramGroupS`) and sent as one message in the link's language.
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
    const groupMs = (await this.#options.links.groupS()) * 1000;
    for (const link of links) {
      if (!canReceive(link) || !addressedTo(event, link)) continue;
      const pending = this.#pending.get(link.address);
      if (pending !== undefined) {
        pending.events.push(event);
        continue;
      }
      const timer = setTimeout(() => this.#flush(link.address), groupMs);
      this.#pending.set(link.address, { events: [event], timer });
    }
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
      // Announcements to one chat go out in order: set, then changed, then ended.
      const previous = this.#announcing.get(link.address) ?? Promise.resolve();
      const sending = previous
        .then(() => this.#send(link.address, text))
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
    await this.#send(address, this.#render(link.language, events));
  }

  /** Sends one message, waiting out a rate limit once. */
  async #send(address: string, message: string): Promise<void> {
    try {
      await this.#options.send(address, message);
    } catch (error) {
      const waitS = retryAfterS(error);
      if (waitS === null) throw error;
      await new Promise((resolve) => setTimeout(resolve, waitS * 1000));
      await this.#options.send(address, message);
    }
  }

  #render(language: Language, events: FarmEvent[]): string {
    const lines = events
      .slice(0, MAX_LINES)
      .map((event) =>
        notificationLine(
          language,
          event.kind,
          event.printerName,
          event.reason ?? null,
          event.bed ?? null,
        ),
      );
    if (events.length === 1) return lines[0] ?? '';
    const more = events.length - MAX_LINES;
    return [
      text(language).group(events.length),
      ...lines,
      ...(more > 0 ? [text(language).more(more)] : []),
    ].join('\n');
  }
}
