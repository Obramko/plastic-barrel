import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/** Print runs with their allocations and filaments (M2b spec 4 and 12). */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('print_runs')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('printer_id', 'uuid', (col) => col.references('printers.id').onDelete('set null'))
    .addColumn('printer_name', 'text', (col) => col.notNull())
    .addColumn('version_id', 'uuid', (col) =>
      col.references('plate_versions.id').onDelete('restrict'),
    )
    .addColumn('source', 'text', (col) =>
      col.notNull().check(sql`source in ('manager', 'printer', 'external')`),
    )
    .addColumn('started_by', 'uuid', (col) => col.references('users.id').onDelete('set null'))
    .addColumn('path', 'text')
    .addColumn('job_id', 'text')
    .addColumn('state', 'text', (col) =>
      col
        .notNull()
        .check(
          sql`state in ('waiting_for_power', 'uploading', 'preheating', 'starting', 'printing', 'paused', 'ended', 'unclear')`,
        ),
    )
    .addColumn('outcome', 'text', (col) =>
      col.check(sql`outcome in ('complete', 'cancelled', 'error')`),
    )
    .addColumn('reason', 'text')
    .addColumn('yields', 'jsonb', (col) => col.notNull())
    .addColumn('overrides', 'jsonb', (col) =>
      col.notNull().defaultTo(sql`'{"block":null,"overBudget":false}'::jsonb`),
    )
    .addColumn('reached_at', 'jsonb', (col) => col.notNull().defaultTo(sql`'{}'::jsonb`))
    .addColumn('settled_at', 'timestamptz')
    .addColumn('created_at', 'timestamptz', (col) => col.notNull())
    .execute();
  await sql`create unique index print_runs_one_open on print_runs (printer_id) where state <> 'ended'`.execute(
    db,
  );
  await sql`create index print_runs_by_printer on print_runs (printer_id, created_at desc)`.execute(
    db,
  );
  await describeTable(
    db,
    'print_runs',
    'One print on one printer (M2b spec 4.1). The partial unique index keeps one open run per printer; a one-off print has a path and no version.',
    {
      id: 'Identifies the run.',
      printer_id: 'The printer; null once an archived printer was deleted.',
      printer_name: 'The printer’s name when the run began, kept for when the printer is gone.',
      version_id: 'The plate version printed; null for a one-off print of a file on the printer.',
      source:
        'manager when started from the manager, printer for a known file started elsewhere, external for an unknown file.',
      started_by: 'The person who started the run, when one did.',
      path: 'The path under the printer’s gcodes root.',
      job_id: 'Moonraker’s job id, read once the run prints; null without its history.',
      state: 'Where the run stands (M2b spec 4.1).',
      outcome: 'How an ended run ended: complete, cancelled or error.',
      reason: 'Why the run ended as it did, in the words the printer page shows.',
      yields: 'What the version yields, part id to count, copied when the run began.',
      overrides: 'A print block the person started through and whether the start went over budget.',
      reached_at: 'The time each state was reached, state to timestamp.',
      settled_at: 'When the run’s parts landed or it was closed on a plate clear.',
      created_at: 'When the run was created.',
    },
  );

  await db.schema
    .createTable('print_run_allocations')
    .addColumn('run_id', 'uuid', (col) =>
      col.notNull().references('print_runs.id').onDelete('cascade'),
    )
    .addColumn('position', 'integer', (col) => col.notNull())
    .addColumn('order_id', 'uuid')
    .addColumn('batch_id', 'uuid', (col) => col.references('batches.id').onDelete('set null'))
    .addColumn('part_id', 'uuid', (col) => col.notNull().references('parts.id'))
    .addColumn('count', 'integer', (col) => col.notNull())
    .addPrimaryKeyConstraint('print_run_allocations_pk', ['run_id', 'position'])
    .execute();
  await sql`create index print_run_allocations_batch on print_run_allocations (batch_id)`.execute(
    db,
  );
  await describeTable(
    db,
    'print_run_allocations',
    'One line of a run’s allocation: how many of a part go to which batch, or to none (M2b spec 4.1).',
    {
      run_id: 'The run.',
      position: 'The line’s place in the allocation; parts land in this order.',
      order_id: 'The order of the batch; null for parts no batch takes.',
      batch_id: 'The batch that gets the parts; null for free stock.',
      part_id: 'The part.',
      count: 'How many of the part.',
    },
  );

  await db.schema
    .createTable('print_run_slots')
    .addColumn('run_id', 'uuid', (col) =>
      col.notNull().references('print_runs.id').onDelete('cascade'),
    )
    .addColumn('slot', 'integer', (col) => col.notNull())
    .addColumn('spool_id', 'text')
    .addColumn('filament_id', 'text')
    .addColumn('manual', 'jsonb')
    .addPrimaryKeyConstraint('print_run_slots_pk', ['run_id', 'slot'])
    .execute();
  await describeTable(
    db,
    'print_run_slots',
    'What a run began with in each slot of its version (M2b spec 4.2); all empty when unknown.',
    {
      run_id: 'The run.',
      slot: 'The slot of the version.',
      spool_id: 'The Spoolman spool the slot began with.',
      filament_id: 'The Spoolman filament of that spool.',
      manual: 'A filament entered by hand, when there is no spool.',
    },
  );

  await db.schema
    .createTable('print_run_spool_changes')
    .addColumn('run_id', 'uuid', (col) =>
      col.notNull().references('print_runs.id').onDelete('cascade'),
    )
    .addColumn('position', 'integer', (col) => col.notNull())
    .addColumn('slot', 'integer', (col) => col.notNull())
    .addColumn('at', 'timestamptz', (col) => col.notNull())
    .addColumn('spool_id', 'text')
    .addColumn('filament_id', 'text')
    .addColumn('manual', 'jsonb')
    .addPrimaryKeyConstraint('print_run_spool_changes_pk', ['run_id', 'position'])
    .execute();
  await describeTable(
    db,
    'print_run_spool_changes',
    'A slot’s spool changing during a print (M2b spec 4.2), oldest first.',
    {
      run_id: 'The run.',
      position: 'The change’s place among the run’s changes.',
      slot: 'The slot that changed.',
      at: 'When the change was seen.',
      spool_id: 'The new Spoolman spool.',
      filament_id: 'The new Spoolman filament.',
      manual: 'A filament entered by hand, when there is no spool.',
    },
  );

  await db.schema
    .alterTable('stock_movements')
    .addForeignKeyConstraint('stock_movements_run_fk', ['run_id'], 'print_runs', ['id'])
    .onDelete('restrict')
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('stock_movements').dropConstraint('stock_movements_run_fk').execute();
  await db.schema.dropTable('print_run_spool_changes').execute();
  await db.schema.dropTable('print_run_slots').execute();
  await db.schema.dropTable('print_run_allocations').execute();
  await db.schema.dropTable('print_runs').execute();
}
