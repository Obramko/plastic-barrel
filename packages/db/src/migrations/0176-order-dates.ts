import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/** The dates of an order before its last one (order dates spec). */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`create table order_dates (
    order_id uuid not null references orders(id) on delete cascade,
    deadline timestamptz not null,
    quantity integer not null check (quantity > 0),
    primary key (order_id, deadline)
  )`.execute(db);
  await describeTable(
    db,
    'order_dates',
    'The dates by which a share of an order is due before its last date, such as 100 of 1000 cat wands by Monday. An order with one date has no rows here.',
    {
      order_id: 'The order.',
      deadline:
        'When the share is due; before `orders.deadline`, which stays the date of the rest.',
      quantity:
        'The kits, or the parts of an order for one part, due by it on top of the dates before. The quantities of an order add up to less than `orders.quantity`; the rest is due by the last date.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop table order_dates`.execute(db);
}
