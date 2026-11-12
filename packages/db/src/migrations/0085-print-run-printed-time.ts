import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/** How long each finished print printed, so a plate version gets its print time from history. */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('print_runs')
    .addColumn('printed_s', 'integer', (col) => col.check(sql`printed_s >= 0`))
    .execute();
  await db.schema
    .createIndex('print_runs_version_printed_idx')
    .on('print_runs')
    .columns(['version_id', 'created_at'])
    .where(sql.ref('printed_s'), 'is not', null)
    .execute();
  await describeTable(
    db,
    'print_runs',
    'One print on one printer (M2b spec 4.1). The partial unique index keeps one open run per printer; a one-off print has a path and no version.',
    {
      printed_s:
        "How long the printer printed the job, in seconds, pauses left out (Moonraker's print_duration). Kept when a run ends complete, from the printer's state or its job history, and read back once from the history for runs that ended before it was kept; null when unknown. The median of a version's last five complete runs that skipped no object is its print time from history.",
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropIndex('print_runs_version_printed_idx').execute();
  await db.schema.alterTable('print_runs').dropColumn('printed_s').execute();
}
