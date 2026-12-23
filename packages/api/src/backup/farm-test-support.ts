/**
 * Test support for backup and restore: farms with data in a database and a folder of their own, and
 * digests to compare two of them. Each test file that imports it calls `useFarms` once.
 */
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { Readable, Writable } from 'node:stream';
import type { Clock } from '@plastic-barrel/core';
import type { Database } from '@plastic-barrel/db';
import { createDatabase, PrinterRepository } from '@plastic-barrel/db';
import {
  createTestDatabase,
  createTestFiles,
  insertOldUser,
  seedCatalog,
  type TestDatabase,
} from '@plastic-barrel/db/testing';
import { type Kysely, sql } from 'kysely';
import { afterAll, afterEach, beforeAll } from 'vitest';
import { backupFarm, type FarmLocation, restoreFarm } from './farm-backup.ts';
import { type PgTools, pgTools } from './pg-tools-support.ts';

export const KEY = Buffer.alloc(32, 7);
export const CREATED = new Date('2026-11-08T14:30:00Z');
export const clock: Clock = { now: () => CREATED };

let tools: PgTools;
const cleanups: Array<() => Promise<void>> = [];

/** Removes what the farms of a test left behind, also in the middle of one. */
export async function cleanUp(): Promise<void> {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
}

export function onCleanUp(cleanup: () => Promise<void>): void {
  cleanups.push(cleanup);
}

/** Finds the PostgreSQL tools before the tests of a file and cleans up after each of them. */
export function useFarms(): void {
  beforeAll(async () => {
    tools = await pgTools();
  });
  afterAll(async () => {
    await tools.remove();
  });
  // A test drops up to three databases, and each drop may wait 5 s on a busy machine.
  afterEach(cleanUp, 30_000);
}

/** The environment that finds `pg_dump` and `pg_restore`. */
export function toolsEnv(): NodeJS.ProcessEnv {
  return tools.env;
}

/**
 * Runs `use` on a connection of its own and waits until the connection is gone, so that a restore
 * afterwards does not take it for a running server.
 */
export async function query<T>(url: string, use: (db: Kysely<Database>) => Promise<T>): Promise<T> {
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

export async function database(options: { empty?: boolean } = {}): Promise<TestDatabase> {
  const test = await createTestDatabase(options);
  cleanups.push(test.drop);
  return test;
}

export async function folder(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'pb-farm-files-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * A farm with a catalog, sliced files on the disk and a printer with an API key. Nothing stays
 * connected to its database, so it can be replaced.
 */
export async function seededFarm(): Promise<{ test: TestDatabase; farm: FarmLocation }> {
  const test = await database();
  const filesDir = await query(test.url, async (db) => {
    const stored = await createTestFiles(db);
    cleanups.push(stored.remove);
    await stored.disk.claim(db);
    await seedCatalog(db, stored.files);
    await insertOldUser(db, 'whiskers', ['admin']);
    await insertOldUser(db, 'mittens', []);
    await new PrinterRepository(db, KEY, stored.files).create({
      name: 'Luna',
      adapter: 'moonraker',
      baseUrl: 'http://127.0.0.1:17101',
      apiKey: 'luna-api-key',
    });
    return stored.dir;
  });
  return { test, farm: { databaseUrl: test.url, secretKey: KEY, filesDir } };
}

export async function emptyFarm(): Promise<{ test: TestDatabase; farm: FarmLocation }> {
  const test = await database({ empty: true });
  return { test, farm: { databaseUrl: test.url, secretKey: KEY, filesDir: await folder() } };
}

export async function backup(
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
    env: options.env ?? toolsEnv(),
    withKey: options.withKey ?? false,
  });
  return Buffer.concat(chunks);
}

export function restore(
  farm: FarmLocation,
  archive: Buffer,
  options: Omit<NonNullable<Parameters<typeof restoreFarm>[2]>, 'env'> = {},
) {
  return restoreFarm(farm, Readable.from([archive]), { env: toolsEnv(), ...options });
}

/** The printer key of the farm's one printer, read with `key`. */
export async function printerKey(test: TestDatabase, key: Buffer): Promise<string | null> {
  const stored = await createTestFiles(test.db);
  cleanups.push(stored.remove);
  const printers = new PrinterRepository(test.db, key, stored.files);
  const [luna] = await printers.list();
  return printers.getSecret(luna?.id as string);
}

/** A digest of every table's rows, to compare two databases. */
export function tableDigests(test: TestDatabase): Promise<Record<string, string>> {
  return query(test.url, async (db) => {
    const { rows } = await sql<{ name: string }>`
      select tablename as name from pg_tables where schemaname = 'public' order by tablename`.execute(
      db,
    );
    const digests: Record<string, string> = {};
    for (const { name } of rows) {
      // The note a restore leaves for the next start is not part of the farm.
      const kept = name === 'system_state' ? sql`where key <> 'restored'` : sql``;
      const result = await sql<{ digest: string | null; n: number }>`
        select md5(string_agg(t::text, E'\\n' order by t::text)) as digest, count(*)::int as n
        from ${sql.table(name)} t ${kept}`.execute(db);
      digests[name] = `${result.rows[0]?.n}:${result.rows[0]?.digest}`;
    }
    return digests;
  });
}

/** Each file under `dir` but `tmp/`, with the SHA-256 of its bytes. */
export async function fileDigests(dir: string): Promise<Record<string, string>> {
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
