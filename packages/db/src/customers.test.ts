import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CatalogRuleError } from './catalog-errors.ts';
import { CustomerRepository } from './customers.ts';
import { createTestDatabase, type TestDatabase } from './test-db.ts';

let test: TestDatabase;
let customers: CustomerRepository;

beforeAll(async () => {
  test = await createTestDatabase();
  customers = new CustomerRepository(test.db);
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

describe('CustomerRepository', () => {
  it('creates, renames, archives and lists customers', async () => {
    const shop = await customers.create('Whisker shop');
    expect(shop).toEqual({ id: expect.any(String), name: 'Whisker shop', archived: false });
    expect((await customers.rename(shop.id, 'Whiskers and co')).name).toBe('Whiskers and co');
    expect((await customers.archive(shop.id, true)).archived).toBe(true);
    expect((await customers.list()).map((customer) => customer.name)).toContain('Whiskers and co');
  });

  it('customer names are unique without regard to case', async () => {
    const first = await customers.create('Purr parlour');
    expect(await codeOf(customers.create('PURR PARLOUR'))).toBe('name_taken');
    const other = await customers.create('Tabby corner');
    expect(await codeOf(customers.rename(other.id, 'purr Parlour'))).toBe('name_taken');
    expect((await customers.rename(first.id, 'Purr Parlour')).name).toBe('Purr Parlour');
  });

  it('a customer on a product cannot be deleted', async () => {
    const buyer = await customers.create('Mouse catchers');
    await sql`insert into products (name, customer_id)
      values ('Laser mouse', ${buyer.id})`.execute(test.db);
    expect(await codeOf(customers.delete(buyer.id))).toBe('in_use');
    const lonely = await customers.create('Nobody yet');
    await customers.delete(lonely.id);
    expect((await customers.list()).map((customer) => customer.id)).not.toContain(lonely.id);
  });

  it('deleting a customer clears it from its queue', async () => {
    const owner = await customers.create('Cat Café regulars');
    const queue = await sql<{ id: string }>`insert into queues (name, priority, customer_id)
      values ('Customer queue', (select coalesce(max(priority), 0) + 1 from queues), ${owner.id})
      returning id`.execute(test.db);
    const queueId = queue.rows[0]?.id ?? '';
    await customers.delete(owner.id);
    const after = await sql<{ customer_id: string | null }>`
      select customer_id from queues where id = ${queueId}`.execute(test.db);
    expect(after.rows).toEqual([{ customer_id: null }]);
  });
});
