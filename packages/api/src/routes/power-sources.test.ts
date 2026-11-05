import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let admin: string;
let viewer: string;
let farmId: string;

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('socks', 'meow-meow', ['viewer']);
  admin = await t.login('whiskers', 'purr-purr');
  viewer = await t.login('socks', 'meow-meow');
  farmId = (await t.locations.default()).id;
});

afterAll(async () => {
  await t?.close();
});

const send = (
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  url: string,
  session: string,
  payload?: Record<string, unknown>,
) =>
  t.app.inject({
    method,
    url,
    cookies: { pb_session: session },
    ...(payload === undefined ? {} : { payload }),
  });
const list = (session: string) => send('GET', '/api/power-sources', session);
const create = (session: string, payload: Record<string, unknown>) =>
  send('POST', '/api/power-sources', session, payload);
const change = (session: string, id: string, payload: Record<string, unknown>) =>
  send('PUT', `/api/power-sources/${id}`, session, payload);
const remove = (session: string, id: string) => send('DELETE', `/api/power-sources/${id}`, session);
const addPrinter = (name: string, extra: Record<string, unknown> = {}) =>
  send('POST', '/api/printers', admin, {
    name,
    baseUrl: 'http://127.0.0.1:9',
    apiKey: null,
    ...extra,
  });

const unknown = '00000000-0000-4000-8000-000000000000';

