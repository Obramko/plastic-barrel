import { type Kysely, sql } from 'kysely';
import type { Database } from './database.ts';

/** What a notification about the clearing hold says. */
export interface NotificationHold {
  /** Who set, changed or ended the hold; null when it ran out at its end time. */
  by: string | null;
  note: string;
  endsAt: Date | null;
}

/** What a notification about a bed out of level says. */
export interface NotificationBed {
  kind: 'quick' | 'controlled';
  deviationMm: number;
  limitMm: number;
}

/** What a notification about an uploaded file says (M2b spec 9). */
export interface NotificationUpload {
  uploadId: string | null;
  fileName: string;
  plateId: string | null;
  plateName: string | null;
  versionNumber: number | null;
  slicer: string | null;
  reasons: string[];
  mismatch: { slicedFor: string; sentThrough: string } | null;
  printRequested: boolean;
}

export interface NotificationRecord {
  id: string;
  kind: string;
  printerId: string | null;
  printerName: string;
  /** Why the printer needs a check, for `needs_check`. */
  reason: string | null;
  /** The hold, for the `clearing_hold_*` kinds; null for every other kind. */
  hold: NotificationHold | null;
  /** The bed numbers, for a `printer_warning` about a bed out of level; null for every other kind. */
  bed: NotificationBed | null;
  /**
   * The file, for `upload_waiting`, `one_off_waiting`, `plate_version_added` and
   * `distribution_failed`; null for every other kind.
   */
  upload: NotificationUpload | null;
  /**
   * The print block, for the `print_block_*` kinds; null for every other kind and for a block
   * notification stored before it was kept.
   */
  blockId: string | null;
  /** The run, for `run_needs_details`; null for every other kind and for one stored before it was kept. */
  runId: string | null;
  /** The people it is for; null means everyone (H10). */
  recipientIds: string[] | null;
  /** Whether the group chats get it too. */
  toGroupChats: boolean;
  toPrivateChats: boolean;
  /** The people whose private chats get it, out of those it is for; null means all of them. */
  privateChatIds: string[] | null;
  /** The locations it is about; null for one about the whole farm (group chat location spec). */
  locationIds: string[] | null;
  /** Where channels tell it: `now`, `visit`, `dispatcher` or `log` (notifications plan R5). */
  shelf: string;
  /** Raised at night and waiting for the next shift (notifications plan R6). */
  held: boolean;
  /** When channels may send it; null means at once (notifications plan R17). */
  deliverAt: Date | null;
  /** Klipper's own words for a stop; null for most notifications (notifications plan R14). */
  detail: string | null;
  createdAt: Date;
  /** When the person the list was read for marked it read; null while it is unread for them. */
  readAt: Date | null;
  /** When the state it describes ended and it closed by itself; null while it is open. */
  closedAt: Date | null;
  /** Why it closed; the core owns the list of reasons. Null while it is open. */
  closedReason: string | null;
}

export interface NotificationListOptions {
  /** Whose read state the list carries. */
  userId: string;
  limit: number;
  /** Only those this person has not read. */
  unreadOnly: boolean;
  /** Only those listed after this notification, newest first: the next page. */
  before?: string | undefined;
  /** Also those meant for other people, for a caller that routes them; read state stays `userId`'s. */
  everyone?: boolean;
  /** Only those about this printer. */
  printerId?: string | undefined;
}

/**
 * The notification centre's store. Notifications belong to the farm; read state belongs to each
 * person, so one person reading a notification leaves it new for everyone else.
 */
