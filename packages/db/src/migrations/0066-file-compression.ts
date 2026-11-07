import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

const TABLE =
  'One row per unique stored content, addressed by the SHA-256 of its bytes (file storage design, section 1). The same bytes are stored once, whoever uses them. A row goes when no use is left.';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('stored_files')
    .addColumn('stored_bytes', 'bigint')
    .addColumn('zstd_level', 'smallint')
    .execute();
  await sql`update stored_files set stored_bytes = size_bytes`.execute(db);
  await db.schema
    .alterTable('stored_files')
    .alterColumn('stored_bytes', (col) => col.setNotNull())
    .execute();
  await describeTable(db, 'stored_files', TABLE, {
    sha256: 'Primary key. SHA-256 of the plain bytes, 64 lowercase hex characters.',
    size_bytes: 'Size of the plain file in bytes.',
    stored_bytes: 'Size of the bytes the backend holds; equal to `size_bytes` for a plain file.',
    zstd_level: 'The zstd level the bytes were compressed at; null for a plain file.',
  });
}

export async function down(db: Kysely<unknown>): Promise<void> {
  const { rows } = await sql<{ n: string }>`
    select count(*) as n from stored_files where zstd_level is not null`.execute(db);
  const compressed = Number(rows[0]?.n ?? 0);
  if (compressed > 0) {
    throw new Error(
      `${compressed} stored files are compressed and an older version cannot read them. Turn gcode compression off and run Repack before going back.`,
    );
  }
  await db.schema
    .alterTable('stored_files')
    .dropColumn('stored_bytes')
    .dropColumn('zstd_level')
    .execute();
  await describeTable(db, 'stored_files', TABLE, {
    sha256: 'Primary key. SHA-256 of the bytes, 64 lowercase hex characters.',
    size_bytes: 'Size in bytes.',
  });
}
