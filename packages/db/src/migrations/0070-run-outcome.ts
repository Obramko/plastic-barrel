import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

const TABLE =
  'One print on one printer (M2b spec 4.1). The partial unique index keeps one open run per printer; a one-off print has a path and no version.';

/** Runs keep what a person said failed and what the printer skipped (M2c plan R4). */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('print_runs')
    .addColumn('rejects', 'jsonb', (col) => col.notNull().defaultTo(sql`'{}'::jsonb`))
    .addColumn('excluded_objects', 'jsonb')
    .addColumn('details', 'text', (col) =>
      col.check(sql`details in ('needs_details', 'check_rejects')`),
    )
    .execute();
  await describeTable(db, 'print_runs', TABLE, {
    rejects:
      'How many of each part failed, as part id to count; a part with no entry has none. Set when a plate is cleared with numbers or recounted.',
    excluded_objects:
      'Names of the objects the printer skipped during the print; null until the printer reports any.',
    details:
      'Why the run still waits for a person: needs_details (some parts were said to be rejected, numbers missing) or check_rejects (numbers were recovered and need a look); null when nothing is pending.',
  });
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('print_runs')
    .dropColumn('details')
    .dropColumn('excluded_objects')
    .dropColumn('rejects')
    .execute();
}
