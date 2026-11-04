import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('stock_lots')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('part_id', 'uuid', (col) => col.notNull().references('parts.id'))
    .addColumn('batch_id', 'uuid', (col) => col.references('batches.id').onDelete('set null'))
    .addColumn('count', 'integer', (col) => col.notNull().check(sql`count >= 0`))
    .addColumn('produced_at', 'timestamptz', (col) => col.notNull())
    .addColumn('filaments', 'jsonb', (col) => col.notNull())
    .addColumn('origin_lot_id', 'uuid', (col) => col.references('stock_lots.id'))
    .addColumn('seq', 'bigint', (col) => col.notNull().generatedAlwaysAsIdentity())
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
    .execute();
  await describeTable(
    db,
    'stock_lots',
    'A lot of one part with the filament of each of its colours (M2a spec 2.8). Without a batch it is free stock; with one it is held for that batch. Its count is the sum of its movements; a lot at 0 stays for the history.',
    {
      id: 'Identifier.',
      part_id: 'The part.',
      batch_id: 'The batch that holds it; null for free stock. Deleting the batch frees it.',
      count: 'How many parts it holds, 0 or more; always the sum of its movements.',
      produced_at: 'When its parts were printed or entered; older lots are taken first.',
      filaments:
        'The filament of each colour of the part, by role id: {"kind":"filaments","filamentIds":[…]}, {"kind":"named","namedColourId":…} or {"kind":"unknown"}.',
      origin_lot_id:
        'The lot it was split from when a batch reserved or released part of one; null for none.',
      seq: 'The order lots were made in, also within one transaction; taking parts back goes newest first by it.',
      created_at: 'When the lot was made.',
    },
  );

  await db.schema
    .createTable('stock_movements')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('lot_id', 'uuid', (col) => col.notNull().references('stock_lots.id'))
    .addColumn('delta', 'integer', (col) => col.notNull())
    .addColumn('reason', 'text', (col) =>
      col
        .notNull()
        .check(
          sql`reason in ('printed', 'reserved', 'released', 'boxed', 'corrected', 'cancelled', 'untracked')`,
        ),
    )
    .addColumn('batch_id', 'uuid', (col) => col.references('batches.id').onDelete('set null'))
    .addColumn('run_id', 'uuid')
    .addColumn('user_id', 'uuid', (col) => col.references('users.id').onDelete('set null'))
    .addColumn('note', 'text', (col) => col.notNull().defaultTo(''))
    .addColumn('seq', 'bigint', (col) => col.notNull().generatedAlwaysAsIdentity())
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
    .execute();
  await sql`create index stock_movements_lot on stock_movements (lot_id)`.execute(db);
  await sql`create index stock_movements_run on stock_movements (run_id) where run_id is not null`.execute(
    db,
  );
  await describeTable(
    db,
    'stock_movements',
    'Every change of a lot with its reason (M2a spec 2.8); counters are sums of these rows, so the history explains every number.',
    {
      id: 'Identifier.',
      lot_id: 'The lot whose count changed.',
      delta: 'How the count changed: positive in, negative out.',
      reason:
        'printed, reserved, released, boxed, corrected, cancelled or untracked (the extras of a batch closed while stock is off).',
      batch_id: 'The batch the movement is about; null for none or when the batch was deleted.',
      run_id:
        'The print run that delivered or took back the parts; no foreign key until M2b adds its runs (plan R15).',
      user_id: 'Who made the change; null for the system or a deleted account.',
      note: 'What a person wrote; required for a correction by hand.',
      seq: 'The order movements happened in, also within one transaction.',
      created_at: 'When it happened.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('stock_movements').execute();
  await db.schema.dropTable('stock_lots').execute();
}
