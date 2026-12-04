import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

const TABLE =
  'One row per unique stored content, addressed by the SHA-256 of its bytes (file storage design, section 1). The same bytes are stored once, whoever uses them. A row goes when no use is left.';

const describeBackend = (list: string) => ({
  backend: `Name of the storage backend that holds the bytes: ${list}.`,
});

/**
 * A stored file may keep no bytes of its own and be built from another stored file when it is read
 * (12.4bm): a plate version's marked copy is its original with one line added, so the farm keeps
 * the original alone. Existing copies are merged at start, where the bytes can be checked.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table stored_files drop constraint stored_files_backend_check`.execute(db);
  await sql`
    alter table stored_files add constraint stored_files_backend_check
    check (backend in ('disk', 'database', 'built'))
  `.execute(db);
  await describeTable(
    db,
    'stored_files',
    TABLE,
    describeBackend(
      '`disk` (a volume), `database` (`stored_file_bytes`) or `built` (none: `built_files` says how they are made from another file)',
    ),
  );

  await db.schema
    .createTable('built_files')
    .addColumn('sha256', 'text', (col) =>
      col.primaryKey().references('stored_files.sha256').onDelete('cascade'),
    )
    .addColumn('source_sha256', 'text', (col) =>
      col.notNull().references('stored_files.sha256').onDelete('restrict'),
    )
    .addColumn('recipe', 'text', (col) => col.notNull())
    .addColumn('argument', 'text', (col) => col.notNull())
    .addCheckConstraint('built_files_not_itself', sql`sha256 <> source_sha256`)
    .execute();
  await db.schema
    .createIndex('built_files_source_idx')
    .on('built_files')
    .column('source_sha256')
    .execute();
  await describeTable(
    db,
    'built_files',
    'How the bytes of a stored file with backend `built` are made when it is read (12.4bm): another stored file run through a recipe. The source cannot go while a built file needs it.',
    {
      sha256:
        'The built file, a row of `stored_files`; its hash and size are those of the built bytes.',
      source_sha256: 'The stored file whose plain bytes the recipe reads.',
      recipe:
        'The name of the code that makes the bytes, such as `version-marker-1` (the plate version marker). A recipe never changes its output; a changed one takes a new name.',
      argument: 'What the recipe needs besides the source, such as the plate version id.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  const { rows } = await sql<{ n: string }>`
    select count(*) as n from stored_files where backend = 'built'`.execute(db);
  const built = Number(rows[0]?.n ?? 0);
  if (built > 0) {
    throw new Error(
      `${built} stored files are built from other files when they are read, and an older version cannot build them. Restore a farm backup taken before the upgrade instead.`,
    );
  }
  await db.schema.dropTable('built_files').execute();
  await sql`alter table stored_files drop constraint stored_files_backend_check`.execute(db);
  await sql`
    alter table stored_files add constraint stored_files_backend_check
    check (backend in ('disk', 'database'))
  `.execute(db);
  await describeTable(
    db,
    'stored_files',
    TABLE,
    describeBackend('`disk` (a volume) or `database` (`stored_file_bytes`)'),
  );
}