export class NotificationRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  async add(
    input: Omit<
      NotificationRecord,
      | 'id'
      | 'readAt'
      | 'closedAt'
      | 'closedReason'
      | 'hold'
      | 'bed'
      | 'upload'
      | 'blockId'
      | 'runId'
      | 'recipientIds'
      | 'toGroupChats'
      | 'toPrivateChats'
      | 'privateChatIds'
      | 'locationIds'
      | 'shelf'
      | 'held'
      | 'deliverAt'
      | 'detail'
    > & {
      hold?: NotificationHold | null;
      bed?: NotificationBed | null;
      upload?: NotificationUpload | null;
      /** None when left out. */
      blockId?: string | null;
      /** None when left out. */
      runId?: string | null;
      /** Everyone when left out. */
      recipientIds?: string[] | null;
      /** True when left out. */
      toGroupChats?: boolean;
      /** True when left out. */
      toPrivateChats?: boolean;
      /** Everyone it is for when left out. */
      privateChatIds?: string[] | null;
      /** The whole farm when left out. */
      locationIds?: string[] | null;
      /** `now` when left out. */
      shelf?: string;
      /** False when left out. */
      held?: boolean;
      /** At once when left out. */
      deliverAt?: Date | null;
      /** None when left out. */
      detail?: string | null;
    },
  ): Promise<NotificationRecord> {
    const hold = input.hold ?? null;
    const bed = input.bed ?? null;
    const row = await this.#db
      .insertInto('notifications')
      .values({
        kind: input.kind,
        printer_id: input.printerId,
        printer_name: input.printerName,
        reason: input.reason,
        hold_note: hold?.note ?? null,
        hold_by: hold?.by ?? null,
        hold_ends_at: hold?.endsAt ?? null,
        bed: bed === null ? null : JSON.stringify(bed),
        upload: input.upload == null ? null : JSON.stringify(input.upload),
        block_id: input.blockId ?? null,
        run_id: input.runId ?? null,
        recipient_ids: input.recipientIds ?? null,
        to_group_chats: input.toGroupChats ?? true,
        to_private_chats: input.toPrivateChats ?? true,
        private_chat_ids: input.privateChatIds ?? null,
        location_ids: input.locationIds ?? null,
        shelf: input.shelf ?? 'now',
        held: input.held ?? false,
        deliver_at: input.deliverAt ?? null,
        detail: input.detail ?? null,
        created_at: input.createdAt,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return toRecord({ ...row, read_at: null });
  }

  /** Newest first (ties by id), with the read state of `userId`; only those for `userId` (H10). */
  async list(options: NotificationListOptions): Promise<NotificationRecord[]> {
    let query = this.#db
      .selectFrom('notifications')
      .leftJoin('notification_reads', (join) =>
        join
          .onRef('notification_reads.notification_id', '=', 'notifications.id')
          .on('notification_reads.user_id', '=', options.userId),
      )
      .selectAll('notifications')
      .select('notification_reads.read_at')
      .where(options.everyone === true ? sql<boolean>`true` : forUser(options.userId))
      .orderBy('notifications.created_at', 'desc')
      .orderBy('notifications.id', 'desc')
      .limit(options.limit);
    // A closed notification is unread for nobody, whether or not anyone read it.
    if (options.unreadOnly) {
      query = query
        .where('notification_reads.read_at', 'is', null)
        .where('notifications.closed_at', 'is', null);
    }
    if (options.printerId !== undefined) {
      query = query.where('notifications.printer_id', '=', options.printerId);
    }
    if (options.before !== undefined) {
      // A cursor that no longer exists (everything was deleted) compares with null: an empty page.
      query = query.where(
        sql<boolean>`(notifications.created_at, notifications.id) < (select created_at, id from notifications where id = ${options.before})`,
      );
    }
    return (await query.execute()).map(toRecord);
  }

  /** One notification by id, whoever it is for; null when it is gone. The read state is nobody's. */
  async get(id: string): Promise<NotificationRecord | null> {
    const row = await this.#db
      .selectFrom('notifications')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return row === undefined ? null : toRecord({ ...row, read_at: null });
  }

  /** How many of the notifications for `userId` they have not read. */
  async countUnread(userId: string): Promise<number> {
    const row = await this.#db
      .selectFrom('notifications')
      .where(forUser(userId))
      .where('notifications.closed_at', 'is', null)
      .where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom('notification_reads')
              .select('notification_reads.notification_id')
              .whereRef('notification_reads.notification_id', '=', 'notifications.id')
              .where('notification_reads.user_id', '=', userId),
          ),
        ),
      )
      .select((eb) => eb.fn.countAll<string>().as('count'))
      .executeTakeFirstOrThrow();
    return Number(row.count);
  }

  /** How many notifications are open, and how many were raised at `since` or later. */
  async counts(since: Date): Promise<{ open: number; raisedSince: number }> {
    const row = await this.#db
      .selectFrom('notifications')
      .select((eb) => [
        eb.fn.count<string>('id').filterWhere('closed_at', 'is', null).as('open'),
        eb.fn.count<string>('id').filterWhere('created_at', '>=', since).as('raised'),
      ])
      .executeTakeFirstOrThrow();
    return { open: Number(row.open), raisedSince: Number(row.raised) };
  }

  /** Every notification of these kinds that is still open, oldest first, for everyone; `readAt` is null. */
  async open(kinds: readonly string[]): Promise<NotificationRecord[]> {
    if (kinds.length === 0) return [];
    const rows = await this.#db
      .selectFrom('notifications')
      .selectAll()
      .where('kind', 'in', kinds)
      .where('closed_at', 'is', null)
      .orderBy('created_at', 'asc')
      .orderBy('id', 'asc')
      .execute();
    return rows.map((row) => toRecord({ ...row, read_at: null }));
  }

  /**
   * Every notification held for the next shift (notifications plan R6) that is still open and was
   * raised before `before`, oldest first, for everyone; `readAt` is null.
   */
  async heldOpen(before: Date): Promise<NotificationRecord[]> {
    const rows = await this.#db
      .selectFrom('notifications')
      .selectAll()
      .where('held', '=', true)
      .where('closed_at', 'is', null)
      .where('created_at', '<', before)
      .orderBy('created_at', 'asc')
      .orderBy('id', 'asc')
      .execute();
    return rows.map((row) => toRecord({ ...row, read_at: null }));
  }

  /**
   * Every notification held for the next shift that was raised from `from` up to `to`, open or
   * closed since, oldest first, for everyone; `readAt` is null.
   */
  async heldBetween(from: Date, to: Date): Promise<NotificationRecord[]> {
    const rows = await this.#db
      .selectFrom('notifications')
      .selectAll()
      .where('held', '=', true)
      .where('created_at', '>=', from)
      .where('created_at', '<', to)
      .orderBy('created_at', 'asc')
      .orderBy('id', 'asc')
      .execute();
    return rows.map((row) => toRecord({ ...row, read_at: null }));
  }

  /**
   * Closes those of `ids` that are still open and returns the ids it closed. A closed notification
   * keeps its first closing; unknown ids are skipped.
   */
  async close(ids: string[], reason: string, at: Date): Promise<string[]> {
    if (ids.length === 0) return [];
    const rows = await this.#db
      .updateTable('notifications')
      .set({ closed_at: at, closed_reason: reason })
      .where('id', 'in', ids)
      .where('closed_at', 'is', null)
      .returning('id')
      .execute();
    return rows.map((row) => row.id);
  }

  /** Changes why a closed notification closed, and keeps when; false for one that is not closed. */
  async correctClosing(id: string, reason: string): Promise<boolean> {
    const result = await this.#db
      .updateTable('notifications')
      .set({ closed_reason: reason })
      .where('id', '=', id)
      .where('closed_at', 'is not', null)
      .executeTakeFirst();
    return Number(result.numUpdatedRows) > 0;
  }

  /** Marks notifications read for `userId` only. Already read ones keep their time; unknown ids are skipped. */
  async markRead(userId: string, ids: string[], now: Date): Promise<void> {
    if (ids.length === 0) return;
    await this.#db
      .insertInto('notification_reads')
      .columns(['user_id', 'notification_id', 'read_at'])
      .expression((eb) =>
        eb
          .selectFrom('notifications')
          .select([eb.val(userId).as('user_id'), 'notifications.id', eb.val(now).as('read_at')])
          .where('notifications.id', 'in', ids),
      )
      .onConflict((oc) => oc.columns(['user_id', 'notification_id']).doNothing())
      .execute();
  }

  /** Deletes every notification, and with them everyone's read state. Returns how many. */
  async deleteAll(): Promise<number> {
    const result = await this.#db.deleteFrom('notifications').executeTakeFirst();
    return Number(result.numDeletedRows);
  }
}

