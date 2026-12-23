import { Readable } from 'node:stream';
import { sql } from 'kysely';
import pg from 'pg';
import { afterEach, describe, expect, it } from 'vitest';
import { restoreNote } from './after-restore.ts';
import {
  commitRestore,
  inspectFarm,
  isKnownMigration,
  lastAppliedMigration,
  otherConnections,
  putBack,
  reencryptSecrets,
  setAside,
  setAsideFarm,
} from './farm-backup.ts';
import { FarmSecretRepository } from './farm-secrets.ts';
import type { FileKind } from './files/kind.ts';
import { MIGRATIONS } from './migrations.ts';
import { PartRepository } from './parts.ts';
import { PrinterRepository } from './printers.ts';
import { ENCRYPTED_COLUMNS } from './secrets.ts';
import { takeServerLock } from './server-lock.ts';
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
      reason: 'tables that are not a Plastic Barrel farm',
    });
  });
});

describe('setting a farm aside', () => {
  /** A farm with one part, set aside, and a newer one loaded in its place. */
  async function replaced(): Promise<void> {
    test = await createTestDatabase();
    await new PartRepository(test.db, await filesFor(test)).create('Handle');
    await setAside(test.db);
    expect(await inspectFarm(test.db)).toEqual({ state: 'no_tables' });
    await sql`create table system_state (key text primary key, value jsonb not null)`.execute(
      test.db,
    );
  }

  it('is undone whatever was loaded in its place', async () => {
    await replaced();
    expect(await setAsideFarm(test.db)).toBe(true);
    expect(await putBack(test.db)).toBe(true);
    expect(await inspectFarm(test.db)).toEqual({ state: 'holds_data', reason: 'parts: 1' });
    expect(await setAsideFarm(test.db)).toBe(false);
  });

  it('ends with the commit, which leaves a note for the next start and drops the old farm', async () => {
    await replaced();
    const note = { replaced: true, files: 'restore-1' };
    await commitRestore(test.db, note);
    expect(await restoreNote(test.db)).toEqual(note);
    expect(await setAsideFarm(test.db)).toBe(false);
    expect(await putBack(test.db)).toBe(false);
    expect(await restoreNote(test.db)).toEqual(note);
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

  it('leaves out the session that holds the server lock, which a restore takes itself', async () => {
    test = await createTestDatabase({ empty: true });
    const lock = await takeServerLock(test.url);
    try {
      expect(await otherConnections(test.db)).toBe(0);
    } finally {
      await lock.release();
    }
  });
});

describe('reencryptSecrets', () => {
  const NEW_KEY = Buffer.alloc(32, 9);

  it('moves a printer key and a farm secret from the archive key to the server key', async () => {
    test = await createTestDatabase();
    const stored = await createTestFiles(test.db);
    cleanups.push(stored.remove);
    const old = new PrinterRepository(test.db, KEY, stored.files);
    const luna = await old.create({
      name: 'Luna',
      adapter: 'moonraker',
      baseUrl: 'http://127.0.0.1:17101',
      apiKey: 'luna-api-key',
    });
    await old.create({
      name: 'Tom',
      adapter: 'moonraker',
      baseUrl: 'http://127.0.0.1:17102',
      apiKey: null,
    });
    await new FarmSecretRepository(test.db, KEY).set('github_token', 'ghp_catnip', new Date(0));

    expect(await reencryptSecrets(test.db, KEY, NEW_KEY)).toBe(2);

    const now = new PrinterRepository(test.db, NEW_KEY, stored.files);
    expect(await now.getSecret(luna.id)).toBe('luna-api-key');
    expect(await new FarmSecretRepository(test.db, NEW_KEY).get('github_token')).toBe('ghp_catnip');
  });

  it('changes nothing when a secret does not open with the archive key', async () => {
    test = await createTestDatabase();
    const secrets = new FarmSecretRepository(test.db, KEY);
    await secrets.set('github_token', 'ghp_catnip', new Date(0));
    await secrets.set('spoolman_password', 'whiskers', new Date(0));
    const before = await test.db.selectFrom('farm_secrets').selectAll().execute();
    await expect(reencryptSecrets(test.db, NEW_KEY, KEY)).rejects.toThrow();
    expect(await test.db.selectFrom('farm_secrets').selectAll().execute()).toEqual(before);
  });

  it('knows every encrypted column of the latest schema', async () => {
    test = await createTestDatabase();
    const { rows } = await sql<{ table_name: string; column_name: string }>`
      select table_name, column_name from information_schema.columns
      where table_schema = 'public' and column_name like '%\\_encrypted'
      order by table_name, column_name`.execute(test.db);
    expect(rows.map((row) => `${row.table_name}.${row.column_name}`)).toEqual(
      ENCRYPTED_COLUMNS.map((column) => `${column.table}.${column.column}`).sort(),
    );
  });
});
