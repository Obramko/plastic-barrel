import type { Kysely } from 'kysely';
import { describeTable } from './comments.ts';

const TABLE =
  'One print on one printer (M2b spec 4.1). The partial unique index keeps one open run per printer; a one-off print has a path and no version.';

/** Keeps how far a run got through its filament changes at a pause (M2b spec 6.1). */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('print_runs')
    .addColumn('changes_passed', 'integer', (col) => col.notNull().defaultTo(0))
    .addColumn('at_change', 'boolean', (col) => col.notNull().defaultTo(false))
    .execute();
  await describeTable(db, 'print_runs', TABLE, {
    changes_passed: 'How many filament changes at a pause the print went past.',
    at_change: 'Whether the print is paused at the next filament change, not for another cause.',
  });
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('print_runs')
    .dropColumn('changes_passed')
    .dropColumn('at_change')
    .execute();
}
