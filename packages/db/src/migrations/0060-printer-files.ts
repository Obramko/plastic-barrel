import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/** What the manager knows of the files on each printer (M2b spec 3.2). */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('printer_files')
    .addColumn('printer_id', 'uuid', (col) =>
      col.notNull().references('printers.id').onDelete('cascade'),
    )
    .addColumn('path', 'text', (col) => col.notNull())
    .addColumn('version_id', 'uuid', (col) =>
      col.references('plate_versions.id').onDelete('set null'),
    )
    .addColumn('sha256', 'text', (col) => col.notNull())
    .addColumn('size_bytes', 'bigint', (col) => col.notNull())
    .addColumn('modified_at', 'timestamptz', (col) => col.notNull())
    .addColumn('uploaded_at', 'timestamptz', (col) => col.notNull())
    .addColumn('origin', 'text', (col) =>
      col.notNull().defaultTo('uploaded').check(sql`origin in ('uploaded', 'adopted')`),
    )
    .addPrimaryKeyConstraint('printer_files_pk', ['printer_id', 'path'])
    .execute();
  await describeTable(
    db,
    'printer_files',
    'A file the manager put on a printer or took over from it (M2b spec 3.2): how it recognises its own files and knows what it may overwrite.',
    {
      printer_id: 'The printer the file is on.',
      path: 'The path under the printer’s gcodes root.',
      version_id: 'The plate version the file holds; null once that version is gone.',
      sha256: 'The SHA-256 of the bytes: the marked file, or the original of an adopted file.',
      size_bytes: 'The size the printer reported.',
      modified_at:
        'The modification time the printer reported; a file that differs from it counts as a person’s.',
      uploaded_at: 'When the manager recorded the file.',
      origin:
        'uploaded when the manager put the file there, adopted when it took over a file already on the printer.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('printer_files').execute();
}
