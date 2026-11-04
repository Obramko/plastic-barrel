import { type Kysely, sql } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('orders')
    .addColumn('last_batch_number', 'integer', (col) => col.notNull().defaultTo(0))
    .execute();
  await sql`update orders o set last_batch_number = coalesce(
    (select max(b.number) from batches b where b.order_id = o.id), 0)`.execute(db);
  await sql`comment on column orders.last_batch_number is ${sql.lit(
    'The highest batch number the order has opened, deleted batches included, so a number is never given twice; 0 before the first batch.',
  )}`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('orders').dropColumn('last_batch_number').execute();
}
