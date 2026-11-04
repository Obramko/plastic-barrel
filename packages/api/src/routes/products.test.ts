import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let admin: string;
let viewer: string;

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('socks', 'meow-meow', ['viewer']);
  admin = await t.login('whiskers', 'purr-purr');
  viewer = await t.login('socks', 'meow-meow');
});

afterAll(async () => {
  await t?.close();
});

const send = (
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  url: string,
  session: string,
  payload?: unknown,
) =>
  t.app.inject({
    method,
    url,
    cookies: { pb_session: session },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });

describe('product routes', () => {
  it('a product names its customer', async () => {
    const shop = (await send('POST', '/api/customers', admin, { name: 'Whisker shop' })).json();
    const handle = (await send('POST', '/api/parts', admin, { name: 'Handle' })).json();
    const clip = (await send('POST', '/api/parts', admin, { name: 'Feather clip A' })).json();
    const created = await send('POST', '/api/products', admin, {
      name: 'Cat wand toy',
      customerId: shop.id,
      lines: [
        { partId: handle.id, quantity: 1, margin: null },
        { partId: clip.id, quantity: 2, margin: { kind: 'percent', value: 10 } },
      ],
    });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toEqual({
      id: expect.any(String),
      name: 'Cat wand toy',
      customerId: shop.id,
      archived: false,
      lines: [
        { partId: clip.id, quantity: 2, margin: { kind: 'percent', value: 10 } },
        { partId: handle.id, quantity: 1, margin: null },
      ],
    });
    const read = await send('GET', `/api/products/${created.json().id}`, viewer);
    expect(read.json().customerId).toBe(shop.id);
    expect((await send('GET', '/api/products', viewer)).json()).toHaveLength(1);

    const customerUsed = await send('DELETE', `/api/customers/${shop.id}`, admin);
    expect(customerUsed.statusCode).toBe(409);
    expect(customerUsed.json().code).toBe('customer_in_use');
  });

  it('a product needs no customer, and its customer can be set and taken away', async () => {
    const created = await send('POST', '/api/products', admin, { name: 'Laser mouse', lines: [] });
    expect(created.statusCode).toBe(201);
    expect(created.json().customerId).toBeNull();
    const withNull = await send('POST', '/api/products', admin, {
      name: 'Scratching post',
      customerId: null,
      lines: [],
    });
    expect(withNull.statusCode).toBe(201);
    const shop = (await send('POST', '/api/customers', admin, { name: 'Tabby store' })).json();
    const id = created.json().id;
    const renamed = await send('PATCH', `/api/products/${id}`, admin, { name: 'Laser mice' });
    expect(renamed.json().customerId).toBeNull();
    const given = await send('PATCH', `/api/products/${id}`, admin, { customerId: shop.id });
    expect(given.json().customerId).toBe(shop.id);
    const taken = await send('PATCH', `/api/products/${id}`, admin, { customerId: null });
    expect(taken.statusCode).toBe(200);
    expect(taken.json().customerId).toBeNull();
  });

  it('changes lines as a whole, archives and deletes a product', async () => {
    const tail = (await send('POST', '/api/parts', admin, { name: 'Tail' })).json();
    const mouse = (
      await send('POST', '/api/products', admin, {
        name: 'Laser mouse',
        customerId: null,
        lines: [],
      })
    ).json();
    const changed = await send('PATCH', `/api/products/${mouse.id}`, admin, {
      lines: [{ partId: tail.id, quantity: 1, margin: { kind: 'count', value: 5 } }],
      archived: true,
    });
    expect(changed.json()).toMatchObject({
      archived: true,
      lines: [{ partId: tail.id, quantity: 1, margin: { kind: 'count', value: 5 } }],
    });
    const twice = await send('PATCH', `/api/products/${mouse.id}`, admin, {
      lines: [
        { partId: tail.id, quantity: 1, margin: null },
        { partId: tail.id, quantity: 2, margin: null },
      ],
    });
    expect(twice.statusCode).toBe(400);
    expect(twice.json().code).toBe('duplicate_part');
    expect((await send('DELETE', `/api/products/${mouse.id}`, admin)).statusCode).toBe(204);
    expect((await send('GET', `/api/products/${mouse.id}`, viewer)).statusCode).toBe(404);
  });

  it('refuses a margin that is not a whole number and a quantity of 0', async () => {
    const bell = (await send('POST', '/api/parts', admin, { name: 'Bell' })).json();
    for (const line of [
      { partId: bell.id, quantity: 0, margin: null },
      { partId: bell.id, quantity: 1, margin: { kind: 'percent', value: 2.5 } },
      { partId: bell.id, quantity: 1, margin: { kind: 'share', value: 2 } },
    ]) {
      const response = await send('POST', '/api/products', admin, {
        name: 'Jingle toy',
        customerId: null,
        lines: [line],
      });
      expect(response.statusCode).toBe(400);
    }
  });

  it('an archived part answers archived_part', async () => {
    const old = (await send('POST', '/api/parts', admin, { name: 'Old clip' })).json();
    await send('PATCH', `/api/parts/${old.id}`, admin, { archived: true });
    const response = await send('POST', '/api/products', admin, {
      name: 'Retro wand',
      customerId: null,
      lines: [{ partId: old.id, quantity: 1, margin: null }],
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('archived_part');
  });
});
