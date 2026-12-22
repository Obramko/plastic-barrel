import type { SpoolmanFilament } from '@plastic-barrel/core';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CatalogRuleError } from './catalog-errors.ts';
import { EffectRepository } from './effects.ts';
import { createTestDatabase, type TestDatabase } from './test-db.ts';

let test: TestDatabase;
let effects: EffectRepository;

const filament = (id: string): SpoolmanFilament => ({
  id,
  name: `Cat PLA ${id}`,
  vendor: 'Whisker Works',
  material: 'PLA',
  colourHex: '#111111',
  multiColourHexes: null,
  multiColourKind: null,
});
const FILAMENTS = new Map(['7', '8', '9'].map((id) => [id, filament(id)]));

beforeAll(async () => {
  test = await createTestDatabase();
  effects = new EffectRepository(test.db);
});

afterAll(async () => {
  await test?.drop();
});

async function codeOf(work: Promise<unknown>): Promise<string | undefined> {
  try {
    await work;
  } catch (error) {
    if (error instanceof CatalogRuleError) return error.code;
    throw error;
  }
  return undefined;
}

async function builtin(name: string): Promise<string> {
  return (await effects.list()).find((effect) => effect.builtin === name)?.id ?? '';
}

async function one(query: ReturnType<typeof sql<{ id: string }>>): Promise<string> {
  return (await query.execute(test.db)).rows[0]?.id ?? '';
}

async function partWithRole(): Promise<{ part: string; role: string }> {
  const part = await one(sql`insert into parts (name) values ('Wand handle') returning id`);
  const role = await one(
    sql`insert into part_roles (part_id, name, position) values (${part}, '', 0) returning id`,
  );
  return { part, role };
}

describe('the list of effects', () => {
  it('refuses a word another effect has, and the ordinary one, in both languages', async () => {
    expect(await codeOf(effects.create({ name: 'SATIN' }))).toBe('name_taken');
    expect(await codeOf(effects.create({ name: 'Frost', otherNames: ['світний'] }))).toBe(
      'name_taken',
    );
    expect(await codeOf(effects.create({ name: 'ordinary' }))).toBe('name_taken');
    expect(await codeOf(effects.create({ name: 'Звичайний' }))).toBe('name_taken');
    const made = await effects.create({ name: 'Photochromic', otherNames: [' uv change ', ''] });
    expect(made).toMatchObject({
      builtin: null,
      name: 'Photochromic',
      otherNames: ['uv change'],
      filamentIds: [],
    });
  });

  it('renames a built-in effect, keeps its words, and takes the built-in name back', async () => {
    const glow = await builtin('glow');
    const renamed = await effects.change(glow, { name: 'Night light' });
    expect(renamed.name).toBe('Night light');
    expect(renamed.otherNames).toEqual(['glow', 'glowing', 'світний']);
    expect((await effects.change(glow, { name: 'Glow' })).name).toBe('Glow');
    expect((await effects.change(glow, { name: null })).name).toBeNull();
    expect(await codeOf(effects.change(glow, { name: 'Matte' }))).toBe('name_taken');
    expect(
      await codeOf(effects.change('00000000-0000-4000-8000-000000000000', { name: 'Fur' })),
    ).toBe('not_found');
  });
});

describe('marks of filaments', () => {
  it('keeps one effect per filament and remembers ordinary', async () => {
    const [glow, matte] = [await builtin('glow'), await builtin('matte')];
    await effects.mark('7', glow, FILAMENTS);
    await effects.mark('7', matte, FILAMENTS);
    await effects.mark('8', null, FILAMENTS);
    expect(await effects.marks()).toEqual(
      new Map([
        ['7', matte],
        ['8', 'ordinary'],
      ]),
    );
    const list = await effects.list();
    expect(list.find((effect) => effect.id === matte)?.filamentIds).toEqual(['7']);
    expect(list.find((effect) => effect.id === glow)?.filamentIds).toEqual([]);
    expect(await codeOf(effects.mark('99', matte, FILAMENTS))).toBe('unknown_filament');
    expect(await codeOf(effects.mark('99', null, FILAMENTS))).toBe('unknown_filament');
    expect(await codeOf(effects.mark('7', '00000000-0000-4000-8000-000000000000', FILAMENTS))).toBe(
      'not_found',
    );
  });
});

describe('a marked filament that Spoolman no longer lists', () => {
  it('can still be called ordinary, and gets no other effect', async () => {
    const silk = await builtin('silk');
    await effects.mark('9', silk, FILAMENTS);
    expect(await codeOf(effects.mark('9', await builtin('glow'), new Map()))).toBe(
      'unknown_filament',
    );
    await effects.mark('9', null, new Map());
    expect((await effects.marks()).get('9')).toBe('ordinary');
  });
});

describe('deleting an effect', () => {
  it('drops the marks with it', async () => {
    const pearl = await builtin('pearl');
    await effects.mark('9', pearl, FILAMENTS);
    await effects.delete(pearl);
    expect((await effects.marks()).has('9')).toBe(false);
    expect(await codeOf(effects.delete(pearl))).toBe('not_found');
  });

  it('is refused while an order names it', async () => {
    const wood = await builtin('wood');
    const { part, role } = await partWithRole();
    const order = await one(sql`insert into orders (name, part_id, quantity, state)
      values ('Oak wands', ${part}, 5, 'active') returning id`);
    await sql`insert into order_parts (order_id, part_id) values (${order}, ${part})`.execute(
      test.db,
    );
    await sql`insert into order_colour_rules (order_id, part_id, role_id, materials, mode, values, effects)
      values (${order}, ${part}, ${role}, null, 'any', '{}', ${[wood]})`.execute(test.db);
    await expect(effects.delete(wood)).rejects.toMatchObject({
      code: 'in_use',
      message: 'The order Oak wands names Wood',
      usage: { order: { id: order, name: 'Oak wands' }, queue: null },
    });
  });

  it('is refused while a row outside orders names it', async () => {
    const neon = await builtin('neon');
    const { part, role } = await partWithRole();
    const queue = await one(sql`insert into queues (location_id, name, position, colour)
      select id, 'Neon cats', 9, 'series-2' from locations where is_default returning id`);
    const row = await one(sql`insert into queue_rows (queue_id, group_no, position)
      values (${queue}, 1, 0) returning id`);
    await sql`insert into queue_row_targets (row_id, part_id, count)
      values (${row}, ${part}, 1)`.execute(test.db);
    await sql`insert into queue_row_colour_rules (row_id, part_id, role_id, materials, mode, values, effects)
      values (${row}, ${part}, ${role}, null, 'any', '{}', ${[neon]})`.execute(test.db);
    await expect(effects.delete(neon)).rejects.toMatchObject({
      code: 'in_use',
      message: 'A row of the queue Neon cats names Neon',
      usage: { order: null, queue: { id: queue, name: 'Neon cats', preset: null } },
    });
  });
});
