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
  /** How long the chat collects notifications into one message, in seconds, by the same rule. */
  groupS: number;
  /** What to do with a sent message once its notification closed, by the same rule. */
  closedMessages: 'leave' | 'mark';
  /**
   * The quiet hours of the chat's user (spec 4.8.3a): the stretches of the next two days, during
   * which messages go out without a sound, and whether danger to the hardware still rings. A group
   * chat has none.
   */
  quiet: { stretches: Array<{ from: Date; to: Date }>; dangerRings: boolean };
}

/** A link's quiet hours with dates; an older server sends none, which means never quiet. */
function quietOf(link: {
  quiet?: { stretches: Array<{ from: string; to: string }>; dangerRings: boolean };
}): TelegramLink['quiet'] {
  if (link.quiet === undefined) return { stretches: [], dangerRings: true };
  return {
    stretches: link.quiet.stretches.map((stretch) => ({
      from: new Date(stretch.from),
      to: new Date(stretch.to),
    })),
    dangerRings: link.quiet.dangerRings,
  };
}

/**
 * Linked Telegram chats with each user's current permissions, language and grouping window, and the
 * farm's grouping window, fetched from the core and cached briefly. Everything is re-read at least every `ttlMs`, so
 * a user who loses a permission stops getting messages and a changed setting applies without a bot
 * restart.
 */
export class LinkCache {
  readonly #client: Client;
  readonly #ttlMs: number;
  #links: TelegramLink[] = [];
  #farmGroupS = 0;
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

  /** The farm's grouping window, in seconds, for what the farm collects as a whole, such as visits. */
  async farmGroupS(): Promise<number> {
    await this.#refresh();
    return this.#farmGroupS;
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
      groupS: link.groupS,
      closedMessages: link.closedMessages,
      quiet: quietOf(link),
    }));
    this.#farmGroupS = settings.data.farm.notificationGroupS;
    this.#fetchedAt = performance.now();
  }

  async get(address: string): Promise<TelegramLink | null> {
    return (await this.all()).find((link) => link.address === address) ?? null;
  }
}
