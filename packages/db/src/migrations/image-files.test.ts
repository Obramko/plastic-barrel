import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrateTo } from '../migrations.ts';
import { createTestDatabase, type TestDatabase } from '../test-db.ts';

const BEFORE = '0028-config-files';
const AFTER = '0029-image-files';

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const png = (text: string) => Buffer.concat([Buffer.from(PNG), Buffer.from(text)]);
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const blob = (dir: string, hash: string) =>
  join(dir, 'blobs', hash.slice(0, 2), hash.slice(2, 4), hash);

const SCRATCHING_POST = png('scratching post');
const LASER_MOUSE = png('laser mouse');
const YARN_BALL = png('yarn ball');

let test: TestDatabase | undefined;

/** The database of the running test. */
function db() {
  if (test === undefined) throw new Error('No test database');
  return test.db;
}
let filesDir: string;

beforeEach(async () => {
  filesDir = await mkdtemp(join(tmpdir(), 'pb-image-files-'));
});

afterEach(async () => {
  await test?.drop();
  test = undefined;
  await rm(filesDir, { recursive: true, force: true });
});

async function image(bytes: Buffer, hash = sha(bytes)): Promise<string> {
  await sql`insert into images (id, media_type, bytes) values (${hash}, 'image/png', ${bytes})`.execute(
    db(),
  );
  return hash;
}

async function printer(name: string, imageId: string | null): Promise<string> {
  const { rows } = await sql<{
    id: string;
  }>`insert into printers (name, adapter, base_url, image_id)
    values (${name}, 'moonraker', 'http://cat.local', ${imageId}) returning id`.execute(db());
  return rows[0]?.id as string;
}

async function model(name: string, imageId: string | null): Promise<string> {
  const { rows } = await sql<{ id: string }>`insert into printer_models
      (vendor, name, bed_polygon, max_height, image_id)
    values ('Cat Works', ${name}, '[[0,0],[200,0],[200,200],[0,200]]', 200, ${imageId})
    returning id`.execute(db());
  return rows[0]?.id as string;
}

async function count(table: string): Promise<number> {
  const { rows } = await sql<{
    n: number;
  }>`select count(*)::int as n from ${sql.table(table)}`.execute(db());
  return rows[0]?.n ?? 0;
}

async function farm() {
  const post = await image(SCRATCHING_POST);
  const mouse = await image(LASER_MOUSE);
  const yarn = await image(YARN_BALL);
  const mittens = await printer('Mittens', post);
  const whiskers = await printer('Whiskers', post);
  const pouncer = await model('Pouncer 3', mouse);
  return { post, mouse, yarn, mittens, whiskers, pouncer };
}

