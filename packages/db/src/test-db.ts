import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Clock, systemClock } from '@plastic-barrel/core';
import { type Kysely, sql } from 'kysely';
import pg from 'pg';
import { createDatabase, type Database } from './database.ts';
import { DatabaseBackend } from './files/database-backend.ts';
import { DiskBackend } from './files/disk.ts';
import { type FilePolicy, FileStore } from './files/store.ts';
import { migrateTo, migrateToLatest } from './migrations.ts';

const DEFAULT_URL = 'postgres://postgres:postgres@127.0.0.1:54329/postgres';

export interface TestDatabase {
  db: Kysely<Database>;
  drop(): Promise<void>;
}

export interface TestDatabaseOptions {
  /** Stop at this migration instead of the latest, to fill old tables before migrating further. */
  migrateTo?: string;
}

/** A throwaway, migrated database for one test file. Needs the development database (`pnpm db:up`). */
export async function createTestDatabase(options: TestDatabaseOptions = {}): Promise<TestDatabase> {
  const adminUrl = process.env.TEST_DATABASE_URL ?? DEFAULT_URL;
  const admin = new pg.Client({ connectionString: adminUrl });
  try {
    await admin.connect();
  } catch (error) {
    throw new Error(
      `Cannot reach the test database at ${adminUrl}. Start the development database with \`pnpm db:up\`.`,
      { cause: error },
    );
  }
  const name = `pb_test_${randomBytes(6).toString('hex')}`;
  await admin.query(`create database ${name}`);
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  const db = createDatabase(url.toString());
  if (options.migrateTo === undefined) await migrateToLatest(db);
  else await migrateTo(db, options.migrateTo);
  return {
    db,
    async drop() {
      await db.destroy();
      // The pool resolves before its sockets are gone. Dropping with FORCE right away kills those
      // backends, and the dying client raises an uncaught FATAL error, so wait for them first.
      for (let i = 0; i < 100; i++) {
        const { rows } = await admin.query(
          'select count(*)::int as n from pg_stat_activity where datname = $1',
          [name],
        );
        if (rows[0]?.n === 0) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await admin.query(`drop database if exists ${name} with (force)`);
      await admin.end();
    },
  };
}

/**
 * Inserts a user with plain SQL, so it works on a database left at an older migration, where the
 * repository's queries may not fit the tables yet. Returns the user id.
 */
export async function insertOldUser(
  db: Kysely<Database>,
  username: string,
  roles: string[],
): Promise<string> {
  const { rows } = await sql<{ id: string }>`insert into users (username, password_hash)
    values (${username}, 'hash') returning id`.execute(db);
  const id = rows[0]?.id as string;
  for (const role of roles) {
    await sql`insert into user_roles (user_id, role) values (${id}, ${role})`.execute(db);
  }
  return id;
}

export interface TestFiles {
  files: FileStore;
  disk: DiskBackend;
  /** The folder of the disk backend, removed by `remove`. */
  dir: string;
  remove(): Promise<void>;
}

/**
 * A file store over `db` with a disk backend in a fresh temporary folder. By default new files go
 * to their kind's backend, there is no reserve, and the disk reports a terabyte free.
 */
export async function createTestFiles(
  db: Kysely<Database>,
  options: { clock?: Clock; policy?: Partial<FilePolicy>; freeBytes?: number } = {},
): Promise<TestFiles> {
  const dir = await mkdtemp(join(tmpdir(), 'pb-files-'));
  const bsize = 4096;
  const free = options.freeBytes ?? 2 ** 40;
  const disk = new DiskBackend({
    dir,
    statfs: async () => ({ bavail: Math.floor(free / bsize), blocks: 2 ** 30, bsize }),
  });
  await disk.prepare();
  const files = new FileStore({
    db,
    backends: [disk, new DatabaseBackend(db)],
    clock: options.clock ?? systemClock,
    policy: {
      backendFor: async () => null,
      reserveBytes: async () => 0,
      ...options.policy,
    },
  });
  return { files, disk, dir, remove: () => rm(dir, { recursive: true, force: true }) };
}

export { type SeededCatalog, seedCatalog, seedDevelopment } from './test-fixtures/catalog.ts';

/** A finished run with nothing on it, for stock movements that need one to point at. */
export async function seedRun(db: Kysely<Database>, id: string): Promise<void> {
  await db
    .insertInto('print_runs')
    .values({
      id,
      printer_id: null,
      printer_name: 'Luna',
      version_id: null,
      source: 'manager',
      started_by: null,
      path: null,
      state: 'ended',
      yields: '{}',
      created_at: new Date(0),
    })
    .execute();
}
