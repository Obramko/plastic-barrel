import type { FarmEvent } from './events-client.ts';
import type { LinkCache, TelegramLink } from './links.ts';
import { type Language, notificationLine, text } from './messages.ts';

export interface NotifierOptions {
  links: LinkCache;
  /** Sends one message to a chat; throws a Bot API error on failure. */
  send: (address: string, text: string) => Promise<unknown>;
  onError?: (error: unknown) => void;
}

/** At most this many notifications are listed in one message; the rest are counted. */
const MAX_LINES = 20;
const NOTIFICATIONS_VIEW = 'notifications.view';

interface Pending {
  events: FarmEvent[];
  timer: ReturnType<typeof setTimeout>;
}

function canReceive(link: TelegramLink | null): link is TelegramLink {
  return link?.permissions.includes(NOTIFICATIONS_VIEW) === true;
}

function retryAfterS(error: unknown): number | null {
  const candidate = error as { error_code?: number; parameters?: { retry_after?: number } };
  return candidate?.error_code === 429 ? (candidate.parameters?.retry_after ?? 1) : null;
}

/**
 * Delivers notifications to linked chats (spec 4.8.5). Notifications for one chat are collected for
 * the farm's group window (setting `telegramGroupS`) and sent as one message in the link's language. Permissions are checked when a notification arrives and again
 * right before sending, so a user who loses `notifications.view` stops getting messages. A chat that
 * fails (blocked bot, rate limit) never holds up the others.
 */
export class Notifier {
  readonly #options: NotifierOptions;
  readonly #pending = new Map<string, Pending>();
  readonly #sending = new Set<Promise<void>>();

  constructor(options: NotifierOptions) {
    this.#options = options;
  }

  async push(event: FarmEvent): Promise<void> {
    const links = await this.#options.links.all();
    const groupMs = (await this.#options.links.groupS()) * 1000;
    for (const link of links) {
      if (!canReceive(link)) continue;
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

  async #deliver(address: string, events: FarmEvent[]): Promise<void> {
    const link = await this.#options.links.get(address);
    if (!canReceive(link)) return;
    const message = this.#render(link.language, events);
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
        notificationLine(language, event.kind, event.printerName, event.reason ?? null),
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
