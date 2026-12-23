import { type Kysely, type Selectable, sql } from 'kysely';
import type { ChannelMessagesTable, ChannelPressesTable, Database } from './database.ts';

/** The shelf a sent message was on (notifications design section 4), or `reply` to a command. */
export type MessageShelf = ChannelMessagesTable['shelf'];

/** The state of a visit message (notifications design 5.1, plan R11). */
export type VisitMessageState = NonNullable<ChannelMessagesTable['state']>;

/** A message a channel extension sent to a chat. */
export interface ChannelMessage {
  id: string;
  channel: string;
  address: string;
  chatKind: 'private' | 'group';
  /** The person of a private chat; null for a group. */
  userId: string | null;
  shelf: MessageShelf;
  /** The state of a visit message; null for any other. */
  state: VisitMessageState | null;
  /** The location of a visit message; null for any other. */
  locationId: string | null;
  printerIds: string[];
  notificationIds: string[];
  /** The proposal it shows; null for any other message. */
  proposalId: string | null;
  rang: boolean;
  /** The channel's own id of the message. */
  ref: string;
  sentAt: Date;
  editedAt: Date | null;
  removedAt: Date | null;
}

export type NewChannelMessage = Omit<
  ChannelMessage,
  'id' | 'editedAt' | 'removedAt' | 'proposalId'
> &
  Partial<Pick<ChannelMessage, 'proposalId'>>;

/** What an edit of a message changes; what is left out stays. */
export interface ChannelMessageChange {
  editedAt?: Date;
  removedAt?: Date;
  state?: VisitMessageState | null;
  printerIds?: string[];
  notificationIds?: string[];
  rang?: boolean;
}

/** A press of a button in a channel. */
export interface ChannelPress {
  id: string;
  channel: string;
  address: string;
  userId: string | null;
  /** The recorded message the button was on; null when it is not in the record. */
  messageId: string | null;
  action: string;
  at: Date;
}

/** A press to record: the message is found by the channel's own id (`ref`) in the chat. */
export interface NewChannelPress extends Omit<ChannelPress, 'id' | 'messageId'> {
  ref: string | null;
}

/**
 * The record of what channels sent and what people pressed (notifications design section 10,
 * plan R2). Pruned after the farm's `deliveryLogDays`.
 */
