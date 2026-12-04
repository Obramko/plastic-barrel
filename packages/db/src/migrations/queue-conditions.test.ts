import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrateTo, migrateToLatest } from '../migrations.ts';
import { createTestDatabase, type TestDatabase } from '../test-db.ts';

const BEFORE = '0148-service-file-repair-all-rejected';
const BARSIK = '00000000-0000-4000-8000-00000000000b';
const MURKA = '00000000-0000-4000-8000-00000000000d';

let test: TestDatabase;

async function queue(name: string, set: Record<string, unknown> = {}): Promise<string> {
  const result = await sql<{ id: string }>`insert into queues (location_id, name, position, colour)
    select id, ${name}, 1, 'series-2' from locations where is_default returning id`.execute(
    test.db,
  );
  const id = result.rows[0]?.id ?? '';
  for (const [column, value] of Object.entries(set)) {
    await sql`update queues set ${sql.ref(column)} = ${value} where id = ${id}`.execute(test.db);
  }
  return id;
}

async function conditions(id: string): Promise<unknown> {
  const result = await sql<{ conditions: unknown }>`
    select conditions from queues where id = ${id}`.execute(test.db);
  return result.rows[0]?.conditions;
}

const and = (...children: unknown[]) => ({ type: 'group', op: 'and', not: false, children });

beforeEach(async () => {
  test = await createTestDatabase();
  await migrateTo(test.db, BEFORE);
});

afterEach(async () => {
  await test.drop();
});

describe('migration 0149: queue conditions as a tree', () => {
  it('turns every queue into one AND group of the conditions it had, in the dialog’s order', async () => {
    // Weekend: Sat and Sun, while someone is here, in a window of December.
    const weekend = await queue('Weekend', {
      ends: 'here',
      days: sql`array[6, 7]::smallint[]`,
      window_from: new Date('2026-12-01T08:00:00Z'),
      window_to: null,
    });
    // Barsik's evening: all four lines of who is on shift.
    const evening = await queue('Barsik’s evening');
    for (const [kind, user] of [
      ['only', BARSIK],
      ['not_only', MURKA],
      ['some_of', BARSIK],
      ['some_of', MURKA],
      ['none_of', MURKA],
    ] as const) {
      await sql`insert into queue_shift_people (queue_id, kind, user_id)
        values (${evening}, ${kind}, ${user})`.execute(test.db);
    }
    // Night posts: without people, and the spool lasts until people come.
    const night = await queue('Night posts', { ends: 'away', spool_lasts: true });
    const anyTime = await queue('Laser mice');

    await migrateToLatest(test.db);

    expect(await conditions(weekend)).toEqual(
      and(
        { type: 'here', not: false },
        { type: 'days', not: false, days: [6, 7] },
        { type: 'window', not: false, from: '2026-12-01T08:00:00.000Z', to: null },
      ),
    );
    expect(await conditions(evening)).toEqual(
      and(
        { type: 'only', not: false, userIds: [BARSIK] },
        { type: 'notOnly', not: false, userIds: [MURKA] },
        { type: 'someOf', not: false, userIds: [BARSIK, MURKA] },
        { type: 'noneOf', not: false, userIds: [MURKA] },
      ),
    );
    expect(await conditions(night)).toEqual(
      and({ type: 'away', not: false }, { type: 'spoolLasts', not: false }),
    );
    expect(await conditions(anyTime)).toEqual(and());

    const columns = await sql<{ column_name: string }>`
      select column_name from information_schema.columns where table_name = 'queues'`.execute(
      test.db,
    );
    expect(columns.rows.map((c) => c.column_name)).not.toContain('spool_lasts');
    const tables = await sql<{ name: string | null }>`
      select to_regclass('queue_shift_people')::text as name`.execute(test.db);
    expect(tables.rows[0]?.name).toBeNull();
  });
});
