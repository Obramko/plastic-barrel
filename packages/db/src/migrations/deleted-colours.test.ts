import { sql } from 'kysely';
import { afterEach, describe, expect, it } from 'vitest';
import { migrateTo } from '../migrations.ts';
import { createTestDatabase, type TestDatabase } from '../test-db.ts';

const BEFORE = '0167-printer-tools';
const THIS = '0168-deleted-colours';

let test: TestDatabase | undefined;

afterEach(async () => {
  await test?.drop();
  test = undefined;
});

describe('migration 0168-deleted-colours', () => {
  it('keeps every colour and effect, and goes back without the deleted ones', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const db = test.db;
    await sql`insert into named_colours (name) values ('Orange')`.execute(db);
    await migrateTo(db, THIS);

    const read = async () =>
      (await sql<{ name: string }>`select name from named_colours`.execute(db)).rows.map(
        (row) => row.name,
      );
    expect(await read()).toEqual(['Orange']);
    await sql`update named_colours set deleted_at = now()`.execute(db);
    await sql`insert into named_colours (name) values ('ORANGE')`.execute(db);
    await expect(
      sql`insert into named_colours (name) values ('orange')`.execute(db),
    ).rejects.toThrow('named_colours_name_unique');
    await sql`update filament_effects set deleted_at = now() where builtin = 'glow'`.execute(db);

    await migrateTo(db, BEFORE);
    expect(await read()).toEqual(['ORANGE']);
    const effects = await sql<{ builtin: string }>`select builtin from filament_effects`.execute(
      db,
    );
    expect(effects.rows.map((row) => row.builtin)).not.toContain('glow');
    expect(effects.rows).toHaveLength(11);
    await expect(
      sql`insert into named_colours (name) values ('orange')`.execute(db),
    ).rejects.toThrow('named_colours_name_unique');
  });
});