export class ChannelMessageRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  async add(message: NewChannelMessage): Promise<ChannelMessage> {
    const row = await this.#db
      .insertInto('channel_messages')
      .values({
        channel: message.channel,
        address: message.address,
        chat_kind: message.chatKind,
        user_id: message.userId,
        shelf: message.shelf,
        state: message.state,
        location_id: message.locationId,
        printer_ids: message.printerIds,
        notification_ids: message.notificationIds,
        proposal_id: message.proposalId ?? null,
        rang: message.rang,
        ref: message.ref,
        sent_at: message.sentAt,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return toMessage(row);
  }

  /** A message by its record id; null for none. */
  async get(id: string): Promise<ChannelMessage | null> {
    const row = await this.#db
      .selectFrom('channel_messages')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return row === undefined ? null : toMessage(row);
  }

  /** Changes what `change` names; answers false for a message that is not in the record. */
  async update(id: string, change: ChannelMessageChange): Promise<boolean> {
    const set = {
      ...(change.editedAt === undefined ? {} : { edited_at: change.editedAt }),
      ...(change.removedAt === undefined ? {} : { removed_at: change.removedAt }),
      ...(change.state === undefined ? {} : { state: change.state }),
      ...(change.printerIds === undefined ? {} : { printer_ids: change.printerIds }),
      ...(change.notificationIds === undefined ? {} : { notification_ids: change.notificationIds }),
      ...(change.rang === undefined ? {} : { rang: change.rang }),
    };
    if (Object.keys(set).length === 0) return (await this.get(id)) !== null;
    const result = await this.#db
      .updateTable('channel_messages')
      .set(set)
      .where('id', '=', id)
      .executeTakeFirst();
    return Number(result.numUpdatedRows) > 0;
  }

  /** The channel's messages sent from `since` on that are still in their chats, oldest first. */
  async editable(channel: string, since: Date): Promise<ChannelMessage[]> {
    const rows = await this.#db
      .selectFrom('channel_messages')
      .selectAll()
      .where('channel', '=', channel)
      .where('sent_at', '>=', since)
      .where('removed_at', 'is', null)
      .orderBy('sent_at')
      .orderBy('id')
      .execute();
    return rows.map(toMessage);
  }

  /** Every message of the channel sent from `since` on, on any shelf, removed ones too, oldest first. */
  async sentSince(channel: string, since: Date): Promise<ChannelMessage[]> {
    const rows = await this.#db
      .selectFrom('channel_messages')
      .selectAll()
      .where('channel', '=', channel)
      .where('sent_at', '>=', since)
      .orderBy('sent_at')
      .orderBy('id')
      .execute();
    return rows.map(toMessage);
  }

  /** The channel's messages about a notification that are still in their chats. */
  async about(channel: string, notificationId: string): Promise<ChannelMessage[]> {
    const rows = await this.#db
      .selectFrom('channel_messages')
      .selectAll()
      .where('channel', '=', channel)
      .where(sql<boolean>`notification_ids @> array[${notificationId}]::uuid[]`)
      .where('removed_at', 'is', null)
      .execute();
    return rows.map(toMessage);
  }

  /** Marks a chat's messages with these `refs` as gone from it, such as swiped away by a person. */
  async markRemoved(channel: string, address: string, refs: string[], at: Date): Promise<void> {
    if (refs.length === 0) return;
    await this.#db
      .updateTable('channel_messages')
      .set({ removed_at: at })
      .where('channel', '=', channel)
      .where('address', '=', address)
      .where('ref', 'in', refs)
      .where('removed_at', 'is', null)
      .execute();
  }

  /** Records a press; the latest message of the chat with that `ref` is the one it was on. */
  async addPress(press: NewChannelPress): Promise<ChannelPress> {
    const message =
      press.ref === null
        ? undefined
        : await this.#db
            .selectFrom('channel_messages')
            .select('id')
            .where('channel', '=', press.channel)
            .where('address', '=', press.address)
            .where('ref', '=', press.ref)
            .orderBy('sent_at', 'desc')
            .limit(1)
            .executeTakeFirst();
    const row = await this.#db
      .insertInto('channel_presses')
      .values({
        channel: press.channel,
        address: press.address,
        user_id: press.userId,
        message_id: message?.id ?? null,
        action: press.action,
        at: press.at,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return toPress(row);
  }

  /** Removes the messages sent and the presses made before `at`; says how many of each. */
  async pruneBefore(at: Date): Promise<{ messages: number; presses: number }> {
    return this.#db.transaction().execute(async (trx) => {
      const presses = await trx
        .deleteFrom('channel_presses')
        .where('at', '<', at)
        .executeTakeFirst();
      const messages = await trx
        .deleteFrom('channel_messages')
        .where('sent_at', '<', at)
        .executeTakeFirst();
      return { messages: Number(messages.numDeletedRows), presses: Number(presses.numDeletedRows) };
    });
  }

  /**
   * The messages sent and the presses made from `from` until before `to` (with no end when it is
   * null), oldest first.
   */
  async between(
    from: Date,
    to: Date | null,
  ): Promise<{ messages: ChannelMessage[]; presses: ChannelPress[] }> {
    let messages = this.#db
      .selectFrom('channel_messages')
      .selectAll()
      .where('sent_at', '>=', from)
      .orderBy('sent_at')
      .orderBy('id');
    let presses = this.#db
      .selectFrom('channel_presses')
      .selectAll()
      .where('at', '>=', from)
      .orderBy('at')
      .orderBy('id');
    if (to !== null) {
      messages = messages.where('sent_at', '<', to);
      presses = presses.where('at', '<', to);
    }
    return {
      messages: (await messages.execute()).map(toMessage),
      presses: (await presses.execute()).map(toPress),
    };
  }
}

function toMessage(row: Selectable<ChannelMessagesTable>): ChannelMessage {
  return {
    id: row.id,
    channel: row.channel,
    address: row.address,
    chatKind: row.chat_kind,
    userId: row.user_id,
    shelf: row.shelf,
    state: row.state,
    locationId: row.location_id,
    printerIds: row.printer_ids,
    notificationIds: row.notification_ids,
    proposalId: row.proposal_id,
    rang: row.rang,
    ref: row.ref,
    sentAt: row.sent_at,
    editedAt: row.edited_at,
    removedAt: row.removed_at,
  };
}

function toPress(row: Selectable<ChannelPressesTable>): ChannelPress {
  return {
    id: row.id,
    channel: row.channel,
    address: row.address,
    userId: row.user_id,
    messageId: row.message_id,
    action: row.action,
    at: row.at,
  };
}
