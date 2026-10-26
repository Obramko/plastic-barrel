import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

const LOG_DESCRIPTION =
  'The log of each printer: one row per warning, from when it was raised until it cleared, and one per change of its configuration files.';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('config_blobs')
    .addColumn('printer_id', 'uuid', (col) =>
      col.notNull().references('printers.id').onDelete('cascade'),
    )
    .addColumn('sha256', 'text', (col) => col.notNull())
    .addColumn('content', 'text', (col) => col.notNull())
    .addPrimaryKeyConstraint('config_blobs_pkey', ['printer_id', 'sha256'])
    .execute();
  await db.schema
    .createTable('config_versions')
    .addColumn('id', 'integer', (col) => col.primaryKey().generatedAlwaysAsIdentity())
    .addColumn('printer_id', 'uuid', (col) =>
      col.notNull().references('printers.id').onDelete('cascade'),
    )
    .addColumn('path', 'text', (col) => col.notNull())
    .addColumn('sha256', 'text')
    .addColumn('size_bytes', 'integer')
    .addColumn('modified_at', 'timestamptz')
    .addColumn('taken_at', 'timestamptz', (col) => col.notNull())
    .addForeignKeyConstraint(
      'config_versions_blob_fkey',
      ['printer_id', 'sha256'],
      'config_blobs',
      ['printer_id', 'sha256'],
    )
    .execute();
  await db.schema
    .createIndex('config_versions_file_idx')
    .on('config_versions')
    .columns(['printer_id', 'path', 'taken_at desc', 'id desc'])
    .execute();
  await describeTable(
    db,
    'config_blobs',
    "The content of printers' configuration files, stored once per printer and SHA-256 (spec 4.15). A row goes when no version uses it any more.",
    {
      printer_id: 'The printer the file came from.',
      sha256: 'SHA-256 of the content as UTF-8, in lowercase hex.',
      content: 'The file as text. Config files may hold secrets such as API keys.',
    },
  );
  await describeTable(
    db,
    'config_versions',
    "Backed-up versions of each printer's configuration files (spec 4.15): one row each time a file's content changed, appeared or went. Only the newest `configBackupKeepVersions` of each file are kept.",
    {
      id: 'Version number, rising over time.',
      printer_id: 'The printer the file belongs to.',
      path: 'Relative to the configuration folder, such as `printer.cfg`.',
      sha256: 'The content, in `config_blobs`; null when the file was gone.',
      size_bytes: 'Size of the content in bytes; null when the file was gone.',
      modified_at: 'When the printer said the file last changed; null when the file was gone.',
      taken_at: 'When the backup that found this version ran.',
    },
  );

  await sql`alter table printer_log drop constraint printer_log_severity_check`.execute(db);
  await sql`alter table printer_log add constraint printer_log_severity_check check (severity in ('warning', 'critical', 'info'))`.execute(
    db,
  );
  await describeTable(db, 'printer_log', LOG_DESCRIPTION, {
    condition:
      'What kind of trouble, such as `host_under_voltage`, `driver_overheated` or `klipper_shutdown`; `config_changed` for a change of configuration files.',
    subject:
      'What it is about when a printer can have several, such as the stepper or the sensor; for `config_changed` the paths, comma-separated. Null otherwise.',
    severity:
      '`warning` or `critical`; `info` for an entry that is no trouble, such as `config_changed`.',
    cleared_at:
      'When it had stayed away long enough to count as cleared; null while it is still open. An `info` entry is cleared when it is written.',
  });
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`delete from printer_log where severity = 'info'`.execute(db);
  await sql`alter table printer_log drop constraint printer_log_severity_check`.execute(db);
  await sql`alter table printer_log add constraint printer_log_severity_check check (severity in ('warning', 'critical'))`.execute(
    db,
  );
  await describeTable(
    db,
    'printer_log',
    'The error log of each printer: one row per warning, from when it was raised until it cleared.',
    {
      condition:
        'What kind of trouble, such as `host_under_voltage`, `driver_overheated` or `klipper_shutdown`.',
      subject:
        'What it is about when a printer can have several, such as the stepper or the sensor; null otherwise.',
      severity: '`warning` or `critical`.',
      cleared_at:
        'When it had stayed away long enough to count as cleared; null while it is still open.',
    },
  );
  await db.schema.dropTable('config_versions').execute();
  await db.schema.dropTable('config_blobs').execute();
}
