import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../test-db.ts';

let test: TestDatabase;

const WHISKERS_PHOTO = 'a'.repeat(64);
const SCRATCHING_POST = 'b'.repeat(64);
const now = new Date('2026-10-31T10:00:00Z');

async function addFile(sha256: string) {
  await test.db
    .insertInto('stored_files')
    .values({
      sha256,
      backend: 'database',
      size_bytes: '5',
      stored_bytes: '5',
      media_type: 'image/png',
      created_at: now,
      touched_at: now,
    })
    .execute();
}

beforeAll(async () => {
  test = await createTestDatabase();
});

afterAll(async () => {
  await test.drop();
});

describe('stored file tables', () => {
  it('keeps one stored file with two uses, and registering a use twice changes nothing', async () => {
    await addFile(WHISKERS_PHOTO);
    const uses = [
      { sha256: WHISKERS_PHOTO, consumer: 'printer', ref_id: 'whiskers', role: 'photo' },
      { sha256: WHISKERS_PHOTO, consumer: 'printer', ref_id: 'mittens', role: 'photo' },
    ];
    await test.db.insertInto('file_usage').values(uses).execute();
    await test.db
      .insertInto('file_usage')
      .values(uses[0] ?? [])
      .onConflict((oc) => oc.doNothing())
      .execute();

    const rows = await test.db
      .selectFrom('file_usage')
      .select(['ref_id'])
      .where('sha256', '=', WHISKERS_PHOTO)
      .orderBy('ref_id')
      .execute();
    expect(rows.map((row) => row.ref_id)).toEqual(['mittens', 'whiskers']);

    const file = await test.db
      .selectFrom('stored_files')
      .selectAll()
      .where('sha256', '=', WHISKERS_PHOTO)
      .executeTakeFirstOrThrow();
    // pg returns bigint as a string.
    expect(file.size_bytes).toBe('5');
  });

  it('refuses to delete a file that is still used', async () => {
    await expect(
      test.db.deleteFrom('stored_files').where('sha256', '=', WHISKERS_PHOTO).execute(),
    ).rejects.toThrow(/foreign key/);
  });

  it('deletes the bytes row together with the file once no use is left', async () => {
    await addFile(SCRATCHING_POST);
    await test.db
      .insertInto('stored_file_bytes')
      .values({ sha256: SCRATCHING_POST, bytes: Buffer.from('paws!') })
      .execute();
    await test.db
      .insertInto('file_usage')
      .values({ sha256: SCRATCHING_POST, consumer: 'printer', ref_id: 'tiger', role: 'photo' })
      .execute();

    await test.db.deleteFrom('file_usage').where('sha256', '=', SCRATCHING_POST).execute();
    await test.db.deleteFrom('stored_files').where('sha256', '=', SCRATCHING_POST).execute();

    const left = await test.db
      .selectFrom('stored_file_bytes')
      .select('sha256')
      .where('sha256', '=', SCRATCHING_POST)
      .execute();
    expect(left).toEqual([]);
  });

  it('refuses a hash that is not 64 lowercase hex characters', async () => {
    await expect(
      test.db
        .insertInto('stored_files')
        .values({
          sha256: 'CAFE',
          backend: 'disk',
          size_bytes: '1',
          stored_bytes: '1',
          media_type: 'image/png',
          created_at: now,
          touched_at: now,
        })
        .execute(),
    ).rejects.toThrow(/stored_files_sha256_check|check constraint/);
  });

  it('refuses a backend that does not exist', async () => {
    await expect(
      test.db
        .insertInto('stored_files')
        .values({
          sha256: 'c'.repeat(64),
          // A backend the types do not allow, to see that the database refuses it too.
          backend: 's3' as 'disk',
          size_bytes: '1',
          stored_bytes: '1',
          media_type: 'image/png',
          created_at: now,
          touched_at: now,
        })
        .execute(),
    ).rejects.toThrow(/check constraint/);
  });
});
