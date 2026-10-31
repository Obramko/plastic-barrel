import type { Announcement, ClearingHold, HoldChanges } from '@plastic-barrel/core';
import type { Kysely, Selectable } from 'kysely';
import type { ClearingHoldsTable, Database } from './database.ts';

/** Clearing holds (spec 4.2.15): the open one and the history of ended ones. */
export class HoldRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  /** The hold not ended yet, even when its end time has passed; null without one. */
  async open(): Promise<ClearingHold | null> {
    const row = await this.#db
      .selectFrom('clearing_holds')
      .selectAll()
      .where('ended_at', 'is', null)
      .executeTakeFirst();
    return row === undefined ? null : toHold(row);
  }

  /** Opens a hold; fails while another one is open. */
  async start(hold: Omit<ClearingHold, 'id'>): Promise<ClearingHold> {
    const row = await this.#db
      .insertInto('clearing_holds')
      .values({
        note: hold.note,
        set_by_id: hold.setById,
        set_by_name: hold.setBy,
        started_at: hold.startedAt,
        ends_at: hold.endsAt,
        announce: JSON.stringify(hold.announce),
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return toHold(row);
  }

  async change(id: string, changes: HoldChanges): Promise<ClearingHold> {
    const row = await this.#db
      .updateTable('clearing_holds')
      .set({
        note: changes.note,
        ends_at: changes.endsAt,
        set_by_id: changes.setById,
        set_by_name: changes.setBy,
        announce: JSON.stringify(changes.announce),
      })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirstOrThrow();
    return toHold(row);
  }

  /** Closes the hold; `endedBy` is null when it ran out at its end time. */
  async end(id: string, ended: { endedAt: Date; endedBy: string | null }): Promise<void> {
    await this.#db
      .updateTable('clearing_holds')
      .set({ ended_at: ended.endedAt, ended_by_name: ended.endedBy })
      .where('id', '=', id)
      .where('ended_at', 'is', null)
      .execute();
  }
}

function toHold(row: Selectable<ClearingHoldsTable>): ClearingHold {
  return {
    id: row.id,
    note: row.note,
    setById: row.set_by_id,
    setBy: row.set_by_name,
    startedAt: row.started_at,
    endsAt: row.ends_at,
    announce: row.announce as Announcement,
  };
}