describe('power source routes', () => {
  let shelf: string;

  it('creates a source and lists it for anyone who sees printers', async () => {
    const created = await create(admin, {
      locationId: farmId,
      name: 'Shelf circuit',
      capacity: 3,
    });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toEqual({
      id: expect.any(String),
      locationId: farmId,
      name: 'Shelf circuit',
      capacity: 3,
    });
    shelf = created.json().id;
    const listed = await list(viewer);
    expect(listed.statusCode).toBe(200);
    expect(listed.json()).toEqual([
      {
        ...created.json(),
        heating: 0,
        drawing: [],
        serves: { location: false, places: [], printers: [] },
      },
    ]);
  });

  it.each([
    ['a capacity of 0', { name: 'Dead outlet', capacity: 0 }],
    ['a blank name', { name: '', capacity: 2 }],
    ['no capacity', { name: 'Loose wire' }],
  ])('refuses %s with 400', async (_what, payload) => {
    const response = await create(admin, { locationId: farmId, ...payload });
    expect(response.statusCode).toBe(400);
  });

  it('refuses a location that does not exist', async () => {
    const response = await create(admin, { locationId: unknown, name: 'Ghost', capacity: 1 });
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('unknown_location');
  });

  it('capacity change raises the hook', async () => {
    const seen: string[] = [];
    t.hooks.powerChanged.tap('power-test', ({ sourceId }) => {
      seen.push(sourceId);
    });
    const renamed = await change(admin, shelf, { name: 'Cat shelf circuit' });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json()).toMatchObject({ name: 'Cat shelf circuit', capacity: 3 });
    expect(seen).toEqual([]);
    const same = await change(admin, shelf, { capacity: 3 });
    expect(same.statusCode).toBe(200);
    expect(seen).toEqual([]);
    const changed = await change(admin, shelf, { capacity: 5 });
    expect(changed.statusCode).toBe(200);
    expect(changed.json().capacity).toBe(5);
    expect(seen).toEqual([shelf]);
  });

  it('answers 404 for an unknown source', async () => {
    const changed = await change(admin, unknown, { capacity: 2 });
    expect(changed.statusCode).toBe(404);
    expect(changed.json().code).toBe('power_source_not_found');
    const removed = await remove(admin, unknown);
    expect(removed.statusCode).toBe(404);
    expect(removed.json().code).toBe('power_source_not_found');
  });

  it('a printer without a source has no limit', async () => {
    const added = await addPrinter('Luna');
    expect(added.statusCode).toBe(201);
    expect(added.json().power).toBeNull();
    const fetched = await send('GET', `/api/printers/${added.json().id}`, viewer);
    expect(fetched.json().power).toBeNull();
  });

  it('shows the source and the start cost on the printer and keeps them current', async () => {
    const added = await addPrinter('Mittens', { powerSourceId: shelf });
    expect(added.statusCode).toBe(201);
    expect(added.json().power).toEqual({
      sourceId: shelf,
      sourceName: 'Cat shelf circuit',
      cost: 1,
      from: 'printer',
    });
    const seen: string[] = [];
    t.hooks.printerUpdated.tap('power-view-test', (printer) => {
      if (printer.power !== null) seen.push(printer.power.sourceName);
    });
    expect((await change(admin, shelf, { name: 'Shelf fuse' })).statusCode).toBe(200);
    expect(seen).toContain('Shelf fuse');
    await send('PUT', `/api/printers/${added.json().id}/settings`, admin, { startCost: 3 });
    const moved = await send('GET', `/api/printers/${added.json().id}`, admin);
    expect(moved.json().power).toEqual({
      sourceId: shelf,
      sourceName: 'Shelf fuse',
      cost: 3,
      from: 'printer',
    });
    const cleared = await send('PATCH', `/api/printers/${added.json().id}`, admin, {
      powerSourceId: null,
    });
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json().power).toBeNull();
  });

  it('delete refused while in use', async () => {
    const added = await addPrinter('Socks', { powerSourceId: shelf });
    expect(added.statusCode).toBe(201);
    const refused = await remove(admin, shelf);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().code).toBe('power_source_in_use');
    expect(refused.json().error).toContain('1 printers');
    expect((await list(admin)).json()).toHaveLength(1);
    await send('PATCH', `/api/printers/${added.json().id}`, admin, { powerSourceId: null });
    expect((await remove(admin, shelf)).statusCode).toBe(204);
    expect((await list(admin)).json()).toEqual([]);
  });

  it('a source in another location is refused', async () => {
    const garage = (
      await send('POST', '/api/locations', admin, { name: 'Garage', timeZone: null })
    ).json().id;
    const fuse = (
      await create(admin, { locationId: garage, name: 'Garage fuse', capacity: 2 })
    ).json().id;
    const refused = await addPrinter('Tiger', { powerSourceId: fuse });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().code).toBe('power_source_other_location');
    const tiger = await addPrinter('Tiger');
    const patched = await send('PATCH', `/api/printers/${tiger.json().id}`, admin, {
      powerSourceId: fuse,
    });
    expect(patched.statusCode).toBe(400);
    expect(patched.json().code).toBe('power_source_other_location');
    const unknownSource = await send('PATCH', `/api/printers/${tiger.json().id}`, admin, {
      powerSourceId: unknown,
    });
    expect(unknownSource.statusCode).toBe(400);
    expect(unknownSource.json().code).toBe('unknown_power_source');
    // Standing in the garage makes the same source fine.
    const bench = await t.places.create({
      name: 'Garage bench',
      kind: 'table',
      rows: 1,
      columns: 1,
      locationId: garage,
    });
    const placed = await addPrinter('Ginger', {
      powerSourceId: fuse,
      placement: { placeId: bench.id, row: 0, column: 0 },
    });
    expect(placed.statusCode).toBe(201);
    expect(placed.json().power).toMatchObject({ sourceId: fuse, cost: 1 });
  });

  it('a source on a location or a place serves the printers that follow it', async () => {
    const loft = (await send('POST', '/api/locations', admin, { name: 'Loft' })).json().id;
    const main = (await create(admin, { locationId: loft, name: 'Loft main', capacity: 4 })).json()
      .id;
    const inverter = (
      await create(admin, { locationId: loft, name: 'Loft inverter', capacity: 2 })
    ).json().id;
    const set = await send('PUT', `/api/locations/${loft}`, admin, { powerSourceId: main });
    expect(set.statusCode).toBe(200);
    expect(set.json().powerSourceId).toBe(main);
    const elsewhere = await send('PUT', `/api/locations/${farmId}`, admin, { powerSourceId: main });
    expect(elsewhere.statusCode).toBe(400);
    expect(elsewhere.json().code).toBe('power_source_other_location');
    const shelfPlace = await send('POST', '/api/places', admin, {
      name: 'Loft shelf',
      kind: 'rack',
      rows: 1,
      columns: 2,
      locationId: loft,
      powerSourceId: inverter,
    });
    expect(shelfPlace.statusCode).toBe(201);
    expect(shelfPlace.json().powerSourceId).toBe(inverter);
    const pumpkin = await addPrinter('Pumpkin', {
      placement: { placeId: shelfPlace.json().id, row: 0, column: 0 },
    });
    expect(pumpkin.json().power).toMatchObject({ sourceId: inverter, from: 'place' });
    const byId = async () =>
      Object.fromEntries(
        (await list(viewer)).json().map((source: { id: string }) => [source.id, source]),
      );
    expect((await byId())[inverter]).toMatchObject({
      drawing: [{ id: pumpkin.json().id, name: 'Pumpkin' }],
      serves: { location: false, places: [{ id: shelfPlace.json().id, name: 'Loft shelf' }] },
    });
    expect((await byId())[main]).toMatchObject({ drawing: [], serves: { location: true } });
    const unset = await send('PATCH', `/api/places/${shelfPlace.json().id}`, admin, {
      powerSourceId: null,
    });
    expect(unset.statusCode).toBe(200);
    expect((await byId())[main].drawing.map((p: { name: string }) => p.name)).toEqual(['Pumpkin']);
    const refused = await remove(admin, main);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().code).toBe('power_source_in_use');
  });

  it('lets only power.manage create, change and delete', async () => {
    const created = (
      await create(admin, { locationId: farmId, name: 'Desk strip', capacity: 1 })
    ).json().id;
    expect((await create(viewer, { locationId: farmId, name: 'X', capacity: 1 })).statusCode).toBe(
      403,
    );
    expect((await change(viewer, created, { capacity: 2 })).statusCode).toBe(403);
    expect((await remove(viewer, created)).statusCode).toBe(403);
    expect((await list(viewer)).statusCode).toBe(200);
  });
});
