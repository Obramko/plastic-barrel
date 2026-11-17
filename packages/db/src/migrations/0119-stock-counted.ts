import { type Kysely, sql } from 'kysely';

/**
 * A count a person made of a part (F192): the movements that brought the part to it remember the
 * part's total before and after, so the history says "from 7 to 5".
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('stock_movements')
    .addColumn('counted_from', 'integer')
    .addColumn('counted_to', 'integer')
    .execute();
  await sql`comment on column stock_movements.counted_from is ${sql.lit(
    'For a movement of a count made by hand: how many parts of the part were in stock before the count, free and held together. Null for every other movement.',
  )}`.execute(db);
  await sql`comment on column stock_movements.counted_to is ${sql.lit(
    'For a movement of a count made by hand: how many parts of the part the person counted, free and held together. Null for every other movement.',
  )}`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('stock_movements')
    .dropColumn('counted_to')
    .dropColumn('counted_from')
    .execute();
}
