import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/** A notification about an uploaded file carries the file, its plate and its reasons (M2b spec 9). */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('notifications').addColumn('upload', 'jsonb').execute();
  await sql`comment on column notifications.upload is ${sql.lit(
    'The file, for `upload_waiting` and `plate_version_added`, as JSON: the upload, the file name, the plate, the version it became, the slicer, the reasons it waits and whether the slicer asked to print it; null for every other kind.',
  )}`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('notifications').dropColumn('upload').execute();
}
