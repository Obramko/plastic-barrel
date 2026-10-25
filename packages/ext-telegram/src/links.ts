import type { createPlasticBarrelClient } from '@plastic-barrel/sdk';

type Client = ReturnType<typeof createPlasticBarrelClient>;

export interface TelegramLink {
  address: string;
  userId: string;
  username: string;
  permissions: string[];
  /** Telegram language code of the chat when it was linked, for message texts. */
  locale: string | null;
}

/**
 * Linked Telegram chats with each user's current permissions, fetched from the core and cached
 * briefly. Permissions are re-read at least every `ttlMs`, so a user who loses a permission stops
 * getting messages without a bot restart.
 */
export class LinkCache {
  readonly #client: Client;
  readonly #ttlMs: number;
  #links: TelegramLink[] = [];
  #fetchedAt = Number.NEGATIVE_INFINITY;

  constructor(client: Client, ttlMs: number) {
    this.#client = client;
    this.#ttlMs = ttlMs;
  }

  invalidate(): void {
    this.#fetchedAt = Number.NEGATIVE_INFINITY;
  }

  async all(): Promise<TelegramLink[]> {
    if (performance.now() - this.#fetchedAt > this.#ttlMs) {
      const { data, error } = await this.#client.GET('/api/channel-links', {
        params: { query: { channel: 'telegram' } },
      });
      if (error !== undefined || data === undefined)
        throw new Error('Could not load channel links');
      this.#links = data.map((link) => ({
        address: link.address,
        userId: link.userId,
        username: link.username,
        permissions: link.permissions,
        locale: link.locale,
      }));
      this.#fetchedAt = performance.now();
    }
    return this.#links;
  }

  async get(address: string): Promise<TelegramLink | null> {
    return (await this.all()).find((link) => link.address === address) ?? null;
  }
}
