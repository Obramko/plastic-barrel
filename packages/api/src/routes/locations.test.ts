import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let admin: string;
let viewer: string;
let settingsOnly: string;

beforeAll(async () => {
  t = await createTestApp();
  await t.accounts.createRole('settings_only', {
    labels: { en: 'Settings only' },
    permissions: ['settings.manage', 'printers.view'],
  });
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('socks', 'meow-meow', ['viewer']);
  await t.createUser('tiger', 'roar-roar', ['settings_only']);
  admin = await t.login('whiskers', 'purr-purr');
  viewer = await t.login('socks', 'meow-meow');
  settingsOnly = await t.login('tiger', 'roar-roar');
});

afterAll(async () => {
  await t?.close();
});

const list = (session: string) =>
  t.app.inject({ method: 'GET', url: '/api/locations', cookies: { pb_session: session } });
const create = (session: string, payload: Record<string, unknown>) =>
  t.app.inject({
    method: 'POST',
    url: '/api/locations',
    cookies: { pb_session: session },
    payload,
  });
const change = (session: string, id: string, payload: Record<string, unknown>) =>
  t.app.inject({
    method: 'PUT',
    url: `/api/locations/${id}`,
    cookies: { pb_session: session },
    payload,
  });
const remove = (session: string, id: string) =>
  t.app.inject({ method: 'DELETE', url: `/api/locations/${id}`, cookies: { pb_session: session } });

const unknown = '00000000-0000-4000-8000-000000000000';

