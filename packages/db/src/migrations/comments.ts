import { type Kysely, sql } from 'kysely';

/**
 * Documents a table and its columns as PostgreSQL comments. `docs/schema.md` is generated from
 * these, so every new table and column gets a description in the migration that creates it.
 */
export async function describeTable(
  db: Kysely<unknown>,
  table: string,
  description: string,
  columns: Record<string, string>,
): Promise<void> {
  await sql`comment on table ${sql.table(table)} is ${sql.lit(description)}`.execute(db);
  for (const [column, text] of Object.entries(columns)) {
    await sql`comment on column ${sql.ref(`${table}.${column}`)} is ${sql.lit(text)}`.execute(db);
  }
}
