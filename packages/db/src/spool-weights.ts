import type { SpoolLeg, SpoolWeightRecord } from '@plastic-barrel/core';
import type { Kysely } from 'kysely';
import type { Database } from './database.ts';

/** What the farm knows of the weight of each Spoolman spool (corrected grams design). */
export class SpoolWeightRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  /** Every record, by Spoolman's id of the spool. */
  async all(): Promise<Map<string, SpoolWeightRecord>> {
    const rows = await this.#db.selectFrom('spool_weights').selectAll().execute();
    return new Map(
      rows.map((row) => [
        row.spool_id,
        {
          spoolId: row.spool_id,
          registeredAt: row.registered_at,
          seenUsedG: row.seen_used_g,
          density: row.density,
          printerId: row.printer_id,
          pointUsedG: row.point_used_g,
          realG: row.real_g,
          legs: row.legs as SpoolLeg[],
          realFrom: row.real_from as string[],
          pointAt: row.point_at,
          notPrintedG: row.not_printed_g,
          runoutAt: row.runout_at,
          dueAt: row.due_at,
          write:
            row.write_from_g === null || row.write_to_g === null
              ? null
              : { fromG: row.write_from_g, toG: row.write_to_g },
        },
      ]),
    );
  }

  /** Writes records whole, each in place of the one its spool had. */
  async put(records: readonly SpoolWeightRecord[]): Promise<void> {
    if (records.length === 0) return;
    await this.#db.transaction().execute(async (trx) => {
      for (const record of records) {
        const row = {
          registered_at: record.registeredAt,
          seen_used_g: record.seenUsedG,
          density: record.density,
          printer_id: record.printerId,
          point_used_g: record.pointUsedG,
          real_g: record.realG,
          legs: JSON.stringify(record.legs),
          real_from: JSON.stringify(record.realFrom),
          point_at: record.pointAt,
          not_printed_g: record.notPrintedG,
          runout_at: record.runoutAt,
          due_at: record.dueAt,
          write_from_g: record.write?.fromG ?? null,
          write_to_g: record.write?.toG ?? null,
        };
        await trx
          .insertInto('spool_weights')
          .values({ spool_id: record.spoolId, ...row })
          .onConflict((oc) => oc.column('spool_id').doUpdateSet(row))
          .execute();
      }
    });
  }
}
