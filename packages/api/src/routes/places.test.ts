import { LocationRepository } from '@plastic-barrel/db';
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

// Nothing listens there; the printer stays offline, which is all these tests need.
const offline = 'http://127.0.0.1:9';

async function addPlace(payload: Record<string, unknown>) {
  return t.app.inject({
    method: 'POST',
    url: '/api/places',
    cookies: { pb_session: admin },
    payload,
  });
}

async function addPrinter(name: string, placement: Record<string, unknown> | null) {
  return t.app.inject({
    method: 'POST',
    url: '/api/printers',
    cookies: { pb_session: admin },
    payload: { name, baseUrl: offline, apiKey: null, placement },
  });
}

async function printer(id: string) {
  return (
    await t.app.inject({
      method: 'GET',
      url: `/api/printers/${id}`,
      cookies: { pb_session: admin },
    })
  ).json();
}

describe('place routes', () => {
  let tower: string;
  let luna: string;

  it('creates a place for printers.manage and lists it for printers.view', async () => {
    const created = await addPlace({ name: 'Cat tower', kind: 'rack', rows: 2, columns: 3 });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ name: 'Cat tower', kind: 'rack', rows: 2, columns: 3 });
    tower = created.json().id;

    const list = await t.app.inject({
      method: 'GET',
      url: '/api/places',
      cookies: { pb_session: viewer },
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().map((place: { name: string }) => place.name)).toEqual(['Cat tower']);

    const refused = await t.app.inject({
      method: 'POST',
      url: '/api/places',
      cookies: { pb_session: viewer },
      payload: { name: 'Laser mouse corner', kind: 'floor', rows: 1, columns: 1 },
    });
    expect(refused.statusCode).toBe(403);
  });

  it.each([
    ['an unknown kind', { name: 'Box', kind: 'box', rows: 1, columns: 1 }],
    ['no rows', { name: 'Box', kind: 'table', rows: 0, columns: 1 }],
    ['more than 20 columns', { name: 'Box', kind: 'table', rows: 1, columns: 21 }],
    ['an empty name', { name: '', kind: 'table', rows: 1, columns: 1 }],
  ])('refuses a place with %s', async (_, payload) => {
    expect((await addPlace(payload)).statusCode).toBe(400);
  });

  it('puts a printer in a cell and shows the place on its view', async () => {
    const created = await addPrinter('Luna', { placeId: tower, row: 1, column: 2 });
    expect(created.statusCode).toBe(201);
    luna = created.json().id;
    expect(created.json().place).toEqual({ id: tower, name: 'Cat tower', row: 1, column: 2 });
  });

  it("shows the printer's location, which follows its place", async () => {
    const withoutPlace = (await addPrinter('Socks', null)).json();
    expect(withoutPlace.location).toMatchObject({ name: 'Farm' });
    expect((await printer(luna)).location).toEqual(withoutPlace.location);

    const annex = await new LocationRepository(t.database.db).create({
      name: 'Annex',
      timeZone: null,
    });
    const moved = await t.app.inject({
      method: 'PATCH',
      url: `/api/places/${tower}`,
      cookies: { pb_session: admin },
      payload: { locationId: annex.id },
    });
    expect(moved.statusCode).toBe(200);
    expect(moved.json().locationId).toBe(annex.id);
    expect((await printer(luna)).location).toEqual({ id: annex.id, name: 'Annex' });
    expect((await printer(withoutPlace.id)).location).toEqual(withoutPlace.location);
  });

  it("announces the printers' new location on the event stream when a place moves", async () => {
    const garage = await new LocationRepository(t.database.db).create({
      name: 'Garage',
      timeZone: null,
    });
    const seen: Array<{ name: string; location: string }> = [];
    t.hooks.printerUpdated.tap('places-test', (view) => {
      seen.push({ name: view.name, location: view.location.name });
    });
    const moved = await t.app.inject({
      method: 'PATCH',
      url: `/api/places/${tower}`,
      cookies: { pb_session: admin },
      payload: { locationId: garage.id },
    });
    expect(moved.statusCode).toBe(200);
    expect(seen).toContainEqual({ name: 'Luna', location: 'Garage' });
    expect(seen).not.toContainEqual({ name: 'Socks', location: 'Garage' });
  });

  it('refuses a place in an unknown location', async () => {
    const unknown = '00000000-0000-4000-8000-000000000000';
    const created = await addPlace({
      name: 'Nowhere',
      kind: 'floor',
      rows: 1,
      columns: 1,
      locationId: unknown,
    });
    expect(created.statusCode).toBe(400);
    expect(created.json().code).toBe('unknown_location');
    const moved = await t.app.inject({
      method: 'PATCH',
      url: `/api/places/${tower}`,
      cookies: { pb_session: admin },
      payload: { locationId: unknown },
    });
    expect(moved.statusCode).toBe(400);
  });

  it('refuses an occupied cell with 409 and a cell outside the place with 400', async () => {
    const taken = await addPrinter('Mittens', { placeId: tower, row: 1, column: 2 });
    expect(taken.statusCode).toBe(409);
    expect(taken.json().error).toContain('Luna');

    const outside = await addPrinter('Mittens', { placeId: tower, row: 2, column: 0 });
    expect(outside.statusCode).toBe(400);
    const unknown = await addPrinter('Mittens', {
      placeId: '00000000-0000-4000-8000-000000000000',
      row: 0,
      column: 0,
    });
    expect(unknown.statusCode).toBe(400);

    const mittens = (await addPrinter('Mittens', null)).json().id;
    const moved = await t.app.inject({
      method: 'PATCH',
      url: `/api/printers/${mittens}`,
      cookies: { pb_session: admin },
      payload: { placement: { placeId: tower, row: 1, column: 2 } },
    });
    expect(moved.statusCode).toBe(409);
    expect((await printer(mittens)).place).toBeNull();
  });

  it('refuses to shrink a place under a printer', async () => {
    const response = await t.app.inject({
      method: 'PATCH',
      url: `/api/places/${tower}`,
      cookies: { pb_session: admin },
      payload: { columns: 2 },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toContain('Luna');
    expect(response.json().code).toBe('shrink');
  });

  it('shows a renamed place on its printers at once', async () => {
    const response = await t.app.inject({
      method: 'PATCH',
      url: `/api/places/${tower}`,
      cookies: { pb_session: admin },
      payload: { name: 'Scratching post', rows: 3 },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ name: 'Scratching post', rows: 3, columns: 3 });
    expect((await printer(luna)).place?.name).toBe('Scratching post');
  });

  it('refuses to delete a place with an open print block, and deletes it after the block is lifted', async () => {
    const place = (await addPlace({ name: 'Cat tree', kind: 'rack', rows: 1, columns: 1 })).json()
      .id;
    const block = await t.printBlocks.create(
      {
        scope: { kind: 'place', id: place },
        note: 'neighbours sleep',
        timing: { kind: 'once', from: null, until: null },
        policy: {
          overrunMin: 0,
          preheatBeforeEndMin: 0,
          autoStartAfter: false,
          measurementsAllowed: false,
        },
        announce: { recipients: 'nobody', groupChats: false },
        setById: null,
        setBy: 'whiskers',
      },
      t.clock.now(),
    );
    const refused = await t.app.inject({
      method: 'DELETE',
      url: `/api/places/${place}`,
      cookies: { pb_session: admin },
    });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().code).toBe('place_has_blocks');
    await t.printBlocks.lift(block.id, 'whiskers', t.clock.now());
    const removed = await t.app.inject({
      method: 'DELETE',
      url: `/api/places/${place}`,
      cookies: { pb_session: admin },
    });
    expect(removed.statusCode).toBe(204);
  });

  it('unplaces the printers of a deleted place', async () => {
    const response = await t.app.inject({
      method: 'DELETE',
      url: `/api/places/${tower}`,
      cookies: { pb_session: admin },
    });
    expect(response.statusCode).toBe(204);
    expect((await printer(luna)).place).toBeNull();
    const again = await t.app.inject({
      method: 'DELETE',
      url: `/api/places/${tower}`,
      cookies: { pb_session: admin },
    });
    expect(again.statusCode).toBe(404);
  });
});
