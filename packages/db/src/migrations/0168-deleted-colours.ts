import { type Kysely, sql } from 'kysely';

/**
 * A named colour or an effect a person deletes stays as a row, so finished orders that name it still
 * show its name (filament effects spec, "The list of effects"). Its words are free for another one.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  for (const table of ['named_colours', 'filament_effects']) {
    await sql`alter table ${sql.table(table)} add column deleted_at timestamptz`.execute(db);
    await sql`comment on column ${sql.ref(`${table}.deleted_at`)} is ${sql.lit(
      'When a person deleted it; null while the farm has it. A deleted one has no filaments and only gives its name to orders and queue rows that asked for it; adding one with its name brings it back.',
    )}`.execute(db);
  }
  await sql`drop index named_colours_name_unique`.execute(db);
  await sql`create unique index named_colours_name_unique on named_colours (lower(name))
    where deleted_at is null`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop index named_colours_name_unique`.execute(db);
  for (const table of ['named_colours', 'filament_effects']) {
    await sql`delete from ${sql.table(table)} where deleted_at is not null`.execute(db);
    await sql`alter table ${sql.table(table)} drop column deleted_at`.execute(db);
  }
  await sql`create unique index named_colours_name_unique on named_colours (lower(name))`.execute(
    db,
  );
}
