import type { ExpressionBuilder, Kysely } from 'kysely';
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
  /** Whether new notifications, visit announcements and reminders go to the chat (Google spec 6.1). */
  notify: boolean;
  /** The person's own id in the channel, for a private chat; null for a group (Google spec 6.3). */
  actor: string | null;
  /** The chat's name as the channel reported it; null when it has none. */
  title: string | null;
  /** Settings of a group chat that only some channels use, stored as given (Google spec 6.6). */
  settings: Record<string, unknown>;
}

/** What the channel reports about the chat when it is linked. */
export interface ChatDetails {
  /** Language code the chat reported; null or left out when unknown. */
  locale?: string | null;
  /** `private` when left out. */
  chatKind?: ChatKind;
  /** The person's own id in the channel; kept for a private chat only. */
  actor?: string | null;
  /** The chat's name. */
  title?: string | null;
}

/** An offer to link a chat, which a channel extension shows as a button (Google spec 6.2). */
export interface LinkOffer {
  channel: string;
  address: string;
  chatKind: ChatKind;
  title: string | null;
  /** The id in the channel of the person who asked for the offer. */
  actor: string | null;
  expiresAt: Date;
}

/** One report of the bot account a channel extension speaks as. */
export interface BotReport {
  username: string;
  /** The API token's name, or the user's name for a signed-in session. */
  reportedBy: string;
  reportedAt: Date;
  /**
   * When the channel's service last called the extension, if the report says (Google spec 6.5). Only
   * a newer time than the one stored is kept.
   */
  lastEventAt?: Date | null;
}

/**
 * The bot account a channel extension speaks as (spec 4.8.4b): the username in use, and a different
 * one reported later that waits for an admin, if any.
 */
export interface ChannelBot extends Omit<BotReport, 'lastEventAt'> {
  pending: Omit<BotReport, 'lastEventAt'> | null;
  /** When the channel's service last called the extension; null before any report of it. */
  lastEventAt: Date | null;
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
  'notify',
  'actor',
  'title',
  'settings',
] as const;

function kindOf(value: string): ChatKind {
  return value === 'group' ? 'group' : 'private';
}

function toLink(row: {
  channel: string;
  address: string;
  user_id: string;
  username: string;
  locale: string | null;
  chat_kind: string;
  created_at: Date;
  notify: boolean;
  actor: string | null;
  title: string | null;
  settings: unknown;
}): ChannelLink {
  const settings = row.settings;
  return {
    channel: row.channel,
    address: row.address,
    userId: row.user_id,
    username: row.username,
    locale: row.locale,
    chatKind: kindOf(row.chat_kind),
    createdAt: row.created_at,
    notify: row.notify,
    actor: row.actor,
    title: row.title,
    settings:
      typeof settings === 'object' && settings !== null && !Array.isArray(settings)
        ? (settings as Record<string, unknown>)
        : {},
  };
}

/**
 * Leaves out the private chats of blocked people: they count as not linked until the block ends. A
 * group chat stays, whoever linked it (accounts spec 3.3).
 */
const inUse = (eb: ExpressionBuilder<Database, 'channel_links' | 'users'>) =>
  eb.or([eb('users.blocked_at', 'is', null), eb('channel_links.chat_kind', '=', 'group')]);

type Executor = Pick<Kysely<Database>, 'insertInto'>;

/**
 * Links the address to the user, or relinks it to them. The switch and the group settings stay as
 * they were on a relink; a group chat keeps no person's id.
 */
async function upsertLink(
  db: Executor,
  link: { channel: string; address: string; userId: string; now: Date },
  details: ChatDetails,
): Promise<void> {
  const locale = details.locale ?? null;
  const chatKind = details.chatKind ?? 'private';
  const actor = chatKind === 'private' ? (details.actor ?? null) : null;
  const title = details.title ?? null;
  await db
    .insertInto('channel_links')
    .values({
      channel: link.channel,
      address: link.address,
      user_id: link.userId,
      locale,
      chat_kind: chatKind,
      actor,
      title,
      created_at: link.now,
    })
    .onConflict((oc) =>
      oc.columns(['channel', 'address']).doUpdateSet({
        user_id: link.userId,
        locale,
        chat_kind: chatKind,
        actor,
        title,
        created_at: link.now,
      }),
    )
    .execute();
}

