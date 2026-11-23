import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/**
 * Stock and batches go (scheduler rethink spec 15.1, 16.1, 16.2). Before the batches are dropped,
 * each order's parts made so far are frozen into `order_made_parts`: what the order's batches hold
 * now plus what was boxed out of them, at most what the order needs with its margin. Parts a batch
 * took from free stock count; parts released back to free stock left the order; rejects taken back
 * and counts by hand already moved the lots, so they count as they stand. An active order that has all it needs becomes done (9.2). Then the lots,
 * movements, batches and batch parts go, with the allocation of runs to batches, the rejects that
 * took nothing out of stock, the order's queue, priority, batch size and batch numbering, the
 * setting `stockFeature` and the permissions `stock.view`, `stock.adjust` and `batches.close`.
 * The farm's backup keeps the rows. `down` brings the tables and columns back empty, every order in
 * the first queue with priority 1 and one batch of its whole quantity, and drops the frozen counts.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await freezeProgress(db);
  await db.schema.dropTable('stock_movements').execute();
  await db.schema.dropTable('stock_lots').execute();
  await db.schema.alterTable('print_run_allocations').dropColumn('batch_id').execute();
  await db.schema.dropTable('batch_parts').execute();
  await db.schema.dropTable('batches').execute();
  await db.schema.alterTable('print_runs').dropColumn('rejects_untaken').execute();
  await db.schema
    .alterTable('orders')
    .dropColumn('queue_id')
    .dropColumn('priority')
    .dropColumn('batch_size')
    .dropColumn('last_batch_number')
    .execute();
  await describeTable(db, 'orders', ORDERS, {
    state: 'active, paused (asks for nothing), done (every part made) or cancelled.',
  });
  await describeTable(db, 'print_run_allocations', ALLOCATIONS, {
    order_id: 'The order the parts were printed for; null for none.',
  });
  for (const table of ['farm_settings', 'user_settings', 'setting_values']) {
    await sql`delete from ${sql.table(table)} where key = 'stockFeature'`.execute(db);
  }
  for (const table of ['roles', 'api_tokens']) {
    for (const permission of PERMISSIONS) {
      await sql`update ${sql.table(table)} set permissions = array_remove(permissions, ${permission})
        where ${permission} = any(permissions)`.execute(db);
    }
  }
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await addOrderColumns(db);
  await createBatches(db);
  await sql`alter table print_runs
    add column rejects_untaken jsonb not null default '{}'::jsonb`.execute(db);
  await sql`alter table print_run_allocations
    add column batch_id uuid references batches (id) on delete set null`.execute(db);
  await sql`create index print_run_allocations_batch on print_run_allocations (batch_id)`.execute(
    db,
  );
  await createStock(db);
  await db.schema.dropTable('order_made_parts').execute();
}

const ORDERS =
  'An order for a number of kits of a product or of one part (M2a spec 2.6, scheduler rethink spec 9). Orders are cancelled, never deleted. Its own settings are setting_values at the level order.';

const ALLOCATIONS =
  'One line of a run’s allocation: how many of a part were printed for which order, or for none (M2b spec 4.1).';

const PERMISSIONS = ['stock.view', 'stock.adjust', 'batches.close'];

/** Writes each order's parts made so far into `order_made_parts` and marks finished orders done. */
async function freezeProgress(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('order_made_parts')
    .addColumn('order_id', 'uuid', (col) =>
      col.notNull().references('orders.id').onDelete('cascade'),
    )
    .addColumn('part_id', 'uuid', (col) => col.notNull().references('parts.id'))
    .addColumn('count', 'integer', (col) => col.notNull().check(sql`count > 0`))
    .addPrimaryKeyConstraint('order_made_parts_pkey', ['order_id', 'part_id'])
    .execute();
  await describeTable(
    db,
    'order_made_parts',
    "The parts of an order made outside its queue rows, per part (scheduler rethink spec 16.2): the count frozen from its batches when stock and batches were removed, or a person's correction. A part with no row has none.",
    {
      order_id: 'The order. Deleting it deletes these rows.',
      part_id: 'The part.',
      count: 'How many good parts of it the order has, more than 0.',
    },
  );
  // What each order needs of each part: the kits times the BOM quantity (1 for a part order) and the
  // margin over the whole order, its own or else the BOM line's; a percentage rounds up.
  await sql`create temporary table order_needs as
    with lines as (
      select o.id as order_id, b.part_id, o.quantity * b.quantity as required,
        case when op.margin_kind is null then b.margin_kind else op.margin_kind end as kind,
        case when op.margin_kind is null then b.margin_value else op.margin_value end as value
      from orders o
      join bom_lines b on b.product_id = o.product_id
      left join order_parts op on op.order_id = o.id and op.part_id = b.part_id
      union all
      select o.id, o.part_id, o.quantity, op.margin_kind, op.margin_value
      from orders o
      left join order_parts op on op.order_id = o.id and op.part_id = o.part_id
      where o.part_id is not null
    )
    select order_id, part_id,
      required + case kind
        when 'percent' then ceil(required * value / 100.0)::integer
        when 'count' then value
        else 0 end as need
    from lines`.execute(db);
  // What the order's batch lots hold now, plus the parts boxed out of them.
  await sql`insert into order_made_parts (order_id, part_id, count)
    select n.order_id, n.part_id, least(made.count, n.need)
    from order_needs n
    join (
      select b.order_id, l.part_id,
        (sum(l.count) + coalesce(sum(boxed.count), 0))::integer as count
      from stock_lots l
      join batches b on b.id = l.batch_id
      left join (
        select lot_id, -sum(delta) as count
        from stock_movements
        where reason = 'boxed'
        group by lot_id
      ) boxed on boxed.lot_id = l.id
      group by b.order_id, l.part_id
    ) made on made.order_id = n.order_id and made.part_id = n.part_id
    where made.count > 0 and n.need > 0`.execute(db);
  await sql`update orders o set state = 'done'
    where o.state = 'active'
      and exists (select 1 from order_needs n where n.order_id = o.id)
      and not exists (
        select 1 from order_needs n
        left join order_made_parts m on m.order_id = n.order_id and m.part_id = n.part_id
        where n.order_id = o.id and coalesce(m.count, 0) < n.need
      )`.execute(db);
  await sql`drop table order_needs`.execute(db);
}

