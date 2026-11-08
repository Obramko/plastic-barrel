import type { BedMeasurement } from '@plastic-barrel/core';
import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let sim: MoonrakerSim;
let admin: string;
let keeper: string;
let viewer: string;
let stranger: string;
const heardQueues: string[] = [];

beforeAll(async () => {
  t = await createTestApp();
  sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
  await t.accounts.createRole('keeper', {
    labels: { en: 'Keeper' },
    permissions: ['printers.view', 'printers.manage'],
  });
  await t.accounts.createRole('stranger', {
    labels: { en: 'Stranger' },
    permissions: ['tokens.own'],
  });
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('tiger', 'roar-roar', ['keeper']);
  await t.createUser('socks', 'meow-meow', ['viewer']);
  await t.createUser('felix', 'hiss-hiss', ['stranger']);
  admin = await t.login('whiskers', 'purr-purr');
  keeper = await t.login('tiger', 'roar-roar');
  viewer = await t.login('socks', 'meow-meow');
  stranger = await t.login('felix', 'hiss-hiss');
  t.hooks.queueChanged.tapPromise('test', async ({ queueId }) => {
    heardQueues.push(queueId);
  });
});

afterAll(async () => {
  await t?.close();
  await sim?.stop();
});

async function until(what: string, condition: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

const call = (
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  session: string,
  url: string,
  payload?: Record<string, unknown>,
) =>
  t.app.inject({
    method,
    url,
    cookies: { pb_session: session },
    ...(payload === undefined ? {} : { payload }),
  });

async function addPrinter(
  name: string,
  extra: Record<string, unknown> = {},
  baseUrl = sim.url,
): Promise<string> {
  const created = await call('POST', admin, '/api/printers', {
    name,
    baseUrl,
    apiKey: 'cat-key',
    ...extra,
  });
  expect(created.statusCode).toBe(201);
  return created.json().id;
}

const archive = (session: string, id: string) =>
  call('POST', session, `/api/printers/${id}/archive`);
const restore = (session: string, id: string, payload: Record<string, unknown> = {}) =>
  call('POST', session, `/api/archive/printers/${id}/restore`, payload);
const activeNames = async () =>
  (await call('GET', viewer, '/api/printers')).json().map((p: { name: string }) => p.name);
const archivedNames = async () =>
  (await call('GET', viewer, '/api/archive/printers')).json().map((p: { name: string }) => p.name);

function measurement(printerId: string): Omit<BedMeasurement, 'id'> {
  return {
    printerId,
    kind: 'controlled',
    outcome: 'done',
    trigger: 'manual',
    startedAt: new Date('2026-10-20T03:00:00Z'),
    durationS: 1500,
    bedTemperatureC: 60,
    nozzleTemperatureC: null,
    matrix: [
      [0, 0.1],
      [0.2, 0.3],
    ],
    min: [10, 10],
    max: [200, 200],
    deviationMm: 0.3,
    limitMm: 0.5,
    error: null,
  };
}

describe('queues hear when a printer leaves them', () => {
  it('archiving and then deleting a printer announces the queues it served', async () => {
    const id = await addPrinter('Queue cat');
    const cafe = await t.queues.create({ name: 'Cat Café' });
    const other = await t.queues.create({ name: 'Cat Tower' });
    await t.queues.setServing(id, [cafe.id]);
    heardQueues.length = 0;
    expect((await archive(admin, id)).statusCode).toBe(200);
    expect(heardQueues).toEqual([cafe.id]);
    heardQueues.length = 0;
    expect((await call('DELETE', admin, `/api/printers/${id}`)).statusCode).toBe(204);
    expect(heardQueues).toEqual([cafe.id]);
    expect(heardQueues).not.toContain(other.id);
  });
});

describe('archive routes', () => {
  it('archive needs printers.archive', async () => {
    const id = await addPrinter('Needs Permission');
    expect((await archive(keeper, id)).statusCode).toBe(403);
    expect((await archive(viewer, id)).statusCode).toBe(403);
    expect((await call('GET', keeper, `/api/printers/${id}/archive-check`)).statusCode).toBe(403);
    expect((await restore(keeper, id)).statusCode).toBe(403);
    expect(await activeNames()).toContain('Needs Permission');
  });

  it('GET /api/archive/printers needs printers.view', async () => {
    expect((await call('GET', stranger, '/api/archive/printers')).statusCode).toBe(403);
    expect(
      (await call('GET', stranger, '/api/archive/printers/00000000-0000-4000-8000-000000000000'))
        .statusCode,
    ).toBe(403);
    expect((await call('GET', viewer, '/api/archive/printers')).statusCode).toBe(200);
  });

  it('archive answers 409 printing for a printing printer', async () => {
    const busy = await MoonrakerSim.start({ apiKey: 'cat-key' });
    try {
      const id = await addPrinter('Biscuit', {}, busy.url);
      busy.setStatus({ print_stats: { state: 'printing', filename: 'laser-mouse.gcode' } });
      await until('printing', () => t.farm.view(id)?.state === 'printing');
      const refused = await archive(admin, id);
      expect(refused.statusCode).toBe(409);
      expect(refused.json()).toMatchObject({
        code: 'printing',
        error: 'Biscuit is printing',
        state: 'printing',
      });
      expect(await activeNames()).toContain('Biscuit');
      expect(await archivedNames()).not.toContain('Biscuit');
    } finally {
      await busy.stop();
    }
  });

  it('archive removes the printer from GET /api/printers and lists it in GET /api/archive/printers', async () => {
    const id = await addPrinter('Mittens');
    await t.printerLog.add(
      id,
      {
        condition: 'host_overheating',
        subject: null,
        severity: 'warning',
        message: null,
        value: 90,
      },
      t.clock.now(),
    );
    const archived = await archive(admin, id);
    expect(archived.statusCode).toBe(200);
    expect(archived.json()).toMatchObject({
      id,
      name: 'Mittens',
      archivedAt: t.clock.now().toISOString(),
      archivedFrom: null,
      sharedLightsStopped: [],
    });
    expect(await activeNames()).not.toContain('Mittens');
    expect((await call('GET', viewer, `/api/printers/${id}`)).statusCode).toBe(404);
    const listed = (await call('GET', viewer, '/api/archive/printers')).json();
    expect(listed).toContainEqual({
      id,
      name: 'Mittens',
      modelName: null,
      imageId: null,
      archivedAt: t.clock.now().toISOString(),
      archivedFrom: null,
    });
    const detail = await call('GET', viewer, `/api/archive/printers/${id}`);
    expect(detail.statusCode).toBe(200);
    expect(detail.json()).toMatchObject({
      name: 'Mittens',
      counts: { bedMeasurements: 0, configVersions: expect.any(Number) },
    });
    // The warning and the archive event; a backup may have logged a configuration change too.
    expect(detail.json().counts.log).toBeGreaterThanOrEqual(2);
    // Archiving twice finds nothing active.
    expect((await archive(admin, id)).statusCode).toBe(404);
  });

  it('GET /api/archive/printers/:id answers 404 for an active or unknown printer', async () => {
    const id = await addPrinter('Still Active');
    expect((await call('GET', viewer, `/api/archive/printers/${id}`)).statusCode).toBe(404);
    expect(
      (await call('GET', viewer, '/api/archive/printers/00000000-0000-4000-8000-000000000000'))
        .statusCode,
    ).toBe(404);
    expect(
      (await call('POST', admin, '/api/printers/00000000-0000-4000-8000-000000000000/archive'))
        .statusCode,
    ).toBe(404);
  });

  it('archive stores where it stood, as data, from the place', async () => {
    const warehouse = await t.locations.create({ name: 'Warehouse', timeZone: null });
    const rack = await t.places.create({
      name: 'left rack',
      kind: 'rack',
      rows: 3,
      columns: 3,
      locationId: warehouse.id,
    });
    const id = await addPrinter('Luna', { placement: { placeId: rack.id, row: 1, column: 2 } });
    const archived = await archive(admin, id);
    expect(archived.statusCode).toBe(200);
    const stood = { placeName: 'left rack', row: 1, column: 2, locationName: 'Warehouse' };
    expect(archived.json().archivedFrom).toEqual(stood);
    expect((await call('GET', viewer, `/api/archive/printers/${id}`)).json().archivedFrom).toEqual(
      stood,
    );
    // The cell is free again.
    const next = await addPrinter('Pounce', { placement: { placeId: rack.id, row: 1, column: 2 } });
    expect(next).not.toBe(id);
  });

  it('photo routes answer 404 for an archived printer and leave its photo alone', async () => {
    const id = await addPrinter('Photo Cat');
    const photo = Buffer.from('ffd8ffe0706f756e6365', 'hex');
    const uploaded = await t.app.inject({
      method: 'PUT',
      url: `/api/printers/${id}/photo`,
      cookies: { pb_session: admin },
      headers: { 'content-type': 'image/jpeg' },
      payload: photo,
    });
    expect(uploaded.statusCode).toBe(200);
    const imageId: string = uploaded.json().photo.id;
    expect((await archive(admin, id)).statusCode).toBe(200);
    const replaced = await t.app.inject({
      method: 'PUT',
      url: `/api/printers/${id}/photo`,
      cookies: { pb_session: admin },
      headers: { 'content-type': 'image/jpeg' },
      payload: Buffer.from('ffd8ffe0706f756e6366', 'hex'),
    });
    expect(replaced.statusCode).toBe(404);
    expect((await call('DELETE', admin, `/api/printers/${id}/photo`)).statusCode).toBe(404);
    expect((await t.printers.getArchived(id))?.imageId).toBe(imageId);
  });

  it('writes the archive and the restore to the printer log, naming who did it', async () => {
    const id = await addPrinter('Logged Cat');
    expect((await archive(admin, id)).statusCode).toBe(200);
    t.clock.advance(60_000);
    expect((await restore(admin, id)).statusCode).toBe(200);
    const log = (await call('GET', viewer, `/api/printers/${id}/log`)).json();
    const moments = log.filter((e: { condition: string }) =>
      ['archived', 'restored'].includes(e.condition),
    );
    expect(moments).toMatchObject([
      { condition: 'restored', subject: 'whiskers', severity: 'info' },
      { condition: 'archived', subject: 'whiskers', severity: 'info' },
    ]);
  });

  it("archive lifts the printer's blocks and announces them", async () => {
    const id = await addPrinter('Blocked Cat');
    const block = await t.printBlocks.create(
      {
        scope: { kind: 'printer', id },
        note: 'bed is being replaced',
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
    t.hooks.blockChanged.tap('archive-test', ({ blockId }) => {
      changed.push(blockId);
    });
    expect((await archive(admin, id)).statusCode).toBe(200);
    expect(await t.printBlocks.get(block.id)).toMatchObject({
      liftedAt: t.clock.now(),
      liftedBy: 'system',
    });
    expect(changed).toEqual([block.id]);
  });

  it('archive-check names the shared lights the printer drives', async () => {
    const id = await addPrinter('Lamp Cat');
    const friend = await addPrinter('Lamp Friend');
    await t.lights.createShared({
      name: 'Shelf lamp',
      kind: 'moonraker_power',
      params: { device: 'shelf' },
      cameras: [],
      tuning: {},
      printerIds: [id, friend],
      drivingPrinterId: id,
    });
    const check = await call('GET', admin, `/api/printers/${id}/archive-check`);
    expect(check.statusCode).toBe(200);
    expect(check.json()).toEqual({ sharedLights: ['Shelf lamp'], folderHeir: null });
    expect((await call('GET', admin, `/api/printers/${friend}/archive-check`)).json()).toEqual({
      sharedLights: [],
      folderHeir: null,
    });
    const archived = await archive(admin, id);
    expect(archived.json().sharedLightsStopped).toEqual(['Shelf lamp']);
    expect((await call('GET', admin, `/api/printers/${id}/archive-check`)).statusCode).toBe(404);
  });

  it('restore answers 409 name_taken and succeeds with a new name in the body', async () => {
    const id = await addPrinter('Tabby');
    expect((await archive(admin, id)).statusCode).toBe(200);
    await addPrinter('Tabby');
    const taken = await restore(admin, id);
    expect(taken.statusCode).toBe(409);
    expect(taken.json().code).toBe('name_taken');
    expect(await archivedNames()).toContain('Tabby');
    const renamed = await restore(admin, id, { name: ' Tabby 2 ' });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json()).toMatchObject({ id, name: 'Tabby 2' });
    expect(await archivedNames()).not.toContain('Tabby');
    expect((await restore(admin, id, { name: '' })).statusCode).toBe(400);
    expect((await restore(admin, id, { name: '   ' })).statusCode).toBe(400);
  });

  it('restore brings the printer back to GET /api/printers without a place', async () => {
    const rack = await t.places.create({ name: 'top shelf', kind: 'table', rows: 1, columns: 2 });
    const id = await addPrinter('Ginger', { placement: { placeId: rack.id, row: 0, column: 1 } });
    await until('first connection', () => t.farm.view(id)?.snapshot.klippy === 'ready');
    expect((await archive(admin, id)).statusCode).toBe(200);
    expect(t.farm.view(id)).toBeNull();
    const restored = await restore(admin, id);
    expect(restored.statusCode).toBe(200);
    expect(restored.json()).toMatchObject({ id, name: 'Ginger', place: null });
    expect(await activeNames()).toContain('Ginger');
    expect((await call('GET', viewer, `/api/printers/${id}`)).json().place).toBeNull();
    // The check latch is set again by the first connection.
    await until('needs check', () => t.farm.view(id)?.needsCheck != null);
    expect(t.farm.view(id)?.needsCheck).toMatchObject({ reason: 'first_connection' });
    // An active or unknown printer is nothing to restore.
    expect((await restore(admin, id)).statusCode).toBe(404);
    expect((await restore(admin, '00000000-0000-4000-8000-000000000000')).statusCode).toBe(404);
  });

  it('the log, bed measurements and configuration backup list/version/diff answer 200 for an archived printer', async () => {
    const own = await MoonrakerSim.start({ apiKey: 'cat-key' });
    try {
      own.setConfigFiles({ 'printer.cfg': '[printer]\nmax_velocity: 300\n' });
      const id = await addPrinter('Archivist', {}, own.url);
      const versions = async () =>
        (await call('GET', admin, `/api/printers/${id}/config-backups`)).json().files;
      await until('the first backup', async () => (await versions()).length > 0);
      own.setConfigFiles({ 'printer.cfg': '[printer]\nmax_velocity: 250\n' });
      expect((await call('POST', admin, `/api/printers/${id}/config-backups`)).statusCode).toBe(
        200,
      );
      await t.bedMeasurements.add(measurement(id));

      expect((await archive(admin, id)).statusCode).toBe(200);

      const log = await call('GET', viewer, `/api/printers/${id}/log`);
      expect(log.statusCode).toBe(200);
      expect(log.json().length).toBeGreaterThan(0);
      const bed = await call('GET', viewer, `/api/printers/${id}/bed-measurements`);
      expect(bed.statusCode).toBe(200);
      expect(bed.json().items).toHaveLength(1);
      const list = await call('GET', viewer, `/api/printers/${id}/config-backups`);
      expect(list.statusCode).toBe(200);
      const file = list.json().files.find((f: { path: string }) => f.path === 'printer.cfg');
      const [newer, older] = file.versions as Array<{ id: number }>;
      expect(older).toBeDefined();
      const base = `/api/printers/${id}/config-backups`;
      const version = await call('GET', admin, `${base}/versions/${older?.id}`);
      expect(version.statusCode).toBe(200);
      expect(version.json().content).toContain('max_velocity: 300');
      const diff = await call('GET', admin, `${base}/diff?from=${older?.id}&to=${newer?.id}`);
      expect(diff.statusCode).toBe(200);
    } finally {
      await own.stop();
    }
  });

  it('POST /api/printers/:id/config-backups answers 404 for an archived printer', async () => {
    const id = await addPrinter('Retired');
    expect((await archive(admin, id)).statusCode).toBe(200);
    expect((await call('POST', admin, `/api/printers/${id}/config-backups`)).statusCode).toBe(404);
  });

  it('patching an archived printer answers 404', async () => {
    const id = await addPrinter('Pensioner');
    expect((await archive(admin, id)).statusCode).toBe(200);
    const patched = await call('PATCH', admin, `/api/printers/${id}`, { name: 'Young Again' });
    expect(patched.statusCode).toBe(404);
    expect(await archivedNames()).toContain('Pensioner');
  });

  it('unknown printers still answer 404 on the read routes', async () => {
    const nobody = '00000000-0000-4000-8000-000000000000';
    for (const path of ['log', 'bed-measurements', 'config-backups']) {
      expect((await call('GET', viewer, `/api/printers/${nobody}/${path}`)).statusCode).toBe(404);
    }
  });

  it('creating a printer with a taken name answers 409 name_taken', async () => {
    await addPrinter('Smokey');
    const again = await call('POST', admin, '/api/printers', {
      name: ' smokey ',
      baseUrl: sim.url,
      apiKey: 'cat-key',
    });
    expect(again.statusCode).toBe(409);
    expect(again.json().code).toBe('name_taken');
    const other = await addPrinter('Smokey Two');
    const renamed = await call('PATCH', admin, `/api/printers/${other}`, { name: 'SMOKEY' });
    expect(renamed.statusCode).toBe(409);
    expect(renamed.json().code).toBe('name_taken');
  });
});
