import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { type Kysely, sql } from 'kysely';
import type { Database } from '../database.ts';
import type { DiskBackend } from './disk.ts';

const PAGE = 500;

/**
 * Puts back on the volume every picture that the disk lacks and `images`, the read-only copy kept by
 * migration 0029, still holds. Runs at start while that table exists; the release that drops it
 * drops this too. Reads one picture at a time.
 */
export async function refillFromOldPictures(
  db: Kysely<Database>,
  disk: DiskBackend,
): Promise<{ refilled: number; missing: number }> {
  const result = { refilled: 0, missing: 0 };
  const { rows: table } = await sql<{ name: string | null }>`
    select to_regclass('images')::text as name`.execute(db);
  if (table[0]?.name == null) return result;

  let after = '';
  for (;;) {
    const page = await db
      .selectFrom('stored_files')
      .select('sha256')
      .where('backend', '=', 'disk')
      .where('sha256', '>', after)
      .orderBy('sha256')
      .limit(PAGE)
      .execute();
    if (page.length === 0) break;
    for (const { sha256 } of page) {
      if (await disk.has(sha256)) continue;
      const { rows } = await sql<{ bytes: Buffer }>`
        select bytes from images where id = ${sha256}`.execute(db);
      const bytes = rows[0]?.bytes;
      if (bytes === undefined || createHash('sha256').update(bytes).digest('hex') !== sha256) {
        result.missing += 1;
        continue;
      }
      const staged = await disk.stage(Readable.from([bytes]));
      await staged.commit(sha256, db);
      result.refilled += 1;
    }
    after = page.at(-1)?.sha256 as string;
  }
  return result;
}