/** The notifications for everyone and those that name the person (H10). */
function forUser(userId: string) {
  return sql<boolean>`(notifications.recipient_ids is null or ${userId}::uuid = any(notifications.recipient_ids))`;
}

function toRecord(row: {
  id: string;
  kind: string;
  printer_id: string | null;
  printer_name: string;
  reason: string | null;
  hold_note: string | null;
  hold_by: string | null;
  hold_ends_at: Date | null;
  bed: unknown;
  upload: unknown;
  block_id: string | null;
  run_id: string | null;
  recipient_ids: string[] | null;
  to_group_chats: boolean;
  to_private_chats: boolean;
  private_chat_ids: string[] | null;
  location_ids: string[] | null;
  shelf: string;
  held: boolean;
  deliver_at: Date | null;
  detail: string | null;
  created_at: Date;
  read_at: Date | null;
  closed_at: Date | null;
  closed_reason: string | null;
}): NotificationRecord {
  return {
    id: row.id,
    kind: row.kind,
    printerId: row.printer_id,
    printerName: row.printer_name,
    reason: row.reason,
    hold:
      row.hold_note === null
        ? null
        : { by: row.hold_by, note: row.hold_note, endsAt: row.hold_ends_at },
    bed: row.bed as NotificationBed | null,
    upload: (row.upload ?? null) as NotificationUpload | null,
    blockId: row.block_id,
    runId: row.run_id,
    recipientIds: row.recipient_ids,
    toGroupChats: row.to_group_chats,
    toPrivateChats: row.to_private_chats,
    privateChatIds: row.private_chat_ids,
    locationIds: row.location_ids,
    shelf: row.shelf,
    held: row.held,
    deliverAt: row.deliver_at,
    detail: row.detail,
    createdAt: row.created_at,
    readAt: row.read_at,
    closedAt: row.closed_at,
    closedReason: row.closed_reason,
  };
}
