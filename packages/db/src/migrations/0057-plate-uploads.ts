import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/**
 * Uploads that wait to become plate versions, and the files and objects of a version (M2b spec
 * 2.1 to 2.5): a version keeps its original, marked and thumbnail files in a table of its own,
 * since versions stay immutable.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('plate_uploads')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('original_name', 'text', (col) => col.notNull())
    .addColumn('source', 'text', (col) =>
      col.notNull().check(sql`source in ('browser', 'api', 'slicer', 'printer')`),
    )
    .addColumn('sent_by', 'uuid', (col) => col.references('users.id').onDelete('set null'))
    .addColumn('slicer_endpoint_id', 'uuid')
    .addColumn('source_printer_id', 'uuid', (col) =>
      col.references('printers.id').onDelete('set null'),
    )
    .addColumn('source_path', 'text')
    // No foreign key to stored_files: the file uses hold the bytes, and a decided upload that kept a
    // reference would stop the storage from ever deleting a discarded file.
    .addColumn('sha256', 'text', (col) => col.notNull())
    .addColumn('thumbnail_sha256', 'text')
    .addColumn('print_requested', 'boolean', (col) => col.notNull().defaultTo(false))
    .addColumn('analysis', 'jsonb', (col) => col.notNull())
    .addColumn('proposal', 'jsonb', (col) => col.notNull())
    .addColumn('reasons', sql`text[]`, (col) => col.notNull())
    .addColumn('state', 'text', (col) =>
      col.notNull().defaultTo('waiting').check(sql`state in ('waiting', 'confirmed', 'discarded')`),
    )
    .addColumn('version_id', 'uuid', (col) => col.references('plate_versions.id'))
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
    .addColumn('decided_at', 'timestamptz')
    .addColumn('decided_by', 'uuid', (col) => col.references('users.id').onDelete('set null'))
    .execute();
  await db.schema
    .createIndex('plate_uploads_waiting_idx')
    .on('plate_uploads')
    .column('state')
    .where(sql.ref('state'), '=', 'waiting')
    .execute();
  await describeTable(
    db,
    'plate_uploads',
    'A gcode file that came in and is not a plate version yet (M2b spec 2.1). It waits until a person confirms it into a version or discards it; nothing expires it.',
    {
      id: 'Identifier.',
      original_name: 'The file name it came with.',
      source:
        'Where it came from: `browser`, `api`, `slicer` (a slicer endpoint) or `printer` (imported from a printer).',
      sent_by: 'The person who sent it; null for a slicer endpoint or a deleted user.',
      slicer_endpoint_id: 'The slicer endpoint it came through; null for other sources.',
      source_printer_id: 'The printer it was imported from; null for other sources.',
      source_path: "The file's path on that printer; null for other sources.",
      sha256:
        'The stored file, used with consumer plate_upload and role original until the upload is decided; once discarded, the file may be gone.',
      thumbnail_sha256:
        "The file's largest thumbnail as a stored image, used with role thumbnail; null when it has none.",
      print_requested:
        'Whether the slicer asked to print it ("Upload and print"); the manager starts nothing by itself.',
      analysis: 'What reading the file found (M2b spec 2.2), as JSON, without the thumbnail bytes.',
      proposal:
        'The printer profile, plate and object map the manager proposes (M2b spec 2.3), as JSON.',
      reasons:
        'Why it needs attention: `new_plate`, `profile_mismatch`, `changed_objects`, `changed_slots`, `unknown_slicer`.',
      state: '`waiting`, `confirmed` or `discarded`.',
      version_id: 'The plate version a confirmation made; null otherwise.',
      created_at: 'When it came in.',
      decided_at: 'When it was confirmed or discarded; null while it waits.',
      decided_by:
        'Who confirmed or discarded it; null while it waits, or for a version made by itself.',
    },
  );

  await db.schema
    .createTable('plate_version_files')
    .addColumn('version_id', 'uuid', (col) =>
      col.notNull().references('plate_versions.id').onDelete('cascade'),
    )
    .addColumn('role', 'text', (col) =>
      col.notNull().check(sql`role in ('original', 'marked', 'thumbnail')`),
    )
    .addColumn('sha256', 'text', (col) =>
      col.notNull().references('stored_files.sha256').onDelete('restrict'),
    )
    .addPrimaryKeyConstraint('plate_version_files_pkey', ['version_id', 'role'])
    .execute();
  await describeTable(
    db,
    'plate_version_files',
    'The files of a plate version (M2b spec 2.5), each also used with consumer plate_version and its role. A version prints only with a marked file.',
    {
      version_id: 'The version.',
      role: '`original` (the bytes as uploaded), `marked` (with the version marker; the file printers get) or `thumbnail` (the picture).',
      sha256: 'The stored file.',
    },
  );

  await db.schema
    .createTable('plate_version_objects')
    .addColumn('version_id', 'uuid', (col) =>
      col.notNull().references('plate_versions.id').onDelete('cascade'),
    )
    .addColumn('position', 'integer', (col) => col.notNull().check(sql`position >= 0`))
    .addColumn('name', 'text', (col) => col.notNull())
    .addColumn('outline', 'jsonb')
    .addColumn('part_id', 'uuid', (col) => col.references('parts.id').onDelete('restrict'))
    .addPrimaryKeyConstraint('plate_version_objects_pkey', ['version_id', 'position'])
    .execute();
  await describeTable(
    db,
    'plate_version_objects',
    "The objects of a plate version's file (`EXCLUDE_OBJECT_DEFINE`) and the part each one is.",
    {
      version_id: 'The version.',
      position: 'The object’s place in the file, from 0.',
      name: 'The name the file gives it.',
      outline: 'Its outline on the bed as JSON pairs of millimetres; null when the file has none.',
      part_id: 'The part it prints; null for "not a part", such as a purge tower.',
    },
  );

  await db.schema
    .alterTable('plate_version_slots')
    .addColumn('feed', 'text', (col) =>
      col.notNull().defaultTo('tool').check(sql`feed in ('tool', 'pause', 'unit')`),
    )
    .execute();
  await describeTable(
    db,
    'plate_version_slots',
    "The filament slots of a plate version as the file numbers them, each with the slicer's filament profile and the grams it uses.",
    {
      feed: 'How the slot reaches the nozzle: `tool` (a tool of its own), `pause` (a change at a pause) or `unit` (a multi-material unit).',
    },
  );
  await db.schema
    .alterTable('plate_versions')
    .addColumn('pause_changes', 'jsonb', (col) => col.notNull().defaultTo(sql`'[]'::jsonb`))
    .execute();
  await describeTable(
    db,
    'plate_versions',
    'An immutable version of a plate (M2a spec 2.5). Its files are in plate_version_files; a version without a marked file never prints.',
    {
      pause_changes:
        'The filament changes at a pause, in file order, as JSON: the slot each changes to and the share of the print time before it (M2b spec 2.2).',
    },
  );

  // A version that had its sliced file keeps it as its original.
  await sql`
    insert into plate_version_files (version_id, role, sha256)
    select ref_id::uuid, 'original', sha256 from file_usage
    where consumer = 'plate_version' and role = 'original'
    on conflict do nothing
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await describeTable(
    db,
    'plate_versions',
    'An immutable version of a plate (M2a spec 2.5). Its sliced file is a stored file used with consumer plate_version and role original; a version without one never prints.',
    {},
  );
  await db.schema.alterTable('plate_versions').dropColumn('pause_changes').execute();
  await db.schema.alterTable('plate_version_slots').dropColumn('feed').execute();
  await db.schema.dropTable('plate_version_objects').execute();
  await db.schema.dropTable('plate_version_files').execute();
  await db.schema.dropTable('plate_uploads').execute();
}
