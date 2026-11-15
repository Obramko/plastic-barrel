import type { HistoryJob } from '@plastic-barrel/core';
import type { Kysely } from 'kysely';
import type { Database } from './database.ts';

/** How many jobs one insert writes, well under PostgreSQL's limit on parameters. */
const CHUNK = 500;

/**
 * A printer's own job history, read once so its mileage reaches back before the farm followed it.
 * A printer waits for it from the moment it is added until `save` keeps what its history held.
 */
export class PrinterHistoryRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  /** The printers of the farm whose history is still to read; archived ones are left out. */
  async due(): Promise<string[]> {
    const rows = await this.#db
      .selectFrom('printers')
      .select('id')
      .where('history_imported_at', 'is', null)
      .where('archived_at', 'is', null)
      .execute();
    return rows.map((row) => row.id);
  }

  /** Whether the printer's history is still to read; false for a printer that is gone. */
  async isDue(printerId: string): Promise<boolean> {
    const row = await this.#db
      .selectFrom('printers')
      .select('history_imported_at')
      .where('id', '=', printerId)
      .executeTakeFirst();
    return row !== undefined && row.history_imported_at === null;
  }

  /**
   * Keeps the printer's ended jobs and marks its history read, at once. A job still printing is left
   * to the farm, which follows it as a run; a job kept before stays as it was, so telling it again
   * changes nothing.
   */
  async save(printerId: string, jobs: readonly HistoryJob[], at: Date): Promise<void> {
    const ended = jobs.filter((job) => job.status !== 'in_progress');
    await this.#db.transaction().execute(async (trx) => {
      for (let start = 0; start < ended.length; start += CHUNK) {
        await trx
          .insertInto('printer_job_history')
          .values(
            ended.slice(start, start + CHUNK).map((job) => ({
              printer_id: printerId,
              job_id: job.jobId,
              filename: job.filename,
              status: job.status,
              started_at: job.startedAt,
              ended_at: job.endedAt,
              printed_s: job.printDurationS,
              filament_mm: job.filamentMm,
              spool_ids: job.spoolIds,
              imported_at: at,
            })),
          )
          .onConflict((oc) => oc.columns(['printer_id', 'job_id']).doNothing())
          .execute();
      }
      await trx
        .updateTable('printers')
        .set({ history_imported_at: at })
        .where('id', '=', printerId)
        .execute();
    });
  }
}
