import { Readable } from 'node:stream';
import { sql } from 'kysely';
import pg from 'pg';
import { afterEach, describe, expect, it } from 'vitest';
import {
  clearFirstStart,
  inspectFarm,
  isKnownMigration,
  lastAppliedMigration,
  otherConnections,
} from './farm-backup.ts';
import type { FileKind } from './files/kind.ts';
import { MIGRATIONS } from './migrations.ts';
import { PartRepository } from './parts.ts';
import { PrinterRepository } from './printers.ts';
import {
  createTestDatabase,
  createTestFiles,
  insertOldUser,
  type TestDatabase,
} from './test-db.ts';

const KEY = Buffer.alloc(32, 7);
const LATEST = Object.keys(MIGRATIONS).at(-1);
const NOTE: FileKind = {
  name: 'note',
  maxBytes: 1024,
  headBytes: 0,
  detect: () => 'text/plain',
  defaultBackend: 'disk',
};

let test: TestDatabase;
const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await test.drop();
});

async function filesFor(db: TestDatabase) {
  const files = await createTestFiles(db.db);
  cleanups.push(files.remove);
  return files.files;
}

describe('lastAppliedMigration', () => {
  it('names the newest migration of a migrated database', async () => {
    test = await createTestDatabase();
    expect(await lastAppliedMigration(test.db)).toBe(LATEST);
  });

  it('is null for a database without tables', async () => {
    test = await createTestDatabase({ empty: true });
    expect(await lastAppliedMigration(test.db)).toBeNull();
  });
});

describe('isKnownMigration', () => {
  it('knows the migrations of this build only', () => {
    expect(isKnownMigration(LATEST as string)).toBe(true);
    expect(isKnownMigration('9999-from-the-future')).toBe(false);
  });
});

describe('inspectFarm', () => {
  it('sees a database without tables', async () => {
    test = await createTestDatabase({ empty: true });
    expect(await inspectFarm(test.db)).toEqual({ state: 'no_tables' });
  });

  it('takes a farm after its first start, with the bootstrap admin, for empty', async () => {
    test = await createTestDatabase();
    expect(await inspectFarm(test.db)).toEqual({ state: 'first_start' });
    await insertOldUser(test.db, 'whiskers', ['admin']);
    expect(await inspectFarm(test.db)).toEqual({ state: 'first_start' });
  });

  it('sees data in a second user', async () => {
    test = await createTestDatabase();
    await insertOldUser(test.db, 'whiskers', ['admin']);
    await insertOldUser(test.db, 'mittens', []);
    expect(await inspectFarm(test.db)).toEqual({ state: 'holds_data', reason: 'users: 2' });
  });

  it('sees data in a printer', async () => {
    test = await createTestDatabase();
    const printers = new PrinterRepository(test.db, KEY, await filesFor(test));
    await printers.create({
      name: 'Luna',
      adapter: 'moonraker',
      baseUrl: 'http://127.0.0.1:17101',
      apiKey: null,
    });
    expect(await inspectFarm(test.db)).toEqual({ state: 'holds_data', reason: 'printers: 1' });
  });

  it('sees data in a stored file', async () => {
    test = await createTestDatabase();
    const files = await filesFor(test);
    await files.put(Readable.from([Buffer.from('feed the cat')]), NOTE);
    expect(await inspectFarm(test.db)).toEqual({ state: 'holds_data', reason: 'stored_files: 1' });
  });

  it('sees data in a part', async () => {
    test = await createTestDatabase();
    await new PartRepository(test.db, await filesFor(test)).create('Handle');
    expect(await inspectFarm(test.db)).toEqual({ state: 'holds_data', reason: 'parts: 1' });
  });

  it('refuses tables that are not a farm', async () => {
    test = await createTestDatabase({ empty: true });
    await sql`create table cats (name text)`.execute(test.db);
    expect(await inspectFarm(test.db)).toEqual({
      state: 'holds_data',
      reason: 'tables that are not a plastic-barrel farm',
    });
  });
});

describe('clearFirstStart', () => {
  it('leaves the database without tables', async () => {
    test = await createTestDatabase();
    await clearFirstStart(test.db);
    expect(await inspectFarm(test.db)).toEqual({ state: 'no_tables' });
  });
});

describe('otherConnections', () => {
  it('counts connections to the database other than its own', async () => {
    test = await createTestDatabase({ empty: true });
    expect(await otherConnections(test.db)).toBe(0);
    const other = new pg.Client({ connectionString: test.url });
    await other.connect();
    try {
      expect(await otherConnections(test.db)).toBe(1);
    } finally {
      await other.end();
    }
  });
});
