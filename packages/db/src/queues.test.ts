import { QueueRuleError } from '@plastic-barrel/core';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { migrateToLatest } from './migrations.ts';
import { QueueRepository } from './queues.ts';
import { createTestDatabase, type TestDatabase } from './test-db.ts';

let test: TestDatabase;
let queues: QueueRepository;

beforeAll(async () => {
  test = await createTestDatabase();
  queues = new QueueRepository(test.db);
});

afterAll(async () => {
  await test?.drop();
});

/** Back to the one queue "Main" with no printers and no orders. */
beforeEach(async () => {
  await sql`delete from orders`.execute(test.db);
  await sql`delete from printers`.execute(test.db);
  await sql`delete from queues where name <> 'Main'`.execute(test.db);
  await sql`update queues set priority = 1, parts_order = 'balanced_kits', customer_id = null`.execute(
    test.db,
  );
});

async function addPrinter(name: string, archived = false): Promise<string> {
  const row = await test.db
    .insertInto('printers')
    .values({
      name,
      adapter: 'moonraker',
      base_url: 'http://cat.local',
      api_key_encrypted: '',
      archived_at: archived ? new Date('2026-11-01T10:00:00Z') : null,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

async function addOrder(queueId: string, state: 'active' | 'done'): Promise<string> {
  const part = await test.db
    .insertInto('parts')
    .values({ name: `Feather clip ${Math.random()}`, image_id: null, archived_at: null })
    .returning('id')
    .executeTakeFirstOrThrow();
  const { rows } = await sql<{ id: string }>`
    insert into orders (name, queue_id, priority, part_id, quantity, batch_size, state)
    values ('Cat wands', ${queueId}, 1, ${part.id}, 10, 10, ${state})
    returning id`.execute(test.db);
  return rows[0]?.id ?? '';
}

async function codeOf(work: Promise<unknown>): Promise<string | undefined> {
  try {
    await work;
  } catch (error) {
    if (error instanceof QueueRuleError) return error.code;
    throw error;
  }
  return undefined;
}

async function mainId(): Promise<string> {
  const main = (await queues.list()).find((queue) => queue.name === 'Main');
  if (main === undefined) throw new Error('no Main');
  return main.id;
}

describe('the migration', () => {
  it('puts every printer that is not archived into Main', async () => {
    const before = await createTestDatabase({ migrateTo: '0068-version-files-deleted' });
    try {
      for (const [name, archived] of [
        ['Mittens', false],
        ['Whiskers', false],
        ['Luna', true],
      ] as const) {
        await before.db
          .insertInto('printers')
          .values({
            name,
            adapter: 'moonraker',
            base_url: 'http://cat.local',
            api_key_encrypted: '',
            archived_at: archived ? new Date('2026-11-01T10:00:00Z') : null,
          })
          .execute();
      }
      await migrateToLatest(before.db);

      const { rows } = await sql<{ queue: string; printer: string }>`
        select q.name as queue, p.name as printer
        from queue_printers qp
        join queues q on q.id = qp.queue_id
        join printers p on p.id = qp.printer_id
        order by p.name`.execute(before.db);
      expect(rows).toEqual([
        { queue: 'Main', printer: 'Mittens' },
        { queue: 'Main', printer: 'Whiskers' },
      ]);
      const main = await before.db.selectFrom('queues').selectAll().executeTakeFirstOrThrow();
      expect(main.parts_order).toBe('balanced_kits');
      expect(main.customer_id).toBeNull();
    } finally {
      await before.drop();
    }
  });

  it('uses the queue with the lowest priority number when Main is gone', async () => {
    const before = await createTestDatabase({ migrateTo: '0068-version-files-deleted' });
    try {
      await sql`update queues set name = 'Cat Café', priority = 2`.execute(before.db);
      await sql`insert into queues (name, priority) values ('Scratching posts', 1)`.execute(
        before.db,
      );
      await before.db
        .insertInto('printers')
        .values({
          name: 'Socks',
          adapter: 'moonraker',
          base_url: 'http://cat.local',
          api_key_encrypted: '',
        })
        .execute();
      await migrateToLatest(before.db);

      const { rows } = await sql<{ queue: string }>`
        select q.name as queue from queue_printers qp join queues q on q.id = qp.queue_id`.execute(
        before.db,
      );
      expect(rows).toEqual([{ queue: 'Scratching posts' }]);
    } finally {
      await before.drop();
    }
  });
});

describe('queues in the database', () => {
  it('lists Main first with balanced_kits and no printers', async () => {
    expect(await queues.list()).toEqual([
      {
        id: expect.any(String),
        name: 'Main',
        priority: 1,
        partsOrder: 'balanced_kits',
        customerId: null,
        printerIds: [],
      },
    ]);
  });

  it('a new queue goes last with balanced_kits', async () => {
    const created = await queues.create({ name: 'Cat Café' });
    expect(created).toMatchObject({
      name: 'Cat Café',
      priority: 2,
      partsOrder: 'balanced_kits',
      customerId: null,
      printerIds: [],
    });
    const third = await queues.create({ name: 'Scratching posts', partsOrder: 'part_by_part' });
    expect(third).toMatchObject({ priority: 3, partsOrder: 'part_by_part' });
    expect((await queues.list()).map((queue) => queue.name)).toEqual([
      'Main',
      'Cat Café',
      'Scratching posts',
    ]);
  });

  it('a queue can belong to a customer, and update changes it', async () => {
    const customer = await test.db
      .insertInto('customers')
      .values({ name: 'Cat Café Ltd' })
      .returning('id')
      .executeTakeFirstOrThrow();
    const created = await queues.create({ name: 'Cat Café', customerId: customer.id });
    expect(created.customerId).toBe(customer.id);
    const changed = await queues.update(created.id, {
      name: 'Cat Café wands',
      partsOrder: 'part_by_part',
      customerId: null,
    });
    expect(changed).toMatchObject({
      name: 'Cat Café wands',
      partsOrder: 'part_by_part',
      customerId: null,
      priority: 2,
    });
    expect(await codeOf(queues.update('00000000-0000-4000-8000-000000000000', { name: 'x' }))).toBe(
      'not_found',
    );
  });

  it('reorder rewrites priorities 1 to n', async () => {
    const main = await mainId();
    const cafe = (await queues.create({ name: 'Cat Café' })).id;
    const posts = (await queues.create({ name: 'Scratching posts' })).id;
    const result = await queues.reorder([posts, main, cafe]);
    expect(result.map((queue) => [queue.name, queue.priority])).toEqual([
      ['Scratching posts', 1],
      ['Main', 2],
      ['Cat Café', 3],
    ]);
    expect((await queues.list()).map((queue) => queue.name)).toEqual([
      'Scratching posts',
      'Main',
      'Cat Café',
    ]);
    expect((await queues.top()).name).toBe('Scratching posts');
  });

  it('reorder refuses a list that misses a queue', async () => {
    const main = await mainId();
    const cafe = (await queues.create({ name: 'Cat Café' })).id;
    expect(await codeOf(queues.reorder([cafe]))).toBe('order_mismatch');
    expect(await codeOf(queues.reorder([cafe, cafe]))).toBe('order_mismatch');
    expect(await codeOf(queues.reorder([cafe, main, '00000000-0000-4000-8000-000000000000']))).toBe(
      'order_mismatch',
    );
    expect((await queues.list()).map((queue) => queue.name)).toEqual(['Main', 'Cat Café']);
  });

  it('remove moves every order, finished ones too, to the named queue', async () => {
    const main = await mainId();
    const cafe = (await queues.create({ name: 'Cat Café' })).id;
    const posts = (await queues.create({ name: 'Scratching posts' })).id;
    const running = await addOrder(cafe, 'active');
    const finished = await addOrder(cafe, 'done');
    const mittens = await addPrinter('Mittens');
    await queues.setPrinters(cafe, [mittens]);

    expect((await queues.remove(cafe, main)).sort()).toEqual([running, finished].sort());

    const moved = await test.db
      .selectFrom('orders')
      .select(['id', 'queue_id'])
      .where('id', 'in', [running, finished])
      .execute();
    expect(moved.map((order) => order.queue_id)).toEqual([main, main]);
    const left = await queues.list();
    expect(left.map((queue) => [queue.name, queue.priority])).toEqual([
      ['Main', 1],
      ['Scratching posts', 2],
    ]);
    expect(left.find((queue) => queue.id === posts)?.printerIds).toEqual([]);
    const { rows } = await sql`select 1 from queue_printers where queue_id = ${cafe}`.execute(
      test.db,
    );
    expect(rows).toEqual([]);
  });

  it('remove refuses to move orders into the same queue or a missing one', async () => {
    const cafe = (await queues.create({ name: 'Cat Café' })).id;
    expect(await codeOf(queues.remove(cafe, cafe))).toBe('same_queue');
    expect(await codeOf(queues.remove(cafe, '00000000-0000-4000-8000-000000000000'))).toBe(
      'not_found',
    );
    expect(await codeOf(queues.remove('00000000-0000-4000-8000-000000000000', cafe))).toBe(
      'not_found',
    );
    expect(await queues.list()).toHaveLength(2);
  });

  it('the last queue cannot be removed', async () => {
    const main = await mainId();
    expect(await codeOf(queues.remove(main, main))).toBe('last_queue');
    expect(await queues.list()).toHaveLength(1);
  });

  it('setServing replaces the queues a printer serves', async () => {
    const main = await mainId();
    const cafe = (await queues.create({ name: 'Cat Café' })).id;
    const mittens = await addPrinter('Mittens');
    await queues.setServing(mittens, [main, cafe]);
    expect((await queues.list()).map((queue) => queue.printerIds)).toEqual([[mittens], [mittens]]);
    await queues.setServing(mittens, [cafe]);
    expect((await queues.list()).map((queue) => queue.printerIds)).toEqual([[], [mittens]]);
    await queues.setServing(mittens, []);
    expect((await queues.list()).map((queue) => queue.printerIds)).toEqual([[], []]);
  });

  it('setPrinters replaces the printers of a queue and keeps archived ones', async () => {
    const main = await mainId();
    const mittens = await addPrinter('Mittens');
    const whiskers = await addPrinter('Whiskers');
    const luna = await addPrinter('Luna', true);
    await queues.setPrinters(main, [mittens, luna]);
    await queues.setPrinters(main, [whiskers]);
    const { rows } = await sql<{ printer_id: string }>`
      select printer_id from queue_printers where queue_id = ${main}`.execute(test.db);
    expect(rows.map((row) => row.printer_id).sort()).toEqual([whiskers, luna].sort());
    expect((await queues.list())[0]?.printerIds).toEqual([whiskers]);
    expect(await codeOf(queues.setPrinters('00000000-0000-4000-8000-000000000000', []))).toBe(
      'not_found',
    );
  });

  it('an id that does not exist is not_found, not a database error', async () => {
    const main = await mainId();
    const mittens = await addPrinter('Mittens');
    const nobody = '00000000-0000-4000-8000-000000000000';
    expect(await codeOf(queues.setPrinters(main, [mittens, nobody]))).toBe('not_found');
    expect(await codeOf(queues.setServing(nobody, [main]))).toBe('not_found');
    expect(await codeOf(queues.create({ name: 'Cat Café', customerId: nobody }))).toBe('not_found');
    expect(await codeOf(queues.update(main, { customerId: nobody }))).toBe('not_found');
    expect((await queues.list())[0]?.printerIds).toEqual([]);
  });

  it('scheduler queues leave archived printers out', async () => {
    const main = await mainId();
    const cafe = (await queues.create({ name: 'Cat Café', partsOrder: 'part_by_part' })).id;
    const mittens = await addPrinter('Mittens');
    const luna = await addPrinter('Luna', true);
    await queues.setPrinters(main, [mittens, luna]);
    await queues.setPrinters(cafe, [luna]);
    expect(await queues.schedulerQueues()).toEqual([
      { id: main, name: 'Main', priority: 1, partsOrder: 'balanced_kits', printerIds: [mittens] },
      { id: cafe, name: 'Cat Café', priority: 2, partsOrder: 'part_by_part', printerIds: [] },
    ]);
  });
});
