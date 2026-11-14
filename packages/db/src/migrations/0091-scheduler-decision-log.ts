import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/**
 * The scheduler's decision log (M3 plan Task 7.3, backlog F160): each printer's decision whenever
 * it changes, so what the engine wanted can be compared with the starts people made.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('scheduler_decision_log')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('printer_id', 'uuid', (col) =>
      col.notNull().references('printers.id').onDelete('cascade'),
    )
    .addColumn('decided_at', 'timestamptz', (col) => col.notNull())
    .addColumn('mode', 'text', (col) => col.notNull().check(sql`mode in ('off', 'shadow', 'on')`))
    .addColumn('kind', 'text', (col) =>
      col.notNull().check(sql`kind in ('start', 'wait', 'measure', 'none')`),
    )
    .addColumn('reason', 'text', (col) => col.notNull())
    .addColumn('plate_id', 'uuid')
    .addColumn('plate_version_id', 'uuid')
    .addColumn('order_id', 'uuid')
    .addColumn('heat_at', 'timestamptz')
    .addColumn('print_at', 'timestamptz')
    .addColumn('ends_at', 'timestamptz')
    .addColumn('awaits_confirmation', 'boolean', (col) => col.notNull().defaultTo(false))
    .addColumn('explanation', 'jsonb', (col) =>
      col.notNull().check(sql`jsonb_typeof(explanation) = 'array'`),
    )
    .execute();
  await db.schema
    .createIndex('scheduler_decision_log_printer_decided')
    .on('scheduler_decision_log')
    .columns(['printer_id', 'decided_at'])
    .execute();
  await db.schema
    .createIndex('scheduler_decision_log_decided')
    .on('scheduler_decision_log')
    .column('decided_at')
    .execute();
  await describeTable(
    db,
    'scheduler_decision_log',
    "The scheduler's decision for a printer, written whenever it differs from the printer's previous one (M3 plan Task 7.3), so what the engine wanted can be set against the starts people made (backlog F160). Kept 90 days. The plate, version and order are kept as ids without a reference, so an entry outlives them.",
    {
      id: 'The entry.',
      printer_id: 'The printer; deleting it deletes its entries.',
      decided_at: 'When the decision run that made it read the farm.',
      mode: 'The scheduler mode it ran in: `shadow` decides without acting, `on` acts, and `off` marks when the scheduler stopped deciding.',
      kind: '`start`, `wait` or `measure` from the engine, or `none` for a printer it left out.',
      reason:
        'For `start` the rule that chose the plate, for `wait` the wait reason, for `measure` its reason, and for `none` why the printer was left out, such as `busy`, `not_cleared` or `off`.',
      plate_id: 'The plate a start would print; null for any other kind.',
      plate_version_id: 'The plate version a start would print; null for any other kind.',
      order_id: 'The lead order of a start; null for any other kind.',
      heat_at: 'When pre-heat would begin, or when a measurement would; null otherwise.',
      print_at: 'When the print would begin; null for anything but a start.',
      ends_at: 'When the print or the measurement would end; null otherwise.',
      awaits_confirmation: 'The start would wait for a person to confirm it.',
      explanation:
        "The engine's explanation (scheduler spec 11), in English, as a JSON array of lines.",
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('scheduler_decision_log').execute();
}
