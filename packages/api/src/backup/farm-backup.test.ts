import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { Readable, Writable } from 'node:stream';
import type { Clock } from '@plastic-barrel/core';
import type { Database } from '@plastic-barrel/db';
import { createDatabase, DiskBackend, PrinterRepository } from '@plastic-barrel/db';
import {
  createTestDatabase,
  createTestFiles,
  insertOldUser,
  seedCatalog,
  type TestDatabase,
} from '@plastic-barrel/db/testing';
import { type Kysely, sql } from 'kysely';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  BackupRefused,
  backupFarm,
  checkArchive,
  type FarmLocation,
  keyFingerprint,
  type Manifest,
  restoreFarm,
} from './farm-backup.ts';
import { type PgTools, pgTools } from './pg-tools-support.ts';
import { TarReader, TarWriter } from './tar.ts';

const KEY = Buffer.alloc(32, 7);
const OTHER_KEY = Buffer.alloc(32, 9);
const CREATED = new Date('2026-11-08T14:30:00Z');
const clock: Clock = { now: () => CREATED };

let tools: PgTools;
const cleanups: Array<() => Promise<void>> = [];

beforeAll(async () => {
  tools = await pgTools();
});

afterAll(async () => {
  await tools.remove();
});

// A test drops up to three databases, and each drop may wait 5 s on a busy machine.
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
}, 30_000);

/**
 * Runs `use` on a connection of its own and waits until the connection is gone, so that a restore
 * afterwards does not take it for a running server.
 */
