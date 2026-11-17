import { type Kysely, sql } from 'kysely';

/**
 * What a count made by hand was of (F198): the whole part, free and held together (F192), or one
 * lot, such as the free parts of a colour or one batch's parts. The history then says "Counted
 * free: from 3 to 7" or "Counted in batch 4: from 12 to 10". Counts made before are of the part.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('stock_movements')
    .addColumn('counted_scope', 'text', (column) =>
      column.check(sql`counted_scope in ('part', 'lot')`),
    )
    .execute();
  await sql`update stock_movements set counted_scope = 'part' where counted_from is not null`.execute(
    db,
  );
  await sql`comment on column stock_movements.counted_scope is ${sql.lit(
    "For a movement of a count made by hand: 'part' when the person counted the whole part, free and held together, 'lot' when they counted the lot the movement is in (free parts of a colour, or one batch's parts of a colour). counted_from and counted_to are of that. Null for every other movement.",
  )}`.execute(db);
  await sql`comment on column stock_movements.counted_from is ${sql.lit(
    'For a movement of a count made by hand: how many parts were there before the count, of what counted_scope names. Null for every other movement.',
  )}`.execute(db);
  await sql`comment on column stock_movements.counted_to is ${sql.lit(
    'For a movement of a count made by hand: how many parts the person counted, of what counted_scope names. Null for every other movement.',
  )}`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('stock_movements').dropColumn('counted_scope').execute();
}
