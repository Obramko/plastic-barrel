import type { Kysely } from 'kysely';
import { describeTable } from './comments.ts';

const TABLE =
  'An immutable version of a plate (M2a spec 2.5). Its files are in plate_version_files; a version without a marked file never prints.';

/** Marks a version whose file a person deleted (M2b spec 2.5). */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('plate_versions')
    .addColumn('files_deleted_at', 'timestamptz')
    .execute();
  await describeTable(db, 'plate_versions', TABLE, {
    files_deleted_at: 'When a person deleted the files of this version; null while it has them.',
  });
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('plate_versions').dropColumn('files_deleted_at').execute();
}
