import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/** The scheduler's reservations (scheduler spec 3.5, M3 plan Task 7.2): one start per printer. */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('scheduler_reservations')
    .addColumn('printer_id', 'uuid', (col) =>
      col.primaryKey().references('printers.id').onDelete('cascade'),
    )
    .addColumn('plate_id', 'uuid', (col) => col.notNull().references('plates.id'))
    .addColumn('plate_version_id', 'uuid', (col) => col.notNull().references('plate_versions.id'))
    .addColumn('order_id', 'uuid', (col) =>
      col.notNull().references('orders.id').onDelete('cascade'),
    )
    .addColumn('allocation', 'jsonb', (col) =>
      col.notNull().check(sql`jsonb_typeof(allocation) = 'array'`),
    )
    .addColumn('heat_at', 'timestamptz', (col) => col.notNull())
    .addColumn('print_at', 'timestamptz', (col) => col.notNull())
    .addColumn('ends_at', 'timestamptz', (col) => col.notNull())
    .addColumn('awaits_confirmation', 'boolean', (col) => col.notNull())
    .addColumn('confirmed_at', 'timestamptz')
    .addColumn('confirmed_by_id', 'uuid', (col) => col.references('users.id').onDelete('set null'))
    .addColumn('confirmed_by_name', 'text')
    .addColumn('frozen', 'boolean', (col) => col.notNull().defaultTo(false))
    .addColumn('preheat_sent_at', 'timestamptz')
    .addColumn('decision', 'jsonb', (col) =>
      col.notNull().check(sql`jsonb_typeof(decision) = 'object'`),
    )
    .addColumn('created_at', 'timestamptz', (col) => col.notNull())
    .execute();
  await describeTable(
    db,
    'scheduler_reservations',
    "A start the scheduler chose and keeps from one decision run to the next (scheduler spec 3.5), at most one per printer. It has an order and no batch: the printer's run gets its batches when it opens (M2b spec 11.1).",
    {
      printer_id: 'The printer; deleting it deletes the reservation.',
      plate_id: 'The plate to print.',
      plate_version_id: 'The plate version to print.',
      order_id:
        "The lead order: the one that set the plate's rank (scheduler spec 9.6). Deleting the order deletes the reservation.",
      allocation:
        "Who gets the plate's parts, lead order first (scheduler spec 9.5): [{orderId, parts: {partId: count}}], only orders that get at least one part.",
      heat_at: 'When pre-heat begins.',
      print_at: 'When the print begins, after pre-heat and the start mesh.',
      ends_at: 'When the print is expected to end.',
      awaits_confirmation:
        'The start waits for a person to confirm it: after a print block that does not start by itself, or for a reason of the plate (M2a plan R24).',
      confirmed_at: 'When someone confirmed the start; null before.',
      confirmed_by_id: 'Who confirmed it; null before, and once that account is deleted.',
      confirmed_by_name: 'Their username at the time; null before a confirmation.',
      frozen:
        'A confirmation froze the plate: a better choice later only gives a hint, it does not replace it (H12).',
      preheat_sent_at:
        'When the printer acknowledged the heater command (H11); null before pre-heat. A reservation with it set is locked.',
      decision:
        'What the decision run that chose the start recorded, for its explanation (scheduler spec 11.1), as a JSON object.',
      created_at: 'When the reservation was made.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('scheduler_reservations').execute();
}