async function query<T>(url: string, use: (db: Kysely<Database>) => Promise<T>): Promise<T> {
  const db = createDatabase(url, 1);
  try {
    return await use(db);
  } finally {
    await db.destroy();
    const name = new URL(url).pathname.slice(1);
    const admin = new URL(url);
    admin.pathname = '/postgres';
    const watcher = createDatabase(admin.toString(), 1);
    try {
      for (let i = 0; i < 100; i++) {
        const { rows } = await sql<{ n: number }>`select count(*)::int as n from pg_stat_activity
          where datname = ${name}`.execute(watcher);
        if (rows[0]?.n === 0) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    } finally {
      await watcher.destroy();
    }
  }
}

async function database(options: { empty?: boolean } = {}): Promise<TestDatabase> {
  const test = await createTestDatabase(options);
  cleanups.push(test.drop);
  return test;
}

async function folder(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'pb-farm-files-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** A farm with a catalog, sliced files on the disk and a printer with an API key. */
async function seededFarm(): Promise<{ test: TestDatabase; farm: FarmLocation }> {
  const test = await database();
  const stored = await createTestFiles(test.db);
  cleanups.push(stored.remove);
  await stored.disk.claim(test.db);
  await seedCatalog(test.db, stored.files);
  await insertOldUser(test.db, 'whiskers', ['admin']);
  await insertOldUser(test.db, 'mittens', []);
  await new PrinterRepository(test.db, KEY, stored.files).create({
    name: 'Luna',
    adapter: 'moonraker',
    baseUrl: 'http://127.0.0.1:17101',
    apiKey: 'luna-api-key',
  });
  return { test, farm: { databaseUrl: test.url, secretKey: KEY, filesDir: stored.dir } };
}

async function emptyFarm(): Promise<{ test: TestDatabase; farm: FarmLocation }> {
  const test = await database({ empty: true });
  return { test, farm: { databaseUrl: test.url, secretKey: KEY, filesDir: await folder() } };
}

async function backup(
  farm: FarmLocation,
  options: { withKey?: boolean; env?: NodeJS.ProcessEnv; chunks?: Buffer[] } = {},
): Promise<Buffer> {
  const chunks = options.chunks ?? [];
  const out = new Writable({
    write(chunk, _encoding, done) {
      chunks.push(chunk);
      done();
    },
  });
  await backupFarm(farm, out, {
    clock,
    env: options.env ?? tools.env,
    withKey: options.withKey ?? false,
  });
  return Buffer.concat(chunks);
}

function restore(
  farm: FarmLocation,
  archive: Buffer,
  options: { archiveKey?: Buffer } = {},
): Promise<Manifest> {
  return restoreFarm(farm, Readable.from([archive]), { env: tools.env, ...options });
}

async function manifestOf(archive: Buffer): Promise<Record<string, unknown>> {
  const reader = new TarReader(Readable.from([archive]));
  await reader.next();
  return JSON.parse((await reader.readBody()).toString());
}

/** The printer key of the farm's one printer, read with `key`. */
async function printerKey(test: TestDatabase, key: Buffer): Promise<string | null> {
  const stored = await createTestFiles(test.db);
  cleanups.push(stored.remove);
  const printers = new PrinterRepository(test.db, key, stored.files);
  const [luna] = await printers.list();
  return printers.getSecret(luna?.id as string);
}

/** A digest of every table's rows, to compare two databases. */
function tableDigests(test: TestDatabase): Promise<Record<string, string>> {
  return query(test.url, async (db) => {
    const { rows } = await sql<{ name: string }>`
      select tablename as name from pg_tables where schemaname = 'public' order by tablename`.execute(
      db,
    );
    const digests: Record<string, string> = {};
    for (const { name } of rows) {
      const result = await sql<{ digest: string | null; n: number }>`
        select md5(string_agg(t::text, E'\\n' order by t::text)) as digest, count(*)::int as n
        from ${sql.table(name)} t`.execute(db);
      digests[name] = `${result.rows[0]?.n}:${result.rows[0]?.digest}`;
    }
    return digests;
  });
}

/** Each file under `dir` but `tmp/`, with the SHA-256 of its bytes. */
async function fileDigests(dir: string): Promise<Record<string, string>> {
  const digests: Record<string, string> = {};
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = relative(dir, join(entry.parentPath, entry.name));
    if (path.startsWith('tmp/')) continue;
    digests[path] = createHash('sha256')
      .update(await readFile(join(dir, path)))
      .digest('hex');
  }
  return digests;
}

/** A copy of the archive with each body passed through `edit` and `extra` entries at the end. */
async function copyArchive(
  archive: Buffer,
  edit: (name: string, body: Buffer) => Buffer,
  extra: Array<[string, Buffer]> = [],
): Promise<Buffer> {
  const reader = new TarReader(Readable.from([archive]));
  const chunks: Buffer[] = [];
  const out = new Writable({
    write(chunk, _encoding, done) {
      chunks.push(chunk);
      done();
    },
  });
  const writer = new TarWriter(out, CREATED);
  for (let entry = await reader.next(); entry !== null; entry = await reader.next()) {
    const body = edit(entry.name, await reader.readBody());
    await writer.add(entry.name, body.length, Readable.from([body]));
  }
  for (const [name, body] of extra) await writer.add(name, body.length, Readable.from([body]));
  await writer.finish();
  return Buffer.concat(chunks);
}

/** The archive with its manifest changed, as another build or a damaged copy would write it. */
function withManifest(
  archive: Buffer,
  change: (manifest: Record<string, unknown>) => Record<string, unknown>,
): Promise<Buffer> {
  return copyArchive(archive, (name, body) =>
    name === 'manifest.json'
      ? Buffer.from(JSON.stringify(change(JSON.parse(body.toString()))))
      : body,
  );
}

/** The archive with one more entry, as a crafted archive would have. */
function withEntry(archive: Buffer, name: string, body: string): Promise<Buffer> {
  return copyArchive(archive, (_name, same) => same, [[name, Buffer.from(body)]]);
}

async function entryNames(archive: Buffer): Promise<string[]> {
  const reader = new TarReader(Readable.from([archive]));
  const names: string[] = [];
  for (let entry = await reader.next(); entry !== null; entry = await reader.next()) {
    names.push(entry.name);
  }
  return names;
}

/**
 * A round trip runs pg_dump and pg_restore, through `docker run` where the machine has no
 * PostgreSQL 18 client, which takes seconds under load.
 */
const SLOW = { timeout: 30_000 };

describe('backup and restore', SLOW, () => {
  it('carries a farm into an empty one: every row and every file', async () => {
    const source = await seededFarm();
    await mkdir(join(source.farm.filesDir, 'tmp'), { recursive: true });
    await writeFile(join(source.farm.filesDir, 'tmp', 'half-uploaded'), 'G28');
    const archive = await backup(source.farm);

    const names = await entryNames(archive);
    expect(names.slice(0, 3)).toEqual([
      'manifest.json',
      'database.pgdump',
      'files/.plastic-barrel-volume',
    ]);
    expect(names.some((name) => name.startsWith('files/blobs/'))).toBe(true);
    expect(names.some((name) => name.startsWith('files/tmp/'))).toBe(false);

    const target = await emptyFarm();
    await restore(target.farm, archive);
    expect(await tableDigests(target.test)).toEqual(await tableDigests(source.test));
    expect(await fileDigests(target.farm.filesDir)).toEqual(
      await fileDigests(source.farm.filesDir),
    );
    // The restored farm reads its printer key and accepts its volume.
    const stored = await createTestFiles(target.test.db);
    cleanups.push(stored.remove);
    const printers = new PrinterRepository(target.test.db, KEY, stored.files);
    const [luna] = await printers.list();
    expect(await printers.getSecret(luna?.id as string)).toBe('luna-api-key');
    await new DiskBackend({ dir: target.farm.filesDir }).claim(target.test.db);
  });

  it('writes a manifest that names the build, the migration and the key', async () => {
    const source = await seededFarm();
    const reader = new TarReader(Readable.from([await backup(source.farm)]));
    await reader.next();
    const manifest = JSON.parse((await reader.readBody()).toString());
    expect(manifest).toEqual({
      format: 'plastic-barrel-backup',
      formatVersion: 1,
      appVersion: '0.0.0',
      createdAt: '2026-11-08T14:30:00.000Z',
      lastMigration: expect.stringMatching(/^\d{4}-/),
      secretKeyFingerprint: keyFingerprint(KEY),
    });
    expect(manifest.secretKeyFingerprint).toMatch(/^hmac-sha256:[0-9a-f]{64}$/);
    expect(manifest.secretKeyFingerprint).not.toContain(KEY.toString('hex'));
  });

  it('restores into a farm that has only been through a first start', async () => {
    const source = await seededFarm();
    const archive = await backup(source.farm);
    const target = await database();
    const filesDir = await folder();
    await query(target.url, async (db) => {
      await insertOldUser(db, 'whiskers', ['admin']);
      await new DiskBackend({ dir: filesDir }).claim(db);
    });
    await new DiskBackend({ dir: filesDir }).prepare();
    const farm = { databaseUrl: target.url, secretKey: KEY, filesDir };
    await restore(farm, archive);
    expect(await tableDigests(target)).toEqual(await tableDigests(source.test));
    expect(await fileDigests(filesDir)).toEqual(await fileDigests(source.farm.filesDir));
  });

  it('refuses a database that was never migrated', async () => {
    const { farm } = await emptyFarm();
    await expect(backup(farm)).rejects.toThrow(/has no migrations: nothing to back up/);
  });
});

describe('restore refuses', SLOW, () => {
  let archive: Buffer;

  beforeAll(async () => {
    tools ??= await pgTools();
    const source = await seededFarm();
    archive = await backup(source.farm);
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  }, 60_000);

  async function refusedWithNothingChanged(
    target: { test: TestDatabase; farm: FarmLocation },
    bytes: Buffer,
    message: RegExp,
    options: { archiveKey?: Buffer } = {},
  ): Promise<void> {
    const before = await tableDigests(target.test);
    const files = await fileDigests(target.farm.filesDir);
    await expect(restore(target.farm, bytes, options)).rejects.toThrow(message);
    expect(await tableDigests(target.test)).toEqual(before);
    expect(await fileDigests(target.farm.filesDir)).toEqual(files);
  }

  it('something that is not a farm archive', async () => {
    const target = await emptyFarm();
    const other = await withManifest(archive, () => ({ format: 'cat-photos' }));
    await refusedWithNothingChanged(target, other, /not a plastic-barrel backup/);
  });

  it('a format it does not know', async () => {
    const target = await emptyFarm();
    const newer = await withManifest(archive, (m) => ({ ...m, formatVersion: 2 }));
    await refusedWithNothingChanged(target, newer, /format 2.*knows format 1/);
  });

  it('an archive of a newer build', async () => {
    const target = await emptyFarm();
    const newer = await withManifest(archive, (m) => ({
      ...m,
      lastMigration: '9999-laser-mouse',
    }));
    await refusedWithNothingChanged(target, newer, /migration 9999-laser-mouse.*newer build/);
  });

  it('another secret key', async () => {
    const target = await emptyFarm();
    target.farm.secretKey = OTHER_KEY;
    await refusedWithNothingChanged(target, archive, /PB_SECRET_KEY.*does not match/);
  });

  it('a key given that is not the key of the archive', async () => {
    const target = await emptyFarm();
    target.farm.secretKey = OTHER_KEY;
    await refusedWithNothingChanged(target, archive, /not the key of the archive/, {
      archiveKey: Buffer.alloc(32, 3),
    });
  });

  it('a key in the manifest that does not match its fingerprint', async () => {
    const target = await emptyFarm();
    target.farm.secretKey = OTHER_KEY;
    const damaged = await withManifest(archive, (m) => ({
      ...m,
      secretKey: Buffer.alloc(32, 3).toString('base64'),
    }));
    await refusedWithNothingChanged(target, damaged, /key.*does not match its fingerprint/);
  });

  it('a farm that holds data', async () => {
    const test = await database();
    await query(test.url, async (db) => {
      await insertOldUser(db, 'whiskers', ['admin']);
      await insertOldUser(db, 'mittens', []);
    });
    const farm = { databaseUrl: test.url, secretKey: KEY, filesDir: await folder() };
    await refusedWithNothingChanged({ test, farm }, archive, /not empty.*users: 2/);
  });

  it('a files folder that holds files', async () => {
    const target = await emptyFarm();
    await mkdir(join(target.farm.filesDir, 'blobs'));
    await writeFile(join(target.farm.filesDir, 'blobs', 'stray'), 'meow');
    await refusedWithNothingChanged(target, archive, /PB_FILES_DIR.*holds files: blobs\/stray/);
  });

  it('while the server is connected', async () => {
    const target = await emptyFarm();
    // An idle pool keeps the connection its query opened, as a running server does.
    const server = createDatabase(target.test.url, 1);
    await sql`select 1`.execute(server);
    try {
      await refusedWithNothingChanged(target, archive, /connected.*stop the server/);
    } finally {
      await server.destroy();
    }
  });

  it('an archive that ends early, and leaves the farm empty', async () => {
    const target = await emptyFarm();
    const cut = archive.subarray(0, archive.length - 2048);
    await refusedWithNothingChanged(target, cut, /ends early/);
  });

  it('a path outside the files folder', async () => {
    const target = await emptyFarm();
    const crafted = await withEntry(archive, 'files/../escaped', 'meow');
    await refusedWithNothingChanged(target, crafted, /unsafe path files\/\.\.\/escaped/);
  });

  it('a path in tmp/, where the restore stages its files', async () => {
    const target = await emptyFarm();
    const crafted = await withEntry(archive, 'files/tmp/half-uploaded', 'G28');
    await refusedWithNothingChanged(target, crafted, /unsafe path files\/tmp\/half-uploaded/);
  });
});

describe('the encryption key', SLOW, () => {
  it('goes into the manifest only when asked for', async () => {
    const source = await seededFarm();
    expect(await manifestOf(await backup(source.farm))).not.toHaveProperty('secretKey');
    const manifest = await manifestOf(await backup(source.farm, { withKey: true }));
    expect(manifest.secretKey).toBe(KEY.toString('base64'));
    expect(manifest.secretKeyFingerprint).toBe(keyFingerprint(KEY));
  });

  it('in the archive lets a farm with another key restore it, its secrets re-encrypted', async () => {
    const source = await seededFarm();
    const archive = await backup(source.farm, { withKey: true });
    const target = await emptyFarm();
    target.farm.secretKey = OTHER_KEY;
    await restore(target.farm, archive);
    expect(await printerKey(target.test, OTHER_KEY)).toBe('luna-api-key');
  });

  it('given for an archive without one does the same', async () => {
    const source = await seededFarm();
    const archive = await backup(source.farm);
    const target = await emptyFarm();
    target.farm.secretKey = OTHER_KEY;
    await restore(target.farm, archive, { archiveKey: KEY });
    expect(await printerKey(target.test, OTHER_KEY)).toBe('luna-api-key');
  });
});

describe('the backup', SLOW, () => {
  it('sends the manifest before the database dump starts', async () => {
    const source = await seededFarm();
    const chunks: Buffer[] = [];
    // No pg_dump on PATH: the dump fails, after the manifest has gone out.
    const env = { ...tools.env, PATH: '/nonexistent' };
    await expect(backup(source.farm, { env, chunks })).rejects.toThrow(/pg_dump is not installed/);
    const sent = Buffer.concat(chunks);
    const reader = new TarReader(Readable.from([sent]));
    expect((await reader.next())?.name).toBe('manifest.json');
    expect(JSON.parse((await reader.readBody()).toString()).format).toBe('plastic-barrel-backup');
  });
});

describe('checkArchive', SLOW, () => {
  let archive: Buffer;
  let manifest: Manifest;

  beforeAll(async () => {
    tools ??= await pgTools();
    const source = await seededFarm();
    archive = await backup(source.farm);
    manifest = (await manifestOf(archive)) as unknown as Manifest;
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  }, 60_000);

  async function refusal(bytes: Buffer, expected?: Manifest): Promise<BackupRefused> {
    const error = await checkArchive(Readable.from([bytes]), expected).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BackupRefused);
    return error as BackupRefused;
  }

  it('reads a whole archive and answers its manifest', async () => {
    expect(await checkArchive(Readable.from([archive]), manifest)).toEqual(manifest);
  });

  it('refuses an archive that ends early', async () => {
    const error = await refusal(archive.subarray(0, archive.length - 2048));
    expect(error.code).toBe('backup_damaged');
    expect(error.message).toMatch(/ends early/);
  });

  it('refuses an unsafe path', async () => {
    const error = await refusal(await withEntry(archive, 'files/../escaped', 'meow'));
    expect(error.code).toBe('backup_damaged');
  });

  it('refuses an archive whose manifest is not the one expected', async () => {
    const other = await withManifest(archive, (m) => ({
      ...m,
      createdAt: '2026-11-09T00:00:00.000Z',
    }));
    expect((await refusal(other, manifest)).code).toBe('backup_changed');
  });

  it('refuses something that is not an archive', async () => {
    expect((await refusal(Buffer.from('meow'.repeat(400)))).code).toBe('not_a_backup');
  });
});
