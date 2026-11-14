import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

const PRINTERS_DESCRIPTION = 'A printer the farm manages, reached through one adapter.';

/** Keeps the file and print time of the current pause, so a restart tells the same pause (4.10.7). */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('printers')
    .addColumn('pause_filename', 'text')
    .addColumn('pause_print_duration_s', 'double precision')
    .execute();
  await db.schema
    .alterTable('printers')
    .addCheckConstraint(
      'printers_pause_place_needs_time',
      sql`(pause_filename is null and pause_print_duration_s is null) or paused_at is not null`,
    )
    .execute();
  await describeTable(db, 'printers', PRINTERS_DESCRIPTION, {
    pause_filename:
      'The file of the paused job when the manager saw its current pause, so a restart tells the same pause from one the print made after it ran on (spec 4.10.7); null while the job is not paused or the readings did not give it.',
    pause_print_duration_s:
      "The paused job's print time in seconds when the manager saw its current pause; the print time stands still while a job is paused, so a print time that moved means another pause (spec 4.10.7). Null while the job is not paused or the readings did not give it.",
  });
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('printers')
    .dropConstraint('printers_pause_place_needs_time')
    .execute();
  await db.schema
    .alterTable('printers')
    .dropColumn('pause_filename')
    .dropColumn('pause_print_duration_s')
    .execute();
}
