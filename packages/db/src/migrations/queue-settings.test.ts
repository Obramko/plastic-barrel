import { sql } from 'kysely';
import { afterEach, describe, expect, it } from 'vitest';
import { migrateTo } from '../migrations.ts';
import { createTestDatabase, type TestDatabase } from '../test-db.ts';

const BEFORE = '0176-order-dates';
const MIGRATION = '0177-queue-settings';

let test: TestDatabase | undefined;

afterEach(async () => {
  await test?.drop();
  test = undefined;
});

describe('migration 0177, settings of a queue', () => {
  it('gives every Night the farm made less idle time, whatever its name, and no other queue', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const { db } = test;
    await sql`insert into queues (location_id, name, position, colour)
      select id, 'Night', 4, 'series-6' from locations where is_default`.execute(db);
    await sql`update queues set name = 'Cats asleep' where preset = 'night'`.execute(db);
    await migrateTo(db, MIGRATION);
    const { rows } = await sql<{ name: string; preset: string; key: string; value: string }>`
      select queues.name, queues.preset, v.key, v.value #>> '{}' as value
      from setting_values v join queues on queues.id = v.target_id
      where v.level = 'queue'`.execute(db);
    expect(rows).toEqual([
      { name: 'Cats asleep', preset: 'night', key: 'groupPick', value: 'least_idle' },
    ]);
  });

  it('down drops the values of queues and refuses new ones', async () => {
    test = await createTestDatabase({ migrateTo: MIGRATION });
    const { db } = test;
    await migrateTo(db, BEFORE);
    const { rows } = await sql<{ n: number }>`
      select count(*)::int as n from setting_values where level = 'queue'`.execute(db);
    expect(rows[0]?.n).toBe(0);
    await expect(
      sql`insert into setting_values (level, target_id, key, value, updated_at)
        select 'queue', id, 'groupPick', '"least_idle"', now() from queues`.execute(db),
    ).rejects.toThrow('setting_values_level_check');
  });
});
