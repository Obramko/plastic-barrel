import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

const TABLE =
  'One print on one printer (M2b spec 4.1). The partial unique index keeps one open run per printer; a one-off print has a path and no version.';

/**
 * A run keeps how long its job held each nozzle target, so the temperature it printed at outlives
 * the two hours of readings kept in memory (notifications plan R26).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('print_runs')
    .addColumn('nozzle_targets', 'jsonb', (col) => col.notNull().defaultTo(sql`'{}'::jsonb`))
    .execute();
  await describeTable(db, 'print_runs', TABLE, {
    nozzle_targets:
      'How many seconds the job held each nozzle target while it printed, by tool number and target in °C: {"0": {"215": 600, "230": 3600}}. Counted from the printer\'s readings, pauses left out, and written when the job pauses or ends; empty for runs from before and runs never seen printing.',
  });
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('print_runs').dropColumn('nozzle_targets').execute();
}
