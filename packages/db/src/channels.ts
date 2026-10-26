import type { Kysely } from 'kysely';
import type { Database } from './database.ts';

export const CHAT_KINDS = ['private', 'group'] as const;
/** A chat with one person, or a group of people (spec 4.8.4a). */
export type ChatKind = (typeof CHAT_KINDS)[number];

export interface ChannelLink {
  channel: string;
  address: string;
  userId: string;
  username: string;
  locale: string | null;
  chatKind: ChatKind;
  createdAt: Date;
}

/** What the channel reports about the chat when it is linked. */
export interface ChatDetails {
  /** Language code the chat reported; null or left out when unknown. */
  locale?: string | null;
  /** `private` when left out. */
  chatKind?: ChatKind;
}

const LINK_COLUMNS = [
  'channel',
  'address',
  'user_id',
  'users.username',
  'locale',
  'chat_kind',
  'channel_links.created_at',
] as const;

function toLink(row: {
  channel: string;
  address: string;
  user_id: string;
  username: string;
  locale: string | null;
  chat_kind: string;
  created_at: Date;
}): ChannelLink {
  return {
    channel: row.channel,
    address: row.address,
    userId: row.user_id,
    username: row.username,
    locale: row.locale,
    chatKind: row.chat_kind === 'group' ? 'group' : 'private',
    createdAt: row.created_at,
  };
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
    details: ChatDetails = {},
  ): Promise<{ userId: string } | null> {
    const locale = details.locale ?? null;
    const chatKind = details.chatKind ?? 'private';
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
        .values({
          channel,
          address,
          user_id: code.user_id,
          locale,
          chat_kind: chatKind,
          created_at: now,
        })
        .onConflict((oc) =>
          oc
            .columns(['channel', 'address'])
            .doUpdateSet({ user_id: code.user_id, locale, chat_kind: chatKind, created_at: now }),
        )
        .execute();
      return { userId: code.user_id };
    });
  }

  async listLinks(channel: string): Promise<ChannelLink[]> {
    const rows = await this.#db
      .selectFrom('channel_links')
      .innerJoin('users', 'users.id', 'channel_links.user_id')
      .select(LINK_COLUMNS)
      .where('channel', '=', channel)
      .orderBy('address')
      .execute();
    return rows.map(toLink);
  }

  async listLinksForUser(userId: string): Promise<ChannelLink[]> {
    const rows = await this.#db
      .selectFrom('channel_links')
      .innerJoin('users', 'users.id', 'channel_links.user_id')
      .select(LINK_COLUMNS)
      .where('user_id', '=', userId)
      .orderBy(['channel', 'address'])
      .execute();
    return rows.map(toLink);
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
