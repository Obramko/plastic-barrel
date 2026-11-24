import { sql } from 'kysely';
import { afterEach, describe, expect, it } from 'vitest';
import { migrateTo } from '../migrations.ts';
import { createTestDatabase, type TestDatabase } from '../test-db.ts';

const BEFORE = '0127-player';
const MIGRATION = '0128-queue-colours';

let test: TestDatabase | undefined;

afterEach(async () => {
  await test?.drop();
  test = undefined;
});

describe('migration 0128, queue colours', () => {
  it('gives every queue the colour the time bars drew it in', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const { db } = test;
    await sql`insert into queues (location_id, name, position)
      select id, 'Gift sets', 4 from locations where is_default`.execute(db);
    await sql`insert into queues (location_id, name, position)
      select id, 'Trial colours', 5 from locations where is_default`.execute(db);
    await migrateTo(db, MIGRATION);
    const colours = await sql<{
      name: string;
      colour: string;
    }>`select coalesce(preset, name) as name,
      colour from queues order by position`.execute(db);
    expect(colours.rows).toEqual([
      { name: 'manual', colour: 'series-3' },
      { name: 'day', colour: 'series-1' },
      { name: 'night', colour: 'series-4' },
      { name: 'rest', colour: 'series-5' },
      { name: 'Gift sets', colour: 'series-2' },
      { name: 'Trial colours', colour: 'series-6' },
    ]);
    await expect(
      sql`update queues set colour = 'teal' where name = 'Gift sets'`.execute(db),
    ).rejects.toThrow();
  });

  it('down drops the colours', async () => {
    test = await createTestDatabase({ migrateTo: MIGRATION });
    const { db } = test;
    await migrateTo(db, BEFORE);
    const columns = await sql<{
      n: number;
    }>`select count(*)::int as n from information_schema.columns
      where table_name = 'queues' and column_name = 'colour'`.execute(db);
    expect(columns.rows[0]?.n).toBe(0);
  });
});
