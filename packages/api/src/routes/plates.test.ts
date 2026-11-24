import { Readable } from 'node:stream';
import { rectangleBed } from '@plastic-barrel/core';
import { GCODE_KIND, PlateFileRepository } from '@plastic-barrel/db';
import { type SeededCatalog, seedCatalog } from '@plastic-barrel/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let admin: string;
let operator: string;
let seeded: SeededCatalog;

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('mittens', 'mew-mew-mew', ['operator']);
  admin = await t.login('whiskers', 'purr-purr');
  operator = await t.login('mittens', 'mew-mew-mew');
  seeded = await seedCatalog(t.database.db, t.files);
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

describe('plate routes', () => {
  it('reads plates with their versions, slots and unmapped colours, never a colour', async () => {
    const list = await send('GET', '/api/plates', operator);
    expect(list.statusCode).toBe(200);
    expect(list.json().map((plate: { name: string }) => plate.name)).toEqual([
      'Feather clips',
      'Laser mice',
      'Wand handles x4',
    ]);
    const mice = (await send('GET', `/api/plates/${seeded.plates.mice}`, operator)).json();
    expect(mice.versions[0]).toMatchObject({
      number: 1,
      hasFile: true,
      slots: [{ slot: 0, filamentProfileId: seeded.profiles.pla, grams: 36 }],
      unmapped: [{ partId: seeded.parts.mouse, roleId: seeded.roles.ears }],
    });
    expect(JSON.stringify(mice)).not.toMatch(/colourHex|"colour"/);
  });

  it("a version gives the slicer's print time and the one from its finished prints", async () => {
    const read = async () =>
      (await send('GET', `/api/plates/${seeded.plates.clips}`, operator)).json().versions[0];
    const version = await read();
    expect(version).toMatchObject({ durationS: expect.any(Number), historyS: null });
    for (const [minute, printedS] of [
      [1, 3000],
      [2, 3200],
      [3, 3100],
    ] as const) {
      const at = new Date(Date.UTC(2026, 10, 7, 10, minute));
      await t.runs.create({
        printerId: (
          await t.printers.create({
            name: `Socks ${minute}`,
            adapter: 'moonraker',
            baseUrl: 'http://127.0.0.1:1',
            apiKey: null,
          })
        ).id,
        printerName: 'Socks',
        versionId: version.id,
        source: 'manager',
        startedBy: null,
        path: 'Feather clips.gcode',
        state: 'printing',
        yields: {},
        allocation: [],
        slots: [],
        overrides: { block: null, overBudget: false },
        at,
        ended: { outcome: 'complete', at, printedS },
      });
    }
    expect((await read()).historyS).toBe(3100);
    const listed = (await send('GET', '/api/plates', operator)).json();
    const clips = listed.find((plate: { id: string }) => plate.id === seeded.plates.clips);
    expect(clips.lastPrintedAt).toBe('2026-11-07T10:03:00.000Z');
    const handles = listed.find((plate: { id: string }) => plate.id === seeded.plates.handles);
    expect(handles.lastPrintedAt).toBeNull();
  });

  it('a version gives the address of its thumbnail, or null without one', async () => {
    const read = async () =>
      (await send('GET', `/api/plates/${seeded.plates.handles}`, operator)).json().versions[0];
    const version = await read();
    expect(version.thumbnailUrl).toBeNull();
    const picture = await t.files.put(
      Readable.from([Buffer.from('; a cat wand picture\nG28\n')]),
      GCODE_KIND,
    );
    await t.database.db.transaction().execute(async (trx) => {
      await new PlateFileRepository(t.database.db, t.files).attach(
        trx,
        version.id,
        'thumbnail',
        picture.sha256,
      );
    });
    expect((await read()).thumbnailUrl).toBe(`/api/plate-versions/${version.id}/files/thumbnail`);
  });

  it('the API has no route that creates a plate or a version', async () => {
    expect((await send('POST', '/api/plates', admin, { name: 'New' })).statusCode).toBe(404);
    expect(
      (await send('POST', `/api/plates/${seeded.plates.mice}/versions`, admin, {})).statusCode,
    ).toBe(404);
  });

  it('renames, tags and archives a plate with catalog.manage', async () => {
    const refused = await send('PATCH', `/api/plates/${seeded.plates.handles}`, operator, {
      archived: true,
    });
    expect(refused.statusCode).toBe(403);
    const changed = await send('PATCH', `/api/plates/${seeded.plates.handles}`, admin, {
      name: 'Wand handles x4 (fast)',
      requiredTags: ['small'],
      archived: true,
    });
    expect(changed.json()).toMatchObject({
      name: 'Wand handles x4 (fast)',
      requiredTags: ['small'],
      archived: true,
    });
    const deleted = await send('DELETE', `/api/plates/${seeded.plates.handles}`, admin);
    expect(deleted.statusCode).toBe(409);
    expect(deleted.json().code).toBe('plate_has_versions');
  });

  it('changing the printer profile answers 409 material_mismatch for a clash', async () => {
    const model = await t.models.createModel({
      vendor: 'Whisker Works',
      name: 'Cat 300',
      bed: { polygon: rectangleBed(300, 300), exclude: [], maxHeight: 300 },
    });
    const big = (await t.models.createProfile({ modelId: model.id, name: 'Cat 300 0.6' })).id;
    await t.colours.createProfile({
      name: 'Cat PLA Basic',
      printerProfileId: big,
      material: 'PETG',
    });
    const clash = await send('PUT', `/api/plates/${seeded.plates.clips}/printer-profile`, admin, {
      printerProfileId: big,
    });
    expect(clash.statusCode).toBe(409);
    expect(clash.json().code).toBe('material_mismatch');
    const other = (await t.models.createProfile({ modelId: model.id, name: 'Cat 300 0.4' })).id;
    const moved = await send('PUT', `/api/plates/${seeded.plates.clips}/printer-profile`, admin, {
      printerProfileId: other,
    });
    expect(moved.statusCode).toBe(200);
    expect(moved.json().printerProfileId).toBe(other);
  });

  it('a printer profile with plates cannot be deleted', async () => {
    const response = await send(
      'DELETE',
      `/api/printer-profiles/${seeded.printerProfileId}`,
      admin,
    );
    expect(response.statusCode).toBe(409);
    expect(response.json().code).toBe('profile_in_use');
  });
});

