import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/**
 * People's picks of a printer's next plate (M3 plan Task 7.6a): a switch to a plate or the
 * confirmation of the scheduler's start, with what the scheduler had chosen, so the shadow
 * comparison tells agreement from an override.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('scheduler_person_picks')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('printer_id', 'uuid', (col) =>
      col.notNull().references('printers.id').onDelete('cascade'),
    )
    .addColumn('picked_at', 'timestamptz', (col) => col.notNull())
    .addColumn('picked_by_id', 'uuid', (col) => col.notNull())
    .addColumn('picked_by_name', 'text', (col) => col.notNull())
    .addColumn('kind', 'text', (col) => col.notNull().check(sql`kind in ('switch', 'confirm')`))
    .addColumn('plate_id', 'uuid', (col) => col.notNull())
    .addColumn('scheduler_plate_id', 'uuid')
    .addColumn('matched', 'boolean', (col) => col.notNull())
    .execute();
  await db.schema
    .createIndex('scheduler_person_picks_printer_picked')
    .on('scheduler_person_picks')
    .columns(['printer_id', 'picked_at'])
    .execute();
  await describeTable(
    db,
    'scheduler_person_picks',
    "A person's pick of a printer's next plate (M3 plan Task 7.6a): a switch to another plate or the confirmation of the scheduler's start, with the plate the scheduler had chosen then. Kept as long as the decision log. The person and the plates are kept as ids without a reference, so an entry outlives them.",
    {
      id: 'The entry.',
      printer_id: 'The printer; deleting it deletes its entries.',
      picked_at: 'When the person picked.',
      picked_by_id: 'The account that picked.',
      picked_by_name: 'Its username at the time.',
      kind: '`switch` for a plate a person gave the printer, `confirm` for a confirmed start.',
      plate_id: 'The plate the person picked.',
      scheduler_plate_id:
        'The plate the scheduler had chosen or expected for the printer then; null when it had none.',
      matched: 'The person picked the plate the scheduler had chosen.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('scheduler_person_picks').execute();
}
