import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/** Queues get the printers that serve them, a parts order and an optional customer (M2c spec 3.4). */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('queues')
    .addColumn('parts_order', 'text', (col) =>
      col
        .notNull()
        .defaultTo('balanced_kits')
        .check(sql`parts_order in ('balanced_kits', 'part_by_part')`),
    )
    .execute();
  await db.schema
    .alterTable('queues')
    .addColumn('customer_id', 'uuid', (col) => col.references('customers.id'))
    .execute();
  await describeTable(
    db,
    'queues',
    'A queue of orders and the printers that serve it (M2c spec 3.4). Priorities run 1 to n with no gaps; a higher queue gets free stock and printers first (spec 3.3).',
    {
      id: 'Identifier.',
      name: 'Name shown to people.',
      priority:
        "The queue's priority, 1 the highest, kept as 1 to n with no gaps; free stock goes to the higher queue first (spec 3.3).",
      created_at: 'When the queue was added.',
      parts_order:
        'How the queue spreads the parts of its orders over plates: balanced_kits (whole kits come out together) or part_by_part (one part after another).',
      customer_id: "The customer whose queue it is; null for a queue of everyone's work.",
    },
  );

  await db.schema
    .createTable('queue_printers')
    .addColumn('queue_id', 'uuid', (col) =>
      col.notNull().references('queues.id').onDelete('cascade'),
    )
    .addColumn('printer_id', 'uuid', (col) =>
      col.notNull().references('printers.id').onDelete('cascade'),
    )
    .addPrimaryKeyConstraint('queue_printers_pkey', ['queue_id', 'printer_id'])
    .execute();
  await db.schema
    .createIndex('queue_printers_printer_idx')
    .on('queue_printers')
    .column('printer_id')
    .execute();
  await describeTable(
    db,
    'queue_printers',
    'The printers that serve a queue (M2c spec 3.4). A printer may serve several queues. An archived printer keeps its rows; the scheduler leaves it out.',
    {
      queue_id: 'The queue.',
      printer_id: 'The printer that serves it.',
    },
  );

  // Until now every printer served the one queue. Keep that: Main if it is still there, else the top queue.
  await sql`
    insert into queue_printers (queue_id, printer_id)
    select
      (select id from queues order by (name = 'Main') desc, priority, name, id limit 1),
      printers.id
    from printers
    where printers.archived_at is null
      and exists (select 1 from queues)`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('queue_printers').execute();
  await db.schema.alterTable('queues').dropColumn('customer_id').execute();
  await db.schema.alterTable('queues').dropColumn('parts_order').execute();
}
