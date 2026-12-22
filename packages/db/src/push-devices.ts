import type { Kysely, Selectable } from 'kysely';
import type { Database, PushDevicesTable } from './database.ts';

/** What a browser hands the farm so it can be sent messages (`PushSubscription`). */
export interface PushSubscriptionKeys {
  endpoint: string;
  p256dh: string;
  auth: string;
}

/** A browser that takes push notifications (Web Push spec 2). */
export interface PushDevice extends PushSubscriptionKeys {
  id: string;
  userId: string;
  sessionId: string;
  name: string;
  createdAt: Date;
  lastSentAt: Date | null;
}

export type NewPushDevice = Omit<PushDevice, 'id' | 'lastSentAt'>;

/** The browsers people turned push notifications on in; a session has one at most. */
export class PushDeviceRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  /**
   * Turns push on for a browser. A browser the farm already knows moves to this person and session,
   * whoever had it before, and an older address of the same session goes.
   */
  async add(device: NewPushDevice): Promise<PushDevice> {
    return this.#db.transaction().execute(async (trx) => {
      await trx
        .deleteFrom('push_devices')
        .where((eb) =>
          eb.or([eb('session_id', '=', device.sessionId), eb('endpoint', '=', device.endpoint)]),
        )
        .execute();
      const row = await trx
        .insertInto('push_devices')
        .values({
          user_id: device.userId,
          session_id: device.sessionId,
          endpoint: device.endpoint,
          p256dh: device.p256dh,
          auth: device.auth,
          name: device.name,
          created_at: device.createdAt,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      return toDevice(row);
    });
  }

  /**
   * Brings a person's device up to date with what its browser says now: the session it is signed in
   * with, its keys, and its address when it changed from `known`. Null when the person has no device
   * at that address.
   */
  async refresh(
    userId: string,
    known: string,
    now: PushSubscriptionKeys & { sessionId: string; name?: string },
  ): Promise<PushDevice | null> {
    return this.#db.transaction().execute(async (trx) => {
      const found = await trx
        .selectFrom('push_devices')
        .select('id')
        .where('user_id', '=', userId)
        .where('endpoint', '=', known)
        .forUpdate()
        .executeTakeFirst();
      if (found === undefined) return null;
      await trx
        .deleteFrom('push_devices')
        .where('id', '!=', found.id)
        .where((eb) =>
          eb.or([eb('session_id', '=', now.sessionId), eb('endpoint', '=', now.endpoint)]),
        )
        .execute();
      const row = await trx
        .updateTable('push_devices')
        .set({
          session_id: now.sessionId,
          endpoint: now.endpoint,
          p256dh: now.p256dh,
          auth: now.auth,
          ...(now.name === undefined ? {} : { name: now.name }),
        })
        .where('id', '=', found.id)
        .returningAll()
        .executeTakeFirstOrThrow();
      return toDevice(row);
    });
  }

  /** Every device of the farm. */
  async all(): Promise<PushDevice[]> {
    const rows = await this.#db
      .selectFrom('push_devices')
      .selectAll()
      .orderBy('created_at')
      .orderBy('id')
      .execute();
    return rows.map(toDevice);
  }

  /** A person's devices, the oldest first. */
  async ofUser(userId: string): Promise<PushDevice[]> {
    const rows = await this.#db
      .selectFrom('push_devices')
      .selectAll()
      .where('user_id', '=', userId)
      .orderBy('created_at')
      .orderBy('id')
      .execute();
    return rows.map(toDevice);
  }

  /** The device of a session; null when push is off there. */
  async ofSession(sessionId: string): Promise<PushDevice | null> {
    const row = await this.#db
      .selectFrom('push_devices')
      .selectAll()
      .where('session_id', '=', sessionId)
      .executeTakeFirst();
    return row === undefined ? null : toDevice(row);
  }

  async markSent(id: string, at: Date): Promise<void> {
    await this.#db
      .updateTable('push_devices')
      .set({ last_sent_at: at })
      .where('id', '=', id)
      .execute();
  }

  /** Removes a device, of `userId` alone when given; false when there is none. */
  async remove(id: string, userId?: string): Promise<boolean> {
    let query = this.#db.deleteFrom('push_devices').where('id', '=', id);
    if (userId !== undefined) query = query.where('user_id', '=', userId);
    return Number((await query.executeTakeFirst()).numDeletedRows) > 0;
  }
}

function toDevice(row: Selectable<PushDevicesTable>): PushDevice {
  return {
    id: row.id,
    userId: row.user_id,
    sessionId: row.session_id,
    endpoint: row.endpoint,
    p256dh: row.p256dh,
    auth: row.auth,
    name: row.name,
    createdAt: row.created_at,
    lastSentAt: row.last_sent_at,
  };
}
