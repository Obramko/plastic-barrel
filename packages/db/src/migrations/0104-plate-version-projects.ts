import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/** The slicer project of a plate version and of a waiting upload (plate version project design). */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table plate_version_files drop constraint plate_version_files_role_check`.execute(
    db,
  );
  await sql`alter table plate_version_files add constraint plate_version_files_role_check check (role in ('original', 'marked', 'thumbnail', 'project'))`.execute(
    db,
  );
  await sql`comment on column plate_version_files.role is ${sql.lit(
    '`original` (the bytes as uploaded), `marked` (with the version marker; the file printers get), `thumbnail` (the picture) or `project` (the slicer project 3MF the version was sliced from).',
  )}`.execute(db);

  // No foreign key, as for the upload's own file: the use holds the bytes.
  await db.schema.alterTable('plate_uploads').addColumn('project_sha256', 'text').execute();
  await sql`comment on column plate_uploads.project_sha256 is ${sql.lit(
    'The slicer project 3MF added to the waiting upload, used with consumer plate_upload and role project; confirming moves it to the version, discarding releases it. Null when none was added.',
  )}`.execute(db);

  await db.schema
    .createTable('plate_version_projects')
    .addColumn('version_id', 'uuid', (col) =>
      col.primaryKey().references('plate_versions.id').onDelete('cascade'),
    )
    .addColumn('plate_index', 'integer')
    .addColumn('slicer', 'jsonb', (col) => col.notNull())
    .addColumn('object_settings', 'jsonb', (col) => col.notNull())
    .addColumn('differences', 'jsonb', (col) => col.notNull())
    .addColumn('attached_by', 'uuid', (col) => col.references('users.id').onDelete('set null'))
    .addColumn('attached_at', 'timestamptz', (col) => col.notNull())
    .execute();
  await describeTable(
    db,
    'plate_version_projects',
    'What the farm read from the slicer project of a plate version when it was attached (plate version project design). The file itself is the version’s file with role project; removing the project removes the row.',
    {
      version_id: 'The version; deleting the version deletes the row.',
      plate_index:
        'The plate of the project the version was sliced from, from 1; null when no plate matched or the project was not checked.',
      slicer:
        'The slicer that saved the project, as `name` and `version`, and `checked`: false for a project whose layout the farm does not read yet, such as PrusaSlicer’s.',
      object_settings:
        'The objects of the matched plate (of the whole project when none matched) that have settings changed on them: per object its name, copies, keys and values, its parts with theirs, and its layer ranges with theirs.',
      differences:
        'The global settings whose value in the project differed from the version’s file when the project was attached: key, project value, file value.',
      attached_by: 'Who attached it; null when that account is gone.',
      attached_at: 'When it was attached.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('plate_version_projects').execute();
  await db.schema.alterTable('plate_uploads').dropColumn('project_sha256').execute();
  await sql`delete from plate_version_files where role = 'project'`.execute(db);
  await sql`delete from file_usage where consumer in ('plate_version', 'plate_upload') and role = 'project'`.execute(
    db,
  );
  await sql`alter table plate_version_files drop constraint plate_version_files_role_check`.execute(
    db,
  );
  await sql`alter table plate_version_files add constraint plate_version_files_role_check check (role in ('original', 'marked', 'thumbnail'))`.execute(
    db,
  );
}