describe('migration 0029-image-files', () => {
  it('writes every picture to the volume and points the rows at the stored files', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const { post, mouse, yarn, mittens, whiskers, pouncer } = await farm();

    await migrateTo(test.db, AFTER, { filesDir });

    for (const [hash, bytes] of [
      [post, SCRATCHING_POST],
      [mouse, LASER_MOUSE],
      [yarn, YARN_BALL],
    ] as const) {
      expect(await readFile(blob(filesDir, hash))).toEqual(bytes);
    }
    expect(await readdir(join(filesDir, 'tmp'))).toEqual([]);
    const files = await sql<{
      sha256: string;
      backend: string;
      size_bytes: string;
      media_type: string;
    }>`
      select sha256, backend, size_bytes, media_type from stored_files order by sha256`.execute(
      test.db,
    );
    expect(files.rows).toHaveLength(3);
    expect(
      files.rows.every((row) => row.backend === 'disk' && row.media_type === 'image/png'),
    ).toBe(true);
    const uses = await sql`select sha256, consumer, ref_id, role from file_usage`.execute(test.db);
    expect(uses.rows).toHaveLength(3);
    expect(uses.rows).toEqual(
      expect.arrayContaining([
        { sha256: post, consumer: 'printer', ref_id: mittens, role: 'photo' },
        { sha256: post, consumer: 'printer', ref_id: whiskers, role: 'photo' },
        { sha256: mouse, consumer: 'printer_model', ref_id: pouncer, role: 'photo' },
      ]),
    );
    // The rows point at the stored files now: a used one cannot go.
    await sql`delete from file_usage`.execute(test.db);
    await expect(
      sql`delete from stored_files where sha256 = ${post}`.execute(test.db),
    ).rejects.toThrow();
    // The old table stays until a later migration checks it.
    expect(await count('images')).toBe(3);
  });

  it('refuses to move pictures without the files folder and changes nothing', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    await farm();
    await expect(migrateTo(test.db, AFTER)).rejects.toThrow('PB_FILES_DIR must be set');
    expect(await count('stored_files')).toBe(0);
    expect(await count('file_usage')).toBe(0);
  });

  it('migrates a database without pictures without the files folder', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    await printer('Mittens', null);
    await migrateTo(test.db, AFTER);
    expect(await count('stored_files')).toBe(0);
  });

  it('finishes after a crash that left a broken copy and a stray temporary file', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const { post, mouse } = await farm();
    await mkdir(dirname(blob(filesDir, post)), { recursive: true });
    await writeFile(blob(filesDir, post), 'half a scratching po');
    await mkdir(dirname(blob(filesDir, mouse)), { recursive: true });
    await writeFile(blob(filesDir, mouse), LASER_MOUSE);
    await mkdir(join(filesDir, 'tmp'), { recursive: true });
    await writeFile(join(filesDir, 'tmp', 'migrate-0123456789abcdef'), 'half');

    await migrateTo(test.db, AFTER, { filesDir });

    expect(await readFile(blob(filesDir, post))).toEqual(SCRATCHING_POST);
    expect(await readFile(blob(filesDir, mouse))).toEqual(LASER_MOUSE);
    expect(await count('stored_files')).toBe(3);
  });

  it('stops when a picture does not match its address', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    await image(SCRATCHING_POST, sha(LASER_MOUSE));
    await expect(migrateTo(test.db, AFTER, { filesDir })).rejects.toThrow(
      'does not match its SHA-256',
    );
    expect(await count('stored_files')).toBe(0);
  });

  it('finishes on a second run after a failure halfway through', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const { post, mouse, yarn } = await farm();
    // Sorts after every other picture, so the copies of the others are on the volume when it fails.
    await image(png('torn feather'), 'f'.repeat(64));
    await expect(migrateTo(test.db, AFTER, { filesDir })).rejects.toThrow(
      'does not match its SHA-256',
    );
    expect(await readFile(blob(filesDir, yarn))).toEqual(YARN_BALL);
    expect(await count('stored_files')).toBe(0);

    await sql`delete from images where id = ${'f'.repeat(64)}`.execute(test.db);
    await migrateTo(test.db, AFTER, { filesDir });

    expect(await count('stored_files')).toBe(3);
    expect(await count('images')).toBe(3);
    for (const [hash, bytes] of [
      [post, SCRATCHING_POST],
      [mouse, LASER_MOUSE],
    ] as const) {
      expect(await readFile(blob(filesDir, hash))).toEqual(bytes);
    }
  });

  it('moves back down, restoring pictures stored after the move', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const { post, mittens } = await farm();
    await migrateTo(test.db, AFTER, { filesDir });
    // A photo uploaded after the move lives only on the volume.
    const ball = png('new ball');
    const ballHash = sha(ball);
    await mkdir(dirname(blob(filesDir, ballHash)), { recursive: true });
    await writeFile(blob(filesDir, ballHash), ball);
    await sql`insert into stored_files (sha256, backend, size_bytes, media_type, created_at, touched_at)
      values (${ballHash}, 'disk', ${ball.length}, 'image/png', now(), now())`.execute(test.db);
    await sql`update printers set image_id = ${ballHash} where id = ${mittens}`.execute(test.db);
    await sql`delete from file_usage where consumer = 'printer' and ref_id = ${mittens}`.execute(
      test.db,
    );
    await sql`insert into file_usage (sha256, consumer, ref_id, role)
      values (${ballHash}, 'printer', ${mittens}, 'photo')`.execute(test.db);

    await migrateTo(test.db, BEFORE, { filesDir });

    const restored = await sql<{
      bytes: Buffer;
    }>`select bytes from images where id = ${ballHash}`.execute(test.db);
    expect(restored.rows[0]?.bytes).toEqual(ball);
    expect(await count('file_usage')).toBe(0);
    expect(await count('stored_files')).toBe(0);
    // The rows point at images again.
    await expect(sql`delete from images where id = ${post}`.execute(test.db)).rejects.toThrow();
  });

  it('refuses to move down when a picture stored since the move cannot be read back', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const { mittens } = await farm();
    await migrateTo(test.db, AFTER, { filesDir });
    const ball = png('new ball');
    await sql`insert into stored_files (sha256, backend, size_bytes, media_type, created_at, touched_at)
      values (${sha(ball)}, 'disk', ${ball.length}, 'image/png', now(), now())`.execute(test.db);
    await sql`update printers set image_id = ${sha(ball)} where id = ${mittens}`.execute(test.db);
    await sql`update file_usage set sha256 = ${sha(ball)}
      where consumer = 'printer' and ref_id = ${mittens}`.execute(test.db);

    await expect(migrateTo(test.db, BEFORE)).rejects.toThrow(/could not be read back/);

    const { rows } = await sql<{ image_id: string }>`select image_id from printers
      where id = ${mittens}`.execute(test.db);
    expect(rows[0]?.image_id).toBe(sha(ball));
  });

  it('moves large pictures without holding many of them in memory', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const MiB = 1024 * 1024;
    // Thirty-two pictures of 8 MiB each, made in the database: 256 MiB in all.
    await sql`insert into images (id, media_type, bytes)
      select encode(sha256(b), 'hex'), 'image/png', b from (
        select ${Buffer.from(PNG)}::bytea || convert_to(repeat(md5(n::text), 262144), 'UTF8') as b
        from generate_series(1, 32) n
      ) pictures`.execute(test.db);
    const used = () => {
      const memory = process.memoryUsage();
      return memory.heapUsed + memory.arrayBuffers;
    };
    const start = used();
    let peak = start;
    const sampler = setInterval(() => {
      peak = Math.max(peak, used());
    }, 1);
    try {
      await migrateTo(test.db, AFTER, { filesDir });
    } finally {
      clearInterval(sampler);
    }
    expect(await count('stored_files')).toBe(32);
    // Holding them all would take 256 MiB as buffers alone. One at a time leaves only what the
    // collector has not taken yet.
    expect(peak - start).toBeLessThan(224 * MiB);
  }, 60_000);
});
