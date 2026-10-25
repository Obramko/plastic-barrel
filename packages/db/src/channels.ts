import type { Kysely } from 'kysely';
import type { Database } from './database.ts';

export interface ChannelLink {
  channel: string;
  address: string;
  userId: string;
  username: string;
  locale: string | null;
  createdAt: Date;
}

/** Links between messaging channels (Telegram chats, spaces, …) and users (spec 4.8.4). */
export class ChannelRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  async createCode(
    userId: string,
    channel: string,
    codeHash: string,
    expiresAt: Date,
  ): Promise<void> {
    await this.#db
      .insertInto('channel_link_codes')
      .values({ code_hash: codeHash, user_id: userId, channel, expires_at: expiresAt })
      .execute();
  }

  /** Consumes the code and links the address; null for unknown, used, expired or other-channel codes. */
  async redeemCode(
    codeHash: string,
    channel: string,
    address: string,
    now: Date,
    locale: string | null = null,
  ): Promise<{ userId: string } | null> {
    return this.#db.transaction().execute(async (trx) => {
      const code = await trx
        .deleteFrom('channel_link_codes')
        .where('code_hash', '=', codeHash)
        .where('channel', '=', channel)
        .where('expires_at', '>', now)
        .returning('user_id')
        .executeTakeFirst();
      if (code === undefined) return null;
      await trx
        .insertInto('channel_links')
        .values({ channel, address, user_id: code.user_id, locale, created_at: now })
        .onConflict((oc) =>
          oc
            .columns(['channel', 'address'])
            .doUpdateSet({ user_id: code.user_id, locale, created_at: now }),
        )
        .execute();
      return { userId: code.user_id };
    });
  }

  async listLinks(channel: string): Promise<ChannelLink[]> {
    const rows = await this.#db
      .selectFrom('channel_links')
      .innerJoin('users', 'users.id', 'channel_links.user_id')
      .select([
        'channel',
        'address',
        'user_id',
        'users.username',
        'locale',
        'channel_links.created_at',
      ])
      .where('channel', '=', channel)
      .orderBy('address')
      .execute();
    return rows.map((row) => ({
      channel: row.channel,
      address: row.address,
      userId: row.user_id,
      username: row.username,
      locale: row.locale,
      createdAt: row.created_at,
    }));
  }

  async listLinksForUser(userId: string): Promise<ChannelLink[]> {
    const rows = await this.#db
      .selectFrom('channel_links')
      .innerJoin('users', 'users.id', 'channel_links.user_id')
      .select([
        'channel',
        'address',
        'user_id',
        'users.username',
        'locale',
        'channel_links.created_at',
      ])
      .where('user_id', '=', userId)
      .orderBy(['channel', 'address'])
      .execute();
    return rows.map((row) => ({
      channel: row.channel,
      address: row.address,
      userId: row.user_id,
      username: row.username,
      locale: row.locale,
      createdAt: row.created_at,
    }));
  }

  async deleteLink(channel: string, address: string): Promise<void> {
    await this.#db
      .deleteFrom('channel_links')
      .where('channel', '=', channel)
      .where('address', '=', address)
      .execute();
  }

  async deleteLinkForUser(userId: string, channel: string, address: string): Promise<void> {
    await this.#db
      .deleteFrom('channel_links')
      .where('channel', '=', channel)
      .where('address', '=', address)
      .where('user_id', '=', userId)
      .execute();
  }
}
