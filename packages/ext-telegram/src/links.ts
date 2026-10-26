import type { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import { type Language, languageOf } from './messages.ts';

type Client = ReturnType<typeof createPlasticBarrelClient>;

export interface TelegramLink {
  address: string;
  userId: string;
  username: string;
  permissions: string[];
  /** Telegram language code of the chat when it was linked. Message texts follow `language`. */
  locale: string | null;
  chatKind: 'private' | 'group';
  /** What to write in: the user's language in a private chat, the farm's in a group (spec 4.8.4a). */
  language: Language;
  /** The time zone to write times in, by the same rule as `language`. */
  timeZone: string;
}

/**
 * Linked Telegram chats with each user's current permissions and language, and the farm's group
 * window, fetched from the core and cached briefly. Everything is re-read at least every `ttlMs`, so
 * a user who loses a permission stops getting messages and a changed setting applies without a bot
 * restart.
 */
export class LinkCache {
  readonly #client: Client;
  readonly #ttlMs: number;
  #links: TelegramLink[] = [];
  #groupS = 0;
  #fetchedAt = Number.NEGATIVE_INFINITY;

  constructor(client: Client, ttlMs: number) {
    this.#client = client;
    this.#ttlMs = ttlMs;
  }

  invalidate(): void {
    this.#fetchedAt = Number.NEGATIVE_INFINITY;
  }

  async all(): Promise<TelegramLink[]> {
    await this.#refresh();
    return this.#links;
  }

  /** How long a chat collects notifications into one message, in seconds (farm setting). */
  async groupS(): Promise<number> {
    await this.#refresh();
    return this.#groupS;
  }

  async #refresh(): Promise<void> {
    if (performance.now() - this.#fetchedAt <= this.#ttlMs) return;
    const [links, settings] = await Promise.all([
      this.#client.GET('/api/channel-links', { params: { query: { channel: 'telegram' } } }),
      this.#client.GET('/api/settings'),
    ]);
    if (links.data === undefined) throw new Error('Could not load channel links');
    if (settings.data === undefined) throw new Error('Could not load settings');
    this.#links = links.data.map((link) => ({
      address: link.address,
      userId: link.userId,
      username: link.username,
      permissions: link.permissions,
      locale: link.locale,
      chatKind: link.chatKind,
      language: languageOf(link.language),
      timeZone: link.timeZone,
    }));
    this.#groupS = settings.data.farm.telegramGroupS;
    this.#fetchedAt = performance.now();
  }

  async get(address: string): Promise<TelegramLink | null> {
    return (await this.all()).find((link) => link.address === address) ?? null;
  }
}
