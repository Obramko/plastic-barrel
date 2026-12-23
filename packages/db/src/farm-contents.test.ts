import { sql } from 'kysely';
import { afterEach, describe, expect, it } from 'vitest';
import { farmLoss, openRuns } from './farm-contents.ts';
import { KioskRepository } from './kiosks.ts';
import { createTestDatabase, insertOldUser, seedRun, type TestDatabase } from './test-db.ts';

const ARCHIVED = new Date('2026-12-20T03:00:00Z');
const BEFORE = new Date('2026-12-19T12:00:00Z');
const AFTER = new Date('2026-12-21T12:00:00Z');

let test: TestDatabase;

afterEach(() => test.drop());

async function parts(names: string[], at: Date): Promise<void> {
  for (const name of names) {
    await test.db.insertInto('parts').values({ name, created_at: at }).execute();
  }
}

async function run(id: number, printer: string, state: string): Promise<void> {
  const uuid = `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`;
  await seedRun(test.db, uuid);
  await test.db
    .updateTable('print_runs')
    .set({ printer_name: printer, state })
    .where('id', '=', uuid)
    .execute();
}

describe('farmLoss', () => {
  it('counts what the farm holds and what of it is newer than the archive', async () => {
    test = await createTestDatabase();
    await parts(['Handle', 'Feather clip'], BEFORE);
    await parts(['Laser lens'], AFTER);
    await run(1, 'Luna', 'ended');
    expect(await farmLoss(test.db, ARCHIVED)).toEqual([
      { table: 'print_runs', total: 1, newer: 0, names: [] },
      { table: 'parts', total: 3, newer: 1, names: [] },
    ]);
  });

  it('names the people who joined since, and leaves kiosks out', async () => {
    test = await createTestDatabase();
    await insertOldUser(test.db, 'whiskers', ['admin']);
    await insertOldUser(test.db, 'mittens', []);
    await test.db.updateTable('users').set({ created_at: BEFORE }).execute();
    await test.db
      .updateTable('users')
      .set({ created_at: AFTER })
      .where('username', '=', 'mittens')
      .execute();
    await new KioskRepository(test.db).create(
      { name: 'Farm screen', kind: 'board', roles: [] },
      AFTER,
    );
    expect(await farmLoss(test.db, ARCHIVED)).toEqual([
      { table: 'users', total: 2, newer: 1, names: ['mittens'] },
    ]);
  });

  it('reads a database that does not have every table yet', async () => {
    test = await createTestDatabase({ empty: true });
    await sql`create table orders (created_at timestamptz not null)`.execute(test.db);
    await sql`insert into orders values (${AFTER})`.execute(test.db);
    expect(await farmLoss(test.db, ARCHIVED)).toEqual([
      { table: 'orders', total: 1, newer: 1, names: [] },
    ]);
    expect(await openRuns(test.db)).toEqual([]);
  });
});

describe('openRuns', () => {
  it('lists the runs that have not ended, by printer', async () => {
    test = await createTestDatabase();
    await run(1, 'Tigger', 'printing');
    await run(2, 'Luna', 'preheating');
    await run(3, 'Socks', 'ended');
    expect(await openRuns(test.db)).toEqual([
      { printer: 'Luna', plate: null, state: 'preheating' },
      { printer: 'Tigger', plate: null, state: 'printing' },
    ]);
  });
});
