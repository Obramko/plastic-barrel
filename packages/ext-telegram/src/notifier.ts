import type { FarmEvent } from './events-client.ts';
import type { LinkCache, TelegramLink } from './links.ts';
import { languageOf, notificationLine, text } from './messages.ts';

export interface NotifierOptions {
  links: LinkCache;
  /** Sends one message to a chat; throws a Bot API error on failure. */
  send: (address: string, text: string) => Promise<unknown>;
  /** How long notifications for one chat are collected before they go out as one message. */
  groupMs: number;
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
 * `groupMs` and sent as one message. Permissions are checked when a notification arrives and again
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
    for (const link of await this.#options.links.all()) {
      if (!canReceive(link)) continue;
      const pending = this.#pending.get(link.address);
      if (pending !== undefined) {
        pending.events.push(event);
        continue;
      }
      const timer = setTimeout(() => this.#flush(link.address), this.#options.groupMs);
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
    const message = this.#render(languageOf(link.locale ?? undefined), events);
    try {
      await this.#options.send(address, message);
    } catch (error) {
      const waitS = retryAfterS(error);
      if (waitS === null) throw error;
      await new Promise((resolve) => setTimeout(resolve, waitS * 1000));
      await this.#options.send(address, message);
    }
  }

  #render(language: ReturnType<typeof languageOf>, events: FarmEvent[]): string {
    const lines = events
      .slice(0, MAX_LINES)
      .map((event) => notificationLine(language, event.kind, event.printerName));
    if (events.length === 1) return lines[0] ?? '';
    const more = events.length - MAX_LINES;
    return [
      text(language).group(events.length),
      ...lines,
      ...(more > 0 ? [text(language).more(more)] : []),
    ].join('\n');
  }
}
