import { seedCatalog } from '@plastic-barrel/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './test-app.ts';

let t: TestApp;
let viewer: string;

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('socks', 'meow-meow', ['viewer']);
  viewer = await t.login('socks', 'meow-meow');
  const seeded = await seedCatalog(t.database.db, t.files);
  await t.orders.create(
    {
      name: 'Cat wands',
      priority: 1,
      deadline: null,
      target: { kind: 'product', productId: seeded.products.wand, kits: 10 },
      batchSize: 10,
      parts: [],
    },
    { userId: null },
  );
});

afterAll(async () => {
  await t?.close();
});

describe('the scheduler’s catalog route', () => {
  it('answers the plates and orders as the scheduler sees them', async () => {
    const response = await t.app.inject({
      method: 'GET',
      url: '/api/scheduler/catalog',
      cookies: { pb_session: viewer },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.plates.map((p: { name: string }) => p.name).sort()).toEqual([
      'Feather clips',
      'Laser mice',
      'Wand handles x4',
    ]);
    // No print has finished, so every plate plans with the slicer's time.
    expect(body.plates.map((p: { historyS: unknown }) => p.historyS)).toEqual([null, null, null]);
    expect(body.orders).toEqual([
      expect.objectContaining({
        name: 'Cat wands',
        demand: expect.arrayContaining([expect.objectContaining({ count: 11 })]),
      }),
    ]);
    expect(body.spareSpools).toEqual([]);
  });
});