async function addOrderColumns(db: Kysely<unknown>): Promise<void> {
  await sql`alter table orders
    add column queue_id uuid references queues (id),
    add column priority integer not null default 1 check (priority >= 1),
    add column batch_size integer check (batch_size > 0),
    add column last_batch_number integer not null default 0`.execute(db);
  await sql`update orders set batch_size = quantity,
    queue_id = (select id from queues order by priority, name limit 1)`.execute(db);
  await sql`alter table orders
    alter column queue_id set not null,
    alter column batch_size set not null,
    alter column priority drop default`.execute(db);
  await describeTable(
    db,
    'orders',
    'An order for a number of kits of a product or of one part, cut into batches (M2a spec 2.6). Orders are cancelled, never deleted. Its own settings are setting_values at the level order.',
    {
      queue_id: 'The queue the order is in.',
      priority: 'The priority within the queue, 1 the highest.',
      batch_size: 'How many kits or parts a batch holds; the last batch takes what is left.',
      last_batch_number:
        'The highest batch number the order has opened, deleted batches included, so a number is never given twice; 0 before the first batch.',
      state:
        'active, paused (keeps its batches and stock, asks for nothing), done (every batch closed) or cancelled.',
    },
  );
}

async function createBatches(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('batches')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('order_id', 'uuid', (col) => col.notNull().references('orders.id'))
    .addColumn('number', 'integer', (col) => col.notNull())
    .addColumn('quantity', 'integer', (col) => col.notNull().check(sql`quantity > 0`))
    .addColumn('state', 'text', (col) =>
      col.notNull().check(sql`state in ('open', 'complete', 'closed')`),
    )
    .addColumn('opened_at', 'timestamptz', (col) => col.notNull())
    .addColumn('completed_at', 'timestamptz')
    .addColumn('closed_at', 'timestamptz')
    .addColumn('closed_by', 'uuid', (col) => col.references('users.id').onDelete('set null'))
    .addUniqueConstraint('batches_order_number', ['order_id', 'number'])
    .execute();
  await describeTable(
    db,
    'batches',
    'A batch of an order (M2a spec 2.7): open while it asks for prints, complete at its required counts, closed once a person decided where its extras go.',
    {},
  );
  await db.schema
    .createTable('batch_parts')
    .addColumn('batch_id', 'uuid', (col) =>
      col.notNull().references('batches.id').onDelete('cascade'),
    )
    .addColumn('part_id', 'uuid', (col) => col.notNull().references('parts.id'))
    .addColumn('required', 'integer', (col) => col.notNull().check(sql`required >= 0`))
    .addColumn('margin', 'integer', (col) => col.notNull().check(sql`margin >= 0`))
    .addPrimaryKeyConstraint('batch_parts_pkey', ['batch_id', 'part_id'])
    .execute();
  await describeTable(
    db,
    'batch_parts',
    'What a batch needs of each part: the required count (the quantity times the BOM quantity) and the margin printed on top.',
    {},
  );
}

async function createStock(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('stock_lots')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('part_id', 'uuid', (col) => col.notNull().references('parts.id'))
    .addColumn('batch_id', 'uuid', (col) => col.references('batches.id').onDelete('set null'))
    .addColumn('count', 'integer', (col) => col.notNull().check(sql`count >= 0`))
    .addColumn('filaments', 'jsonb', (col) => col.notNull())
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
    .execute();
  await sql`create unique index stock_lots_key on stock_lots (part_id, batch_id, filaments)
    nulls not distinct`.execute(db);
  await describeTable(
    db,
    'stock_lots',
    'The parts of one part in one set of filaments, free or held by one batch (M2a spec 2.8). Its count is the sum of its movements.',
    {},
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
    .addColumn('counted_from', 'integer')
    .addColumn('counted_to', 'integer')
    .addColumn('counted_scope', 'text', (col) => col.check(sql`counted_scope in ('part', 'lot')`))
    .execute();
  await db.schema
    .alterTable('stock_movements')
    .addForeignKeyConstraint('stock_movements_run_fk', ['run_id'], 'print_runs', ['id'])
    .onDelete('restrict')
    .execute();
  await sql`create index stock_movements_lot on stock_movements (lot_id)`.execute(db);
  await sql`create index stock_movements_run on stock_movements (run_id) where run_id is not null`.execute(
    db,
  );
  await describeTable(
    db,
    'stock_movements',
    'Every change of a lot with its reason (M2a spec 2.8); counters are sums of these rows.',
    {},
  );
}
