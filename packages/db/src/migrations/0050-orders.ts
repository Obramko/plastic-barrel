import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('queues')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('name', 'text', (col) => col.notNull())
    .addColumn('priority', 'integer', (col) => col.notNull().defaultTo(1))
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
    .execute();
  await sql`insert into queues (name, priority) values ('Main', 1)`.execute(db);
  await describeTable(
    db,
    'queues',
    'A queue of orders that printers serve (M2a plan R16). M2a has the one queue "Main"; creating and serving queues is M2c\'s.',
    {
      id: 'Identifier.',
      name: 'Name shown to people.',
      priority:
        "The queue's priority, 1 the highest; free stock goes to the higher queue first (spec 3.3).",
      created_at: 'When the queue was added.',
    },
  );

  await db.schema
    .createTable('orders')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('name', 'text', (col) => col.notNull())
    .addColumn('queue_id', 'uuid', (col) => col.notNull().references('queues.id'))
    .addColumn('priority', 'integer', (col) => col.notNull().check(sql`priority >= 1`))
    .addColumn('deadline', 'timestamptz')
    .addColumn('customer_id', 'uuid', (col) => col.references('customers.id'))
    .addColumn('product_id', 'uuid', (col) => col.references('products.id'))
    .addColumn('part_id', 'uuid', (col) => col.references('parts.id'))
    .addColumn('quantity', 'integer', (col) => col.notNull().check(sql`quantity > 0`))
    .addColumn('batch_size', 'integer', (col) => col.notNull().check(sql`batch_size > 0`))
    .addColumn('state', 'text', (col) =>
      col.notNull().check(sql`state in ('active', 'paused', 'done', 'cancelled')`),
    )
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
    .addColumn('created_by', 'uuid', (col) => col.references('users.id').onDelete('set null'))
    .addCheckConstraint('orders_one_target', sql`num_nonnulls(product_id, part_id) = 1`)
    .execute();
  await describeTable(
    db,
    'orders',
    'An order for a number of kits of a product or of one part, cut into batches (M2a spec 2.6). Orders are cancelled, never deleted. Its own settings are setting_values at the level order.',
    {
      id: 'Identifier.',
      name: 'Name shown to people, such as "Cat wands".',
      queue_id: 'The queue the order is in.',
      priority: 'The priority within the queue, 1 the highest.',
      deadline: 'When it must be done; null for none.',
      customer_id: "The customer; a new order takes its product's, and a person may change it.",
      product_id: 'The product whose kits it orders; exactly one of product_id and part_id is set.',
      part_id: 'The part it orders on its own; exactly one of product_id and part_id is set.',
      quantity: 'How many kits, or parts for a part order: one number, never split by colour.',
      batch_size: 'How many kits or parts a batch holds; the last batch takes what is left.',
      state:
        'active, paused (keeps its batches and stock, asks for nothing), done (every batch closed) or cancelled.',
      created_at: 'When the order was made; older orders go first among equals.',
      created_by: 'Who made it; null when that account is gone.',
    },
  );

  await db.schema
    .createTable('order_parts')
    .addColumn('order_id', 'uuid', (col) => col.notNull().references('orders.id'))
    .addColumn('part_id', 'uuid', (col) => col.notNull().references('parts.id'))
    .addColumn('margin_kind', 'text', (col) => col.check(sql`margin_kind in ('percent', 'count')`))
    .addColumn('margin_value', 'integer', (col) => col.check(sql`margin_value >= 0`))
    .addPrimaryKeyConstraint('order_parts_pkey', ['order_id', 'part_id'])
    .addCheckConstraint(
      'order_parts_margin_whole',
      sql`(margin_kind is null) = (margin_value is null)`,
    )
    .execute();
  await describeTable(
    db,
    'order_parts',
    "A part of an order's target with its own margin. For a product order, no row or a row without a margin uses the product's BOM line margin; for a part order it is the only margin.",
    {
      order_id: 'The order.',
      part_id: 'The part.',
      margin_kind: 'percent or count; null for no override (a part order then has no margin).',
      margin_value: 'The percentage or the count; null exactly when margin_kind is null.',
    },
  );

  await db.schema
    .createTable('order_colour_rules')
    .addColumn('order_id', 'uuid', (col) => col.notNull().references('orders.id'))
    .addColumn('part_id', 'uuid', (col) => col.notNull().references('parts.id'))
    .addColumn('role_id', 'uuid', (col) => col.notNull().references('part_roles.id'))
    .addColumn('materials', sql`text[]`)
    .addColumn('mode', 'text', (col) =>
      col.notNull().check(sql`mode in ('any', 'named', 'hex', 'filament')`),
    )
    .addColumn('values', sql`text[]`, (col) => col.notNull())
    .addColumn('mixing', 'boolean', (col) => col.notNull())
    .addPrimaryKeyConstraint('order_colour_rules_pkey', ['order_id', 'role_id'])
    .addCheckConstraint(
      'order_colour_rules_materials',
      sql`(mode = 'filament' and materials is null) or (mode <> 'filament' and (materials is null or cardinality(materials) > 0))`,
    )
    .execute();
  await describeTable(
    db,
    'order_colour_rules',
    'The colour rule of one colour (role) of a part in an order (M2a spec 2.6). A colour without a rule accepts any material and any filament.',
    {
      order_id: 'The order.',
      part_id: 'The part the colour belongs to.',
      role_id: 'The colour of the part. A colour a rule names cannot be removed.',
      materials:
        'The materials it accepts, compared without regard to case; null for "Any material" chosen on purpose, never empty. Null in the filament mode, which takes the chosen filaments\' own.',
      mode: 'any, named (named colour ids), hex (#rrggbb within colourMatchDeltaE) or filament (Spoolman filament ids).',
      values: 'The named colour ids, hex values or filament ids of the mode; empty for any.',
      mixing: 'Whether a print may change to a filament of another value when a spool runs out.',
    },
  );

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
    {
      id: 'Identifier.',
      order_id: 'The order.',
      number: 'The batch number within the order, from 1; numbers never repeat.',
      quantity: 'How many kits or parts the batch holds.',
      state:
        'open, complete or closed. A complete batch reopens when its good count drops; a closed one never does.',
      opened_at: 'When the batch opened.',
      completed_at: 'When it last became complete; null while it never was.',
      closed_at: 'When a person closed it; null until then.',
      closed_by: 'Who closed it; null when that account is gone or it is not closed.',
    },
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
    {
      batch_id: 'The batch. Deleting it deletes these rows.',
      part_id: 'The part.',
      required: 'The parts the batch must have to be complete.',
      margin: 'The extra parts printed on top, by the margin rule of spec 2.2.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  for (const table of [
    'batch_parts',
    'batches',
    'order_colour_rules',
    'order_parts',
    'orders',
    'queues',
  ]) {
    await db.schema.dropTable(table).execute();
  }
}
