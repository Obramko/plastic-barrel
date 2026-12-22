import { BUILTIN_EFFECTS } from '@plastic-barrel/core';
import { sql } from 'kysely';
import { afterEach, describe, expect, it } from 'vitest';
import { migrateTo } from '../migrations.ts';
import { createTestDatabase, type TestDatabase } from '../test-db.ts';

const BEFORE = '0158-ai-use-extras';
const THIS = '0159-filament-effects';

let test: TestDatabase | undefined;

afterEach(async () => {
  await test?.drop();
  test = undefined;
});

describe('migration 0159-filament-effects', () => {
  it('adds the twelve built-in effects with their words, and any effect to every rule', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const db = test.db;
    const one = async (query: ReturnType<typeof sql<{ id: string }>>) =>
      (await query.execute(db)).rows[0]?.id ?? '';
    const part = await one(sql`insert into parts (name) values ('Wand handle') returning id`);
    const role = await one(
      sql`insert into part_roles (part_id, name, position) values (${part}, '', 0) returning id`,
    );
    const order = await one(sql`insert into orders (name, part_id, quantity, state)
      values ('Wands', ${part}, 5, 'active') returning id`);
    await sql`insert into order_parts (order_id, part_id) values (${order}, ${part})`.execute(db);
    await sql`insert into order_colour_rules (order_id, part_id, role_id, materials, mode, values)
      values (${order}, ${part}, ${role}, null, 'any', '{}')`.execute(db);

    await migrateTo(db, THIS);

    const effects = await sql<{ builtin: string; name: string | null; other_names: string[] }>`
      select builtin, name, other_names from filament_effects`.execute(db);
    expect(effects.rows.map((row) => row.builtin).sort()).toEqual(
      Object.keys(BUILTIN_EFFECTS).sort(),
    );
    for (const row of effects.rows) {
      expect(row.name).toBeNull();
      const names = BUILTIN_EFFECTS[row.builtin as keyof typeof BUILTIN_EFFECTS];
      expect(row.other_names).toEqual(
        expect.arrayContaining([names.en.toLowerCase(), names.uk.toLowerCase()]),
      );
    }
    expect(effects.rows.find((row) => row.builtin === 'glitter')?.other_names).toEqual([
      'glitter',
      'sparkle',
      'galaxy',
      'magic',
      'з блискітками',
      'блискітки',
    ]);
    const rules = await sql<{ effects: string[] | null }>`select effects from order_colour_rules
      `.execute(db);
    expect(rules.rows).toEqual([{ effects: null }]);

    await migrateTo(db, BEFORE);
    const left = await sql<{ table_name: string }>`select table_name
      from information_schema.columns
      where table_name in ('filament_effects', 'effect_filaments')
        or (table_name like '%colour_rules' and column_name = 'effects')`.execute(db);
    expect(left.rows).toEqual([]);
  });
});
