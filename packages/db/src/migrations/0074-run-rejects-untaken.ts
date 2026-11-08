import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

const TABLE =
  'One print on one printer (M2b spec 4.1). The partial unique index keeps one open run per printer; a one-off print has a path and no version.';

/**
 * A run remembers the rejects that took no parts out of stock (M2c spec 4.1): a person raised the
 * rejects after the parts were boxed, so the number on the run moved and the books did not.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('print_runs')
    .addColumn('rejects_untaken', 'jsonb', (col) => col.notNull().defaultTo(sql`'{}'::jsonb`))
    .execute();
  await describeTable(db, 'print_runs', TABLE, {
    rejects_untaken:
      'How many of the recorded rejects took no parts out of stock, as part id to count, because the parts were not found, such as boxed ones. Lowering the rejects of that part forgives these first and lands only the rest. Empty until a change of rejects after the settle finds fewer parts than it should take back.',
  });
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('print_runs').dropColumn('rejects_untaken').execute();
}
