import type { CameraFeedRecord, CameraFeedState } from '@plastic-barrel/core';
import type { Kysely, Selectable } from 'kysely';
import type { CameraFeedsTable, Database } from './database.ts';

function toRecord(row: Selectable<CameraFeedsTable>): CameraFeedRecord {
  return {
    id: row.id,
    printerId: row.printer_id,
    camera: row.camera,
    key: row.key,
    state: row.state as CameraFeedState,
    uid: row.uid,
    failure: row.failure,
    createdBy: row.created_by,
    createdAt: row.created_at,
  };
}

/** The cameras other apps watch through the farm (cameras in other apps design, section 9). */
export class CameraFeedRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  async list(): Promise<CameraFeedRecord[]> {
    const rows = await this.#db
      .selectFrom('camera_feeds')
      .selectAll()
      .orderBy('created_at')
      .execute();
    return rows.map(toRecord);
  }

  /** The feed whose URLs carry this key; null for a key nobody holds, or one turned off. */
  async byKey(key: string): Promise<CameraFeedRecord | null> {
    const row = await this.#db
      .selectFrom('camera_feeds')
      .selectAll()
      .where('key', '=', key)
      .executeTakeFirst();
    return row === undefined ? null : toRecord(row);
  }

  /** A new feed that waits to be written; a second one for the same camera is refused. */
  async create(input: {
    printerId: string;
    camera: string;
    key: string;
    createdBy: string | null;
    at: Date;
  }): Promise<CameraFeedRecord> {
    const row = await this.#db
      .insertInto('camera_feeds')
      .values({
        printer_id: input.printerId,
        camera: input.camera,
        key: input.key,
        state: 'pending_write',
        created_by: input.createdBy,
        created_at: input.at,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return toRecord(row);
  }

  async update(
    id: string,
    changes: Partial<Pick<CameraFeedRecord, 'key' | 'state' | 'uid' | 'failure'>>,
  ): Promise<void> {
    await this.#db
      .updateTable('camera_feeds')
      .set({
        ...(changes.key === undefined ? {} : { key: changes.key }),
        ...(changes.state === undefined ? {} : { state: changes.state }),
        ...(changes.uid === undefined ? {} : { uid: changes.uid }),
        ...(changes.failure === undefined ? {} : { failure: changes.failure }),
      })
      .where('id', '=', id)
      .execute();
  }

  async delete(id: string): Promise<void> {
    await this.#db.deleteFrom('camera_feeds').where('id', '=', id).execute();
  }

  /** Drops the feeds of a printer that left the farm; its entries stay on the printer. */
  async deleteForPrinter(printerId: string): Promise<void> {
    await this.#db.deleteFrom('camera_feeds').where('printer_id', '=', printerId).execute();
  }
}
