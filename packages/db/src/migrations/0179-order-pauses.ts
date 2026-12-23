import { type Kysely, sql } from 'kysely';

/** When a paused order was paused, which tells one pause of it from the next (bot commands spec). */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table orders add column paused_at timestamptz`.execute(db);
  await sql`comment on column orders.paused_at is ${sql.lit(
    'When the pause the order is in began; null when it is not paused, or was paused before the farm kept this.',
  )}`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table orders drop column paused_at`.execute(db);
}