describe('location routes', () => {
  let annex: string;

  it('lists the default location for anyone who sees printers', async () => {
    const response = await list(viewer);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual([
      {
        id: expect.any(String),
        name: 'Farm',
        timeZone: null,
        isDefault: true,
        sort: 0,
        lastVisitAt: null,
        powerSourceId: null,
      },
    ]);
  });

  it('creates a location with a time zone and lists it after the default', async () => {
    const created = await create(admin, { name: 'Annex', timeZone: 'Europe/Paris' });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({
      name: 'Annex',
      timeZone: 'Europe/Paris',
      isDefault: false,
      lastVisitAt: null,
    });
    annex = created.json().id;
    const names = (await list(viewer)).json().map((location: { name: string }) => location.name);
    expect(names).toEqual(['Farm', 'Annex']);
  });

  it('creates a location without a time zone, which follows the farm', async () => {
    const created = await create(admin, { name: 'Cat shed' });
    expect(created.statusCode).toBe(201);
    expect(created.json().timeZone).toBeNull();
    expect((await remove(admin, created.json().id)).statusCode).toBe(204);
  });

  it.each([
    ['a UTC offset', { name: 'Loft', timeZone: '+02:00' }],
    ['an unknown zone', { name: 'Loft', timeZone: 'Catland/Purrville' }],
    ['a blank name', { name: '', timeZone: null }],
  ])('refuses %s with 400', async (_what, payload) => {
    const response = await create(admin, payload);
    expect(response.statusCode).toBe(400);
  });

  it('refuses a UTC offset when changing a location too', async () => {
    const response = await change(admin, annex, { timeZone: '+02:00' });
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('invalid_setting');
  });

  it('changes the name, the time zone and the order', async () => {
    const changed = await change(admin, annex, {
      name: 'Garage annex',
      timeZone: null,
      sort: 5,
    });
    expect(changed.statusCode).toBe(200);
    expect(changed.json()).toMatchObject({
      id: annex,
      name: 'Garage annex',
      timeZone: null,
      sort: 5,
    });
    const back = await change(admin, annex, { timeZone: 'Europe/Paris' });
    expect(back.json().timeZone).toBe('Europe/Paris');
    expect(back.json().name).toBe('Garage annex');
  });

  it('answers 404 for an unknown location', async () => {
    const changed = await change(admin, unknown, { name: 'Nowhere' });
    expect(changed.statusCode).toBe(404);
    expect(changed.json().code).toBe('location_not_found');
    expect((await remove(admin, unknown)).statusCode).toBe(404);
  });

  it('refuses to delete the default location', async () => {
    const [farm] = (await list(admin)).json();
    const response = await remove(admin, farm.id);
    expect(response.statusCode).toBe(409);
    expect(response.json().code).toBe('location_is_default');
  });

  it('refuses to delete a location that still has places, and deletes it once they are gone', async () => {
    const place = await t.places.create({
      name: 'Cat tower',
      kind: 'rack',
      rows: 1,
      columns: 1,
      locationId: annex,
    });
    const refused = await remove(admin, annex);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().code).toBe('location_has_places');
    expect(refused.json().error).toContain('Cat tower');
    await t.places.delete(place.id, t.clock.now());
    expect((await remove(admin, annex)).statusCode).toBe(204);
    expect((await list(admin)).json()).toHaveLength(1);
  });

  it('lifts the print blocks set on a location when it is deleted', async () => {
    const shed = (await create(admin, { name: 'Shed', timeZone: null })).json().id;
    const block = await t.printBlocks.create(
      {
        scope: { kind: 'location', id: shed },
        note: 'planned power cut',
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
    const changed: string[] = [];
    t.hooks.blockChanged.tap('test', ({ blockId }) => {
      changed.push(blockId);
    });
    expect((await remove(admin, shed)).statusCode).toBe(204);
    expect(await t.printBlocks.get(block.id)).toMatchObject({
      liftedAt: t.clock.now(),
      liftedBy: 'system',
    });
    // The blocks the farm keeps in memory are read again, as after a block route.
    expect(changed).toEqual([block.id]);
  });

  it('refuses to delete a location whose power source a printer elsewhere still uses', async () => {
    const shed = (await create(admin, { name: 'Garden shed', timeZone: null })).json().id;
    const inverter = await t.powerSources.create({
      locationId: shed,
      name: 'Shed inverter',
      capacity: 2,
    });
    const bench = await t.places.create({
      name: 'Potting bench',
      kind: 'table',
      rows: 1,
      columns: 1,
      locationId: shed,
    });
    const printer = await t.printers.create({
      adapter: 'moonraker',
      name: 'Pumpkin',
      baseUrl: 'http://127.0.0.1:9',
      apiKey: null,
      placement: { placeId: bench.id, row: 0, column: 0 },
      powerSourceId: inverter.id,
    });
    // Moving the place to another location leaves its printers on the shed's source.
    await t.places.update(bench.id, { locationId: (await t.locations.default()).id });
    const refused = await remove(admin, shed);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().code).toBe('location_power_in_use');
    expect(refused.json().error).toContain('Pumpkin');
    await t.printers.update(printer.id, { powerSourceId: null });
    expect((await remove(admin, shed)).statusCode).toBe(204);
    await t.printers.archive(printer.id, { at: t.clock.now() });
    await t.printers.deleteArchived(printer.id, t.clock.now());
    await t.places.delete(bench.id, t.clock.now());
  });

  it('lets only locations.manage create, change and delete', async () => {
    const [farm] = (await list(admin)).json();
    for (const session of [viewer, settingsOnly]) {
      expect((await create(session, { name: 'Loft', timeZone: null })).statusCode).toBe(403);
      expect((await change(session, farm.id, { name: 'Loft' })).statusCode).toBe(403);
      expect((await remove(session, farm.id)).statusCode).toBe(403);
    }
    expect((await list(settingsOnly)).statusCode).toBe(200);
  });

  it('publishes the printers again when a location is renamed', async () => {
    const [farm] = (await list(admin)).json();
    const added = await t.app.inject({
      method: 'POST',
      url: '/api/printers',
      cookies: { pb_session: admin },
      payload: { name: 'Luna', baseUrl: 'http://127.0.0.1:9', apiKey: null, placement: null },
    });
    expect(added.statusCode).toBe(201);
    const seen: string[] = [];
    t.hooks.printerUpdated.tap('locations-test', (printer) => {
      seen.push(printer.location.name);
    });
    expect((await change(admin, farm.id, { name: 'Cat farm' })).statusCode).toBe(200);
    expect(seen).toContain('Cat farm');
  });
});