describe('archiving a plate that queue rows print', () => {
  let keeper: string;
  const heard: string[] = [];

  beforeAll(async () => {
    await t.accounts.createRole('catalog_keepers', {
      labels: { en: 'Catalog keepers' },
      permissions: ['catalog.manage', 'queues.view'],
    });
    await t.createUser('tabby', 'stripes-stripes', ['catalog_keepers']);
    keeper = await t.login('tabby', 'stripes-stripes');
    t.hooks.queueChanged.tapPromise('test', async ({ queueId }) => {
      heard.push(queueId);
    });
  });

  /** A new plate of wand handles, so each test archives its own. */
  async function handlePlate(name: string, perPlate: number): Promise<string> {
    const plate = await t.plates.create({
      name,
      printerProfileId: seeded.printerProfileId,
      requiredTags: [],
    });
    await t.plates.addVersion(plate.id, {
      yields: { [seeded.parts.handle]: perPlate },
      slots: [{ slot: 0, filamentProfileId: seeded.profiles.pla, grams: 40 }],
      durationS: 3600,
      bedTempC: 60,
    });
    return plate.id;
  }

  async function dayQueue(): Promise<string> {
    const list = await t.queues.list({ kind: 'location', id: (await t.locations.default()).id });
    const day = list.find((queue) => queue.preset === 'day');
    if (day === undefined) throw new Error('no Day');
    return day.id;
  }

  async function handlesRow(plateIds: string[]) {
    return t.queues.addRow(
      await dayQueue(),
      { plateIds, targets: { [seeded.parts.handle]: 20 }, rules: {} },
      { newAt: 1 },
    );
  }

  it('lists the rows that print a plate', async () => {
    const x8 = await handlePlate('Wand handles x8', 8);
    const x4 = await handlePlate('Wand handles x4 (slow)', 4);
    const row = await handlesRow([x8, x4]);
    const listed = await send('GET', `/api/plates/${x8}/rows`, keeper);
    expect(listed.statusCode).toBe(200);
    expect(listed.json()).toEqual([
      {
        row: expect.objectContaining({ id: row.id, plateIds: [x8, x4] }),
        queue: expect.objectContaining({ id: await dayQueue(), preset: 'day', name: null }),
        ownerName: (await t.locations.default()).name,
      },
    ]);
  });

  it('refuses to archive it until the request says what the rows do', async () => {
    const x8 = await handlePlate('Wand handles x6', 6);
    await handlesRow([x8]);
    const refused = await send('PATCH', `/api/plates/${x8}`, admin, { archived: true });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().code).toBe('plate_in_rows');
    expect((await t.plates.get(x8))?.archived).toBe(false);
  });

  it('removes it from its rows, or replaces it, with the permission to change rows', async () => {
    const x10 = await handlePlate('Wand handles x10', 10);
    const x12 = await handlePlate('Wand handles x12', 12);
    const x3 = await handlePlate('Wand handles x3', 3);
    const row = await handlesRow([x10, x3]);
    const noRows = await send('PATCH', `/api/plates/${x10}`, keeper, {
      archived: true,
      rows: { action: 'remove' },
    });
    expect(noRows.statusCode).toBe(403);
    const mixed = await send('PATCH', `/api/plates/${x10}`, admin, {
      archived: true,
      rows: { action: 'replace', plateId: seeded.plates.mice },
    });
    expect(mixed.statusCode).toBe(400);
    expect(mixed.json().code).toBe('mixed_parts');
    heard.length = 0;
    const replaced = await send('PATCH', `/api/plates/${x10}`, admin, {
      archived: true,
      rows: { action: 'replace', plateId: x12 },
    });
    expect(replaced.statusCode).toBe(200);
    expect(replaced.json().archived).toBe(true);
    expect((await t.queues.row(row.id)).plateIds).toEqual([x12, x3]);
    expect(heard).toEqual([await dayQueue()]);
  });

  it('a row refuses an archived plate', async () => {
    const x2 = await handlePlate('Wand handles x2', 2);
    await t.plates.update(x2, { archived: true });
    const added = await send('POST', `/api/queues/${await dayQueue()}/rows`, admin, {
      plateIds: [x2],
      targets: { [seeded.parts.handle]: 4 },
      rules: {},
      group: { newAt: 1 },
    });
    expect(added.statusCode).toBe(400);
    expect(added.json().code).toBe('plate_archived');
  });
});
