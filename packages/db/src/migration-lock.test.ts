import { type Kysely, sql } from 'kysely';
import pg from 'pg';
import { afterEach, describe, expect, it } from 'vitest';
import type { Database } from './database.ts';
import {
  MIGRATION_LOCK_KEY,
  type MigrateOptions,
  MigrationLockTimeoutError,
  migrateToLatest,
} from './migrations.ts';
import { createTestDatabase, type TestDatabase } from './test-db.ts';

const BEFORE_CLOSING = '0044-notification-group';
const CLOSING = '0045-notification-closing';

let opened: TestDatabase[] = [];
/** Locks a test holds; released after it, so a failed test does not hang the drop. */
let holders: HeldLock[] = [];

async function database(migrateTo?: string): Promise<TestDatabase> {
  const test = await createTestDatabase(migrateTo === undefined ? {} : { migrateTo });
  opened.push(test);
  return test;
}

afterEach(async () => {
  await Promise.all(holders.map((holder) => holder.release()));
  holders = [];
  await Promise.all(opened.map((test) => test.drop()));
  opened = [];
});

async function applied(db: Kysely<Database>): Promise<string[]> {
  const { rows } = await sql<{ name: string }>`
    select name from kysely_migration order by name`.execute(db);
  return rows.map((row) => row.name);
}

interface HeldLock {
  /** The PostgreSQL process id of the session that holds the lock. */
  pid: number;
  release(): Promise<void>;
}

/** Holds the migration lock "as another copy", on a connection of its own, until `release`. */
async function holdLock(db: Kysely<Database>): Promise<HeldLock> {
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let held = (_pid: number) => {};
  const holding = new Promise<number>((resolve) => {
    held = resolve;
  });
  const done = db.connection().execute(async (conn) => {
    await sql`select pg_advisory_lock(${MIGRATION_LOCK_KEY})`.execute(conn);
    try {
      const { rows } = await sql<{ pid: number }>`select pg_backend_pid() as pid`.execute(conn);
      held(rows[0]?.pid as number);
      await released;
    } finally {
      await sql`select pg_advisory_unlock(${MIGRATION_LOCK_KEY})`.execute(conn);
    }
  });
  const pid = await Promise.race([holding, done.then(() => -1)]);
  const holder = {
    pid,
    release: async () => {
      release();
      await done;
    },
  };
  holders.push(holder);
  return holder;
}

/** Whether a session of its own, not one from the pool under test, can take the lock right now. */
async function lockIsFree(url: string): Promise<boolean> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const { rows } = await client.query<{ taken: boolean }>(
      'select pg_try_advisory_lock($1) as taken',
      [MIGRATION_LOCK_KEY],
    );
    if (rows[0]?.taken === true) {
      await client.query('select pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]);
      return true;
    }
    return false;
  } finally {
    await client.end();
  }
}

/** A `waiting` callback that counts its calls and resolves `called` with the first holder. */
function waitingSpy(): {
  waiting: NonNullable<MigrateOptions['waiting']>;
  called: Promise<{ pid: number | null }>;
  calls: () => number;
} {
  let calls = 0;
  let first = (_holder: { pid: number | null }) => {};
  const called = new Promise<{ pid: number | null }>((resolve) => {
    first = resolve;
  });
  return {
    waiting: (holder) => {
      calls += 1;
      first(holder);
    },
    called,
    calls: () => calls,
  };
}

describe('migrations under the migration lock', () => {
  it('two copies migrating at once both finish and apply every migration once', async () => {
    const latest = await database();
    const test = await database('0001-printers');

    await Promise.all([migrateToLatest(test.db), migrateToLatest(test.db)]);

    expect(await applied(test.db)).toEqual(await applied(latest.db));
  });

  it('a copy waits while another holds the lock, says so once, and migrates after it is released', async () => {
    const test = await database(BEFORE_CLOSING);
    const holder = await holdLock(test.db);
    const spy = waitingSpy();
    let settled = false;
    const migrating = migrateToLatest(test.db, { waiting: spy.waiting }).finally(() => {
      settled = true;
    });

    expect(await spy.called).toEqual({ pid: holder.pid });
    expect(settled).toBe(false);
    await holder.release();
    await migrating;

    expect(await applied(test.db)).toContain(CLOSING);
    expect(spy.calls()).toBe(1);
  });

  it('a copy gives up after the wait with an error that names the holder', async () => {
    const test = await database(BEFORE_CLOSING);
    const holder = await holdLock(test.db);
    try {
      const error = await migrateToLatest(test.db, { lockWaitMs: 200 }).then(
        () => null,
        (rejected: unknown) => rejected,
      );

      expect(error).toBeInstanceOf(MigrationLockTimeoutError);
      expect((error as MigrationLockTimeoutError).holderPid).toBe(holder.pid);
      expect((error as Error).message).toContain('Another copy of the server holds it');
      expect((error as Error).message).toContain(String(holder.pid));
    } finally {
      await holder.release();
    }
    expect(await applied(test.db)).not.toContain(CLOSING);
  });

  it('the lock is free after a run, after a failed run and after a timeout', async () => {
    const done = await database(BEFORE_CLOSING);
    await migrateToLatest(done.db);
    expect(await lockIsFree(done.url)).toBe(true);

    const failing = await database(BEFORE_CLOSING);
    await sql`alter table notifications add column closed_at timestamptz`.execute(failing.db);
    await expect(migrateToLatest(failing.db)).rejects.toThrow();
    expect(await lockIsFree(failing.url)).toBe(true);
    await sql`alter table notifications drop column closed_at`.execute(failing.db);
    await migrateToLatest(failing.db);
    expect(await applied(failing.db)).toContain(CLOSING);

    const timedOut = await database(BEFORE_CLOSING);
    const holder = await holdLock(timedOut.db);
    await expect(migrateToLatest(timedOut.db, { lockWaitMs: 200 })).rejects.toBeInstanceOf(
      MigrationLockTimeoutError,
    );
    await holder.release();
    expect(await lockIsFree(timedOut.url)).toBe(true);
  });

  it('the files volume marker is written under the lock', async () => {
    const test = await database();
    await sql`delete from system_state where key = 'files_volume'`.execute(test.db);
    const holder = await holdLock(test.db);
    const spy = waitingSpy();
    const migrating = migrateToLatest(test.db, { waiting: spy.waiting });
    const marker = async () =>
      (
        await sql<{ key: string }>`
          select key from system_state where key = 'files_volume'`.execute(test.db)
      ).rows.length;

    await spy.called;
    expect(await marker()).toBe(0);
    await holder.release();
    await migrating;

    expect(await marker()).toBe(1);
  });
});

describe('MigrationLockTimeoutError', () => {
  it('gives the wait in whole minutes and names the holder', () => {
    expect(new MigrationLockTimeoutError(10 * 60_000, 4242).message).toBe(
      'Waited 10 minutes for the migration lock. Another copy of the server holds it (PostgreSQL process 4242). Stop that copy, or let it finish migrating, and start this one again.',
    );
  });

  it('rounds down to whole minutes, keeps one minute at least and says when the holder is unknown', () => {
    expect(new MigrationLockTimeoutError(90_000, null).message).toMatch(
      /^Waited 1 minute for the migration lock\. .*\(process unknown\)/,
    );
    expect(new MigrationLockTimeoutError(150_000, 7).message).toMatch(/^Waited 2 minutes /);
  });

  it('gives a wait under a minute in seconds', () => {
    expect(new MigrationLockTimeoutError(200, 7).message).toMatch(
      /^Waited 0\.2 seconds for the migration lock\./,
    );
  });
});
