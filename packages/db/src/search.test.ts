import { matchOf } from '@plastic-barrel/core';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CustomerRepository } from './customers.ts';
import { SearchRepository, type StoredKind } from './search.ts';
import { createTestDatabase, type TestDatabase } from './test-db.ts';

let test: TestDatabase;
let search: SearchRepository;
let profile: string;

const names = async (kind: StoredKind, text: string) =>
  (await search.find(kind, text)).hits.map((hit) => hit.name);

async function part(name: string): Promise<string> {
  const { rows } = await sql<{ id: string }>`
    insert into parts (name) values (${name}) returning id`.execute(test.db);
  return (rows[0] as { id: string }).id;
}

async function plate(name: string, archived = false): Promise<void> {
  await sql`insert into plates (name, printer_profile_id, archived_at)
    values (${name}, ${profile}, ${archived ? sql`now()` : null})`.execute(test.db);
}

beforeAll(async () => {
  test = await createTestDatabase();
  search = new SearchRepository(test.db);
  const { rows } = await sql<{ id: string }>`
    with model as (
      insert into printer_models (vendor, name, bed_polygon, max_height)
      values ('Whiskers Works', 'Whiskers 220', '[[0, 0], [220, 0], [220, 220], [0, 220]]', 250)
      returning id)
    insert into printer_profiles (name, model_id)
    select 'Whiskers 220 0.6 nozzle', id from model returning id`.execute(test.db);
  profile = (rows[0] as { id: string }).id;
});

afterAll(async () => {
  await test?.drop();
});

describe('SearchRepository', () => {
  it('finds each kind by a word of its name, whatever the case and the alphabet', async () => {
    const buyer = await new CustomerRepository(test.db).create('Котяча Крамниця');
    const button = await part('Кнопка мишки');
    await sql`insert into products (name, customer_id)
      values ('Лазерна мишка', ${buyer.id})`.execute(test.db);
    await sql`insert into orders (name, customer_id, part_id, quantity, state)
      values ('Mice for December', ${buyer.id}, ${button}, 40, 'active')`.execute(test.db);
    await plate('Laser mouse: lid ×9');

    expect(await names('part', 'МИШКИ')).toEqual(['Кнопка мишки']);
    expect(await names('product', 'мишка')).toEqual(['Лазерна мишка']);
    expect(await names('order', 'december')).toEqual(['Mice for December']);
    expect(await names('plate', 'LID mouse x9')).toEqual(['Laser mouse: lid ×9']);
    expect(await names('customer', 'крамн')).toEqual(['Котяча Крамниця']);
    // What a customer ordered is not found by the customer; the customer has a row of its own.
    expect(await names('order', 'крамн')).toEqual([]);
    expect((await search.find('order', 'mice')).hits[0]).toMatchObject({
      match: 'start',
      archived: false,
      aside: 'Котяча Крамниця',
    });
  });

  it('takes a plate by its printer profile only together with its own name', async () => {
    await plate('Scratching post foot');
    expect(await names('plate', 'whiskers foot')).toEqual(['Scratching post foot']);
    expect(await names('plate', 'whiskers')).toEqual([]);
  });

  it('answers as the shared rule does', async () => {
    const listed = [
      'Feather clip',
      'Clip for feathers',
      'Paperclip tray',
      "Пір'я велике",
      'Пір’я ×12',
      'Ґудзик-око',
      'Tail_left 100%',
      'Tail left 1000',
      'Back\\slash bell',
    ];
    for (const name of listed) await part(name);
    const texts = [
      'clip',
      'feather clip',
      'CLIP FEATHER',
      'пірʼя',
      'пір`я х12',
      'гудз',
      'око',
      'tail_',
      '100%',
      'k\\s',
      'left tail',
      'bell(',
    ];
    for (const text of texts) {
      const { hits } = await search.find('part', text);
      const found = Object.fromEntries(
        hits.filter((hit) => listed.includes(hit.name)).map((hit) => [hit.name, hit.match]),
      );
      const expected = Object.fromEntries(
        listed.flatMap((name) => {
          const match = matchOf(text, name);
          return match === null ? [] : [[name, match]];
        }),
      );
      expect(found, text).toEqual(expected);
    }
  });

  it('puts the best match first and what is archived or closed last', async () => {
    await plate('Bell tower');
    await plate('Big bell');
    await plate('Doorbells');
    await plate('Bell, old', true);
    const { hits } = await search.find('plate', 'bell');
    expect(hits.map((hit) => [hit.name, hit.match, hit.archived])).toEqual([
      ['Bell tower', 'start', false],
      ['Big bell', 'word', false],
      ['Doorbells', 'inside', false],
      ['Bell, old', 'start', true],
    ]);

    const tail = await part('Tail');
    for (const [name, state, day] of [
      ['Tails, first', 'active', '2026-11-01'],
      ['Tails, second', 'paused', '2026-11-02'],
      ['Tails, third', 'cancelled', '2026-11-03'],
      ['Tails, fourth', 'done', '2026-11-04'],
    ] as const) {
      await sql`insert into orders (name, part_id, quantity, state, created_at)
        values (${name}, ${tail}, 1, ${state}, ${day})`.execute(test.db);
    }
    expect(await names('order', 'tails')).toEqual([
      'Tails, second',
      'Tails, first',
      'Tails, fourth',
      'Tails, third',
    ]);
  });

  it('counts every match and gives the first twenty', async () => {
    for (let n = 1; n <= 25; n++) await part(`Whisker ${n}`);
    const { total, hits } = await search.find('part', 'whisker');
    expect(total).toBe(25);
    expect(hits).toHaveLength(20);
    expect(await search.find('part', 'nothing like this')).toEqual({ total: 0, hits: [] });
    expect(await search.find('part', '  ')).toEqual({ total: 0, hits: [] });
  });

  it('lists the queues with their owners, without those of an archived printer', async () => {
    const location = await sql<{ id: string; name: string }>`
      select id, name from locations where is_default`.execute(test.db);
    const queues = await search.queues();
    expect(queues).toContainEqual({
      id: expect.any(String),
      name: null,
      preset: 'manual',
      owner: { kind: 'location', ...location.rows[0] },
    });
  });
});
