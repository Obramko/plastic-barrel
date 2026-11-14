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

/** One report of the bot account a channel extension speaks as. */
export interface BotReport {
  username: string;
  /** The API token's name, or the user's name for a signed-in session. */
  reportedBy: string;
  reportedAt: Date;
}

/**
 * The bot account a channel extension speaks as (spec 4.8.4b): the username in use, and a different
 * one reported later that waits for an admin, if any.
 */
export interface ChannelBot extends BotReport {
  pending: BotReport | null;
}

/**
 * What a report did: `stored` as the first username, `unchanged` because it is the username in use,
 * or `pending` because it differs and waits for an admin.
 */
export type BotReportOutcome = 'stored' | 'unchanged' | 'pending';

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

  /** How many group chats are linked, over every channel. */
  async groupChatCount(): Promise<number> {
    const row = await this.#db
      .selectFrom('channel_links')
      .select((eb) => eb.fn.countAll<string>().as('count'))
      .where('chat_kind', '=', 'group')
      .executeTakeFirstOrThrow();
    return Number(row.count);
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

  /** The channel's bot with its pending change, or null before any report. */
  async bot(channel: string): Promise<ChannelBot | null> {
    const row = await this.#db
      .selectFrom('channel_bots')
      .selectAll()
      .where('channel', '=', channel)
      .executeTakeFirst();
    if (row === undefined) return null;
    const pending =
      row.pending_username === null ||
      row.pending_reported_by === null ||
      row.pending_reported_at === null
        ? null
        : {
            username: row.pending_username,
            reportedBy: row.pending_reported_by,
            reportedAt: row.pending_reported_at,
          };
    return {
      username: row.username,
      reportedBy: row.reported_by,
      reportedAt: row.reported_at,
      pending,
    };
  }

  /**
   * Records a report. The first one is stored; the username in use again changes nothing; a
   * different one becomes the pending change, replacing an earlier pending one.
   */
  async reportBot(channel: string, report: BotReport): Promise<BotReportOutcome> {
    const stored = await this.#db
      .insertInto('channel_bots')
      .values({
        channel,
        username: report.username,
        reported_by: report.reportedBy,
        reported_at: report.reportedAt,
      })
      .onConflict((oc) => oc.column('channel').doNothing())
      .returning('channel')
      .executeTakeFirst();
    if (stored !== undefined) return 'stored';
    const pending = await this.#db
      .updateTable('channel_bots')
      .set({
        pending_username: report.username,
        pending_reported_by: report.reportedBy,
        pending_reported_at: report.reportedAt,
      })
      .where('channel', '=', channel)
      .where('username', '<>', report.username)
      .returning('channel')
      .executeTakeFirst();
    return pending === undefined ? 'unchanged' : 'pending';
  }

  /**
   * Makes the pending username the one in use. `username` must match the pending one, so an admin
   * never accepts a change that was replaced after they looked; false when it does not.
   */
  async acceptPendingBot(channel: string, username: string): Promise<boolean> {
    const accepted = await this.#db
      .updateTable('channel_bots')
      .set((eb) => ({
        username,
        reported_by: eb.fn.coalesce('pending_reported_by', 'reported_by'),
        reported_at: eb.fn.coalesce('pending_reported_at', 'reported_at'),
        pending_username: null,
        pending_reported_by: null,
        pending_reported_at: null,
      }))
      .where('channel', '=', channel)
      .where('pending_username', '=', username)
      .returning('channel')
      .executeTakeFirst();
    return accepted !== undefined;
  }

  /** Drops the pending change and keeps the username in use. */
  async dismissPendingBot(channel: string): Promise<void> {
    await this.#db
      .updateTable('channel_bots')
      .set({ pending_username: null, pending_reported_by: null, pending_reported_at: null })
      .where('channel', '=', channel)
      .execute();
  }

  /** Forgets the bot; the next report is stored as the first. */
  async deleteBot(channel: string): Promise<void> {
    await this.#db.deleteFrom('channel_bots').where('channel', '=', channel).execute();
  }
}
