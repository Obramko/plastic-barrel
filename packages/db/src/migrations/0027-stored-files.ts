import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('stored_files')
    .addColumn('sha256', 'text', (col) => col.primaryKey().check(sql`sha256 ~ '^[0-9a-f]{64}$'`))
    .addColumn('backend', 'text', (col) =>
      col.notNull().check(sql`backend in ('disk', 'database')`),
    )
    .addColumn('size_bytes', 'bigint', (col) => col.notNull())
    .addColumn('media_type', 'text', (col) => col.notNull())
    .addColumn('created_at', 'timestamptz', (col) => col.notNull())
    .addColumn('touched_at', 'timestamptz', (col) => col.notNull())
    .execute();
  await db.schema
    .createTable('file_usage')
    .addColumn('sha256', 'text', (col) =>
      col.notNull().references('stored_files.sha256').onDelete('restrict'),
    )
    .addColumn('consumer', 'text', (col) => col.notNull())
    .addColumn('ref_id', 'text', (col) => col.notNull())
    .addColumn('role', 'text', (col) => col.notNull())
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
    .addPrimaryKeyConstraint('file_usage_pkey', ['sha256', 'consumer', 'ref_id', 'role'])
    .execute();
  await db.schema
    .createIndex('file_usage_ref_idx')
    .on('file_usage')
    .columns(['consumer', 'ref_id'])
    .execute();
  await db.schema
    .createTable('stored_file_bytes')
    .addColumn('sha256', 'text', (col) =>
      col.primaryKey().references('stored_files.sha256').onDelete('cascade'),
    )
    .addColumn('bytes', 'bytea', (col) => col.notNull())
    .execute();

  await describeTable(
    db,
    'stored_files',
    'One row per unique stored content, addressed by the SHA-256 of its bytes (file storage design, section 1). The same bytes are stored once, whoever uses them. A row goes when no use is left.',
    {
      sha256: 'Primary key. SHA-256 of the bytes, 64 lowercase hex characters.',
      backend:
        'Name of the storage backend that holds the bytes: `disk` (a volume) or `database` (`stored_file_bytes`).',
      size_bytes: 'Size in bytes.',
      media_type: 'Detected from the bytes, never taken from the client.',
      created_at: 'When the content was first stored.',
      touched_at: 'When the content was last stored or stored again.',
    },
  );
  await describeTable(
    db,
    'file_usage',
    'Who uses a stored file: one row is one use. The index of uses that the cleanup reads; a file with no row here is deleted after a short grace period.',
    {
      sha256: 'The file. References `stored_files`, on delete restrict.',
      consumer:
        'Which feature uses the file, for example `printer`, `printer_model`, `config_version` or `plate_version`.',
      ref_id: 'The row of that feature, as text.',
      role: 'What the file is to that row, for example `photo`, `content`, `original` or `thumbnail`.',
      created_at: 'When the use was registered.',
    },
  );
  await describeTable(
    db,
    'stored_file_bytes',
    'The bytes of the files whose backend is `database`. Meant for small files: a whole value is read into memory.',
    {
      sha256: 'The file. References `stored_files`, on delete cascade.',
      bytes: 'The content of the file.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('stored_file_bytes').execute();
  await db.schema.dropTable('file_usage').execute();
  await db.schema.dropTable('stored_files').execute();
}