function toOffer(row: {
  channel: string;
  address: string;
  chat_kind: string;
  title: string | null;
  actor: string | null;
  expires_at: Date;
}): LinkOffer {
  return {
    channel: row.channel,
    address: row.address,
    chatKind: kindOf(row.chat_kind),
    title: row.title,
    actor: row.actor,
    expiresAt: row.expires_at,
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
    return this.#db.transaction().execute(async (trx) => {
      const code = await trx
        .deleteFrom('channel_link_codes')
        .where('code_hash', '=', codeHash)
        .where('channel', '=', channel)
        .where('expires_at', '>', now)
        .returning('user_id')
        .executeTakeFirst();
      if (code === undefined) return null;
      await upsertLink(trx, { channel, address, userId: code.user_id, now }, details);
      return { userId: code.user_id };
    });
  }

  /** Keeps an offer to link a chat, and forgets the offers that expired by `now`. */
  async createOffer(offer: LinkOffer & { tokenHash: string }, now: Date): Promise<void> {
    await this.#db.deleteFrom('channel_link_offers').where('expires_at', '<=', now).execute();
    await this.#db
      .insertInto('channel_link_offers')
      .values({
        token_hash: offer.tokenHash,
        channel: offer.channel,
        address: offer.address,
        chat_kind: offer.chatKind,
        title: offer.title,
        actor: offer.actor,
        expires_at: offer.expiresAt,
      })
      .execute();
  }

  /** The offer, or null for an unknown, used or expired one. */
  async offer(tokenHash: string, now: Date): Promise<LinkOffer | null> {
    const row = await this.#db
      .selectFrom('channel_link_offers')
      .selectAll()
      .where('token_hash', '=', tokenHash)
      .where('expires_at', '>', now)
      .executeTakeFirst();
    return row === undefined ? null : toOffer(row);
  }

  /**
   * Consumes the offer and links its chat to the user, as a redeemed code would; null for an unknown,
   * used or expired offer.
   */
  async acceptOffer(tokenHash: string, userId: string, now: Date): Promise<LinkOffer | null> {
    return this.#db.transaction().execute(async (trx) => {
      const row = await trx
        .deleteFrom('channel_link_offers')
        .where('token_hash', '=', tokenHash)
        .where('expires_at', '>', now)
        .returningAll()
        .executeTakeFirst();
      if (row === undefined) return null;
      const offer = toOffer(row);
      await upsertLink(
        trx,
        { channel: offer.channel, address: offer.address, userId, now },
        { chatKind: offer.chatKind, actor: offer.actor, title: offer.title },
      );
      return offer;
    });
  }

  /** The chat linked at the address, or null; also for the private chat of a blocked person. */
  async getLink(channel: string, address: string): Promise<ChannelLink | null> {
    const row = await this.#db
      .selectFrom('channel_links')
      .innerJoin('users', 'users.id', 'channel_links.user_id')
      .select(LINK_COLUMNS)
      .where('channel', '=', channel)
      .where('address', '=', address)
      .where(inUse)
      .executeTakeFirst();
    return row === undefined ? null : toLink(row);
  }

  /**
   * The private chat of the person with this id in the channel (Google spec 6.3), or null. Should a
   * person have linked several, the newest link counts.
   */
  async linkByActor(channel: string, actor: string): Promise<ChannelLink | null> {
    const row = await this.#db
      .selectFrom('channel_links')
      .innerJoin('users', 'users.id', 'channel_links.user_id')
      .select(LINK_COLUMNS)
      .where('channel', '=', channel)
      .where('actor', '=', actor)
      .where('chat_kind', '=', 'private')
      .where(inUse)
      .orderBy('channel_links.created_at', 'desc')
      .executeTakeFirst();
    return row === undefined ? null : toLink(row);
  }

  /** Turns notifications to the chat on or off; false when no chat is linked there. */
  async setNotify(channel: string, address: string, notify: boolean): Promise<boolean> {
    const updated = await this.#db
      .updateTable('channel_links')
      .set({ notify })
      .where('channel', '=', channel)
      .where('address', '=', address)
      .executeTakeFirst();
    return updated.numUpdatedRows > 0n;
  }

  /** Replaces the chat's settings; false when no chat is linked there. */
  async setSettings(
    channel: string,
    address: string,
    settings: Record<string, unknown>,
  ): Promise<boolean> {
    const updated = await this.#db
      .updateTable('channel_links')
      .set({ settings: JSON.stringify(settings) })
      .where('channel', '=', channel)
      .where('address', '=', address)
      .executeTakeFirst();
    return updated.numUpdatedRows > 0n;
  }

  /** The channel's linked chats, without the private chats of blocked people. */
  async listLinks(channel: string): Promise<ChannelLink[]> {
    const rows = await this.#db
      .selectFrom('channel_links')
      .innerJoin('users', 'users.id', 'channel_links.user_id')
      .select(LINK_COLUMNS)
      .where('channel', '=', channel)
      .where(inUse)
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
      lastEventAt: row.last_event_at,
    };
  }

  /**
   * Records a report. The first one is stored; the username in use again changes nothing; a
   * different one becomes the pending change, replacing an earlier pending one.
   */
  async reportBot(channel: string, report: BotReport): Promise<BotReportOutcome> {
    const outcome = await this.#reportUsername(channel, report);
    const lastEventAt = report.lastEventAt ?? null;
    if (lastEventAt !== null) {
      await this.#db
        .updateTable('channel_bots')
        .set({ last_event_at: lastEventAt })
        .where('channel', '=', channel)
        .where((eb) =>
          eb.or([eb('last_event_at', 'is', null), eb('last_event_at', '<', lastEventAt)]),
        )
        .execute();
    }
    return outcome;
  }

  async #reportUsername(channel: string, report: BotReport): Promise<BotReportOutcome> {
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
