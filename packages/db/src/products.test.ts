import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CatalogRuleError } from './catalog-errors.ts';
import { CustomerRepository } from './customers.ts';
import { PartRepository } from './parts.ts';
import { ProductRepository } from './products.ts';
import {
  createTestDatabase,
  createTestFiles,
  type TestDatabase,
  type TestFiles,
} from './test-db.ts';

let test: TestDatabase;
let storage: TestFiles;
let parts: PartRepository;
let products: ProductRepository;
let customers: CustomerRepository;

beforeAll(async () => {
  test = await createTestDatabase();
  storage = await createTestFiles(test.db);
  parts = new PartRepository(test.db, storage.files);
  products = new ProductRepository(test.db);
  customers = new CustomerRepository(test.db);
});

afterAll(async () => {
  await storage?.remove();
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

describe('ProductRepository', () => {
  it('creates a product with its lines, changes it and lists it', async () => {
    const handle = await parts.create('Handle');
    const clipA = await parts.create('Feather clip A');
    const shop = await customers.create('Whisker shop');
    const wand = await products.create({
      name: 'Cat wand toy',
      customerId: shop.id,
      lines: [
        { partId: handle.id, quantity: 1, margin: null },
        { partId: clipA.id, quantity: 2, margin: { kind: 'percent', value: 10 } },
      ],
    });
    expect(wand).toEqual({
      id: expect.any(String),
      name: 'Cat wand toy',
      customerId: shop.id,
      archived: false,
      // Lines come back by part name.
      lines: [
        { partId: clipA.id, quantity: 2, margin: { kind: 'percent', value: 10 } },
        { partId: handle.id, quantity: 1, margin: null },
      ],
    });
    const changed = await products.update(wand.id, {
      customerId: null,
      lines: [{ partId: handle.id, quantity: 1, margin: { kind: 'count', value: 5 } }],
    });
    expect(changed).toMatchObject({
      name: 'Cat wand toy',
      customerId: null,
      lines: [{ partId: handle.id, quantity: 1, margin: { kind: 'count', value: 5 } }],
    });
    expect(await products.get(wand.id)).toEqual(changed);
    expect((await products.list()).map((product) => product.id)).toContain(wand.id);
    expect((await products.archive(wand.id, true)).archived).toBe(true);
    expect((await products.list({ archived: false })).map((p) => p.id)).not.toContain(wand.id);
  });

  it('a part appears once per product', async () => {
    const handle = await parts.create('Long handle');
    expect(
      await codeOf(
        products.create({
          name: 'Double wand',
          customerId: null,
          lines: [
            { partId: handle.id, quantity: 1, margin: null },
            { partId: handle.id, quantity: 1, margin: null },
          ],
        }),
      ),
    ).toBe('duplicate_part');
  });

  it('an archived part cannot go on a new BOM line', async () => {
    const old = await parts.create('Old clip');
    await parts.archive(old.id, true);
    expect(
      await codeOf(
        products.create({
          name: 'Retro wand',
          customerId: null,
          lines: [{ partId: old.id, quantity: 1, margin: null }],
        }),
      ),
    ).toBe('archived_part');
  });

  it('a line that stays may keep its archived part', async () => {
    const tail = await parts.create('Tail');
    const mouse = await products.create({
      name: 'Laser mouse',
      customerId: null,
      lines: [{ partId: tail.id, quantity: 1, margin: null }],
    });
    await parts.archive(tail.id, true);
    const renamed = await products.update(mouse.id, {
      name: 'Laser mouse II',
      lines: [{ partId: tail.id, quantity: 2, margin: null }],
    });
    expect(renamed.lines).toEqual([{ partId: tail.id, quantity: 2, margin: null }]);
  });

  it('refuses an unknown part or customer and a missing product', async () => {
    const missing = '00000000-0000-4000-8000-000000000000';
    expect(
      await codeOf(
        products.create({
          name: 'Ghost',
          customerId: null,
          lines: [{ partId: missing, quantity: 1, margin: null }],
        }),
      ),
    ).toBe('unknown_part');
    expect(await codeOf(products.create({ name: 'Ghost', customerId: missing, lines: [] }))).toBe(
      'unknown_customer',
    );
    expect(await codeOf(products.update(missing, { name: 'Ghost' }))).toBe('not_found');
    expect(await codeOf(products.delete(missing))).toBe('not_found');
  });

  it('deletes a product nothing refers to', async () => {
    const post = await products.create({ name: 'Scratching post', customerId: null, lines: [] });
    await products.delete(post.id);
    expect(await products.get(post.id)).toBeNull();
  });
});
