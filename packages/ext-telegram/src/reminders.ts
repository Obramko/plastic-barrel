import type { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import type { LinkCache } from './links.ts';
import { languageOf, text } from './messages.ts';

type Client = ReturnType<typeof createPlasticBarrelClient>;

export interface VisitRemindersOptions {
  client: Client;
  links: LinkCache;
  /** Sends one message to a chat; throws a Bot API error on failure. */
  send: (address: string, text: string) => Promise<unknown>;
  /** How often the core is asked for due reminders; a reminder goes out at most this late. */
  pollMs?: number;
  onError?: (error: unknown) => void;
}

/** What a chat was last reminded of. */
interface Sent {
  shouldGoMinute: number;
  printerIds: Set<string>;
}

const NOTIFICATIONS_VIEW = 'notifications.view';

/**
 * Reminds linked chats when it is time to go to the farm (spec 4.8.6). The core works out which
 * visits are due for which chat, with the chat's settings (`GET /api/channel-links/visit-reminders`);
 * this asks every `pollMs` and sends each reminder once. A reminder with the same should-go minute
 * and any of the same printers as the last one sent to that chat is the same visit, so printers that
 * join it later send nothing more. What is already due at the first poll counts as sent, so a restart
 * does not repeat it. Only chats whose user may see notifications get reminders.
 */
export class VisitReminders {
  readonly #options: VisitRemindersOptions;
  readonly #sent = new Map<string, Sent>();
  #primed = false;
  #timer: ReturnType<typeof setInterval> | null = null;
  #polling: Promise<void> | null = null;

  constructor(options: VisitRemindersOptions) {
    this.#options = options;
  }

  /** Polls once now, remembering what is already due, and then every `pollMs`. */
  async start(): Promise<void> {
    await this.#pollSafely();
    this.#timer = setInterval(() => void this.#pollSafely(), this.#options.pollMs ?? 30_000);
  }

  async stop(): Promise<void> {
    if (this.#timer !== null) clearInterval(this.#timer);
    this.#timer = null;
    await this.#polling;
  }

  /** Asks for the reminders due now and sends those not sent yet. */
  async poll(): Promise<void> {
    const { data } = await this.#options.client.GET('/api/channel-links/visit-reminders', {
      params: { query: { channel: 'telegram' } },
    });
    if (data === undefined) throw new Error('Could not read visit reminders');
    const primed = this.#primed;
    this.#primed = true;
    for (const reminder of data) {
      const { address, visit } = reminder;
      if (visit.shouldGoAt === null) continue;
      const shouldGoMinute = Math.floor(Date.parse(visit.shouldGoAt) / 60_000);
      const printerIds = new Set(visit.printers.map((printer) => printer.id));
      const last = this.#sent.get(address);
      const same =
        last !== undefined &&
        last.shouldGoMinute === shouldGoMinute &&
        [...printerIds].some((id) => last.printerIds.has(id));
      this.#sent.set(address, { shouldGoMinute, printerIds });
      if (same || !primed) continue;
      const link = await this.#options.links.get(address);
      if (link === null || !link.permissions.includes(NOTIFICATIONS_VIEW)) continue;
      const message = text(languageOf(reminder.language)).visitReminder(
        visit.printers.map((printer) => printer.name),
      );
      try {
        await this.#options.send(address, message);
      } catch (error) {
        this.#options.onError?.(error);
      }
    }
  }

  async #pollSafely(): Promise<void> {
    if (this.#polling !== null) return;
    this.#polling = this.poll()
      .catch((error: unknown) => this.#options.onError?.(error))
      .finally(() => {
        this.#polling = null;
      });
    await this.#polling;
  }
}
