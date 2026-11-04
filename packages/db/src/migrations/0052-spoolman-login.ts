import { type Kysely, sql } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('external_services').addColumn('username', 'text').execute();
  await sql`comment on column external_services.username is ${sql.lit(
    'The HTTP Basic login the server sends to the service; null for none. Its password is the farm secret spoolman_password, never stored here.',
  )}`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('external_services').dropColumn('username').execute();
}
