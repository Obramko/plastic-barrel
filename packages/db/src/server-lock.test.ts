import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SERVER_LOCK_KEY, ServerLockHeldError, takeServerLock } from './server-lock.ts';
import { createTestDatabase, type TestDatabase } from './test-db.ts';

let test: TestDatabase;

beforeAll(async () => {
  test = await createTestDatabase({ empty: true });
});

afterAll(async () => {
  await test?.drop();
});

/** The PostgreSQL process that holds the server lock in the test database, or null. */
async function holder(): Promise<number | null> {
  const { rows } = await sql<{ pid: number }>`
    select pid from pg_locks
    where locktype = 'advisory' and granted
      and database = (select oid from pg_database where datname = current_database())
      and classid = 0 and objid = ${SERVER_LOCK_KEY} and objsubid = 1`.execute(test.db);
  return rows[0]?.pid ?? null;
}

describe('takeServerLock', () => {
  it('refuses a second server and names the lock and the process holding it', async () => {
    const first = await takeServerLock(test.url);
    try {
      const pid = await holder();
      expect(pid).not.toBeNull();
      const second = takeServerLock(test.url);
      await expect(second).rejects.toBeInstanceOf(ServerLockHeldError);
      const error = (await second.catch((e: unknown) => e)) as ServerLockHeldError;
      expect(error.holderPid).toBe(pid);
      expect(error.message).toContain(`server lock (PostgreSQL advisory lock ${SERVER_LOCK_KEY})`);
      expect(error.message).toContain(`PostgreSQL process ${pid}`);
      expect(error.message).toContain('Stop the other server');
    } finally {
      await first.release();
    }
    expect(await holder()).toBeNull();
  });

  it('is taken again after the server holding it died without letting go', async () => {
    const first = await takeServerLock(test.url, { retryMs: 60_000 });
    try {
      // What a crash looks like to PostgreSQL: the session ends without an unlock.
      await sql`select pg_terminate_backend(${await holder()})`.execute(test.db);
      await expect.poll(holder).toBeNull();
      const next = await takeServerLock(test.url);
      await next.release();
    } finally {
      await first.release();
    }
  });

  it('takes the lock again after the database dropped the connection that held it', async () => {
    const lost: Error[] = [];
    const retaken: number[] = [];
    const lock = await takeServerLock(test.url, {
      retryMs: 20,
      lost: (error) => lost.push(error),
      retaken: () => retaken.push(1),
    });
    try {
      const before = await holder();
      await sql`select pg_terminate_backend(${before})`.execute(test.db);
      await expect.poll(() => retaken.length).toBe(1);
      const after = await holder();
      expect(after).not.toBeNull();
      expect(after).not.toBe(before);
      expect(lost).toEqual([]);
    } finally {
      await lock.release();
    }
    expect(await holder()).toBeNull();
  });

  it('reports the lock lost when another server took it while the connection was down', async () => {
    const lost: Error[] = [];
    const lock = await takeServerLock(test.url, {
      retryMs: 200,
      lost: (error) => lost.push(error),
    });
    let other: Awaited<ReturnType<typeof takeServerLock>> | null = null;
    try {
      await sql`select pg_terminate_backend(${await holder()})`.execute(test.db);
      await expect.poll(holder).toBeNull();
      other = await takeServerLock(test.url);
      await expect.poll(() => lost.length, { timeout: 5000 }).toBe(1);
      expect(lost[0]).toBeInstanceOf(ServerLockHeldError);
    } finally {
      await lock.release();
      await other?.release();
    }
  });
});
