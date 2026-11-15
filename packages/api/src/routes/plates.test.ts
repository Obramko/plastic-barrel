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

  it('sets the hassle level with catalog.manage and refuses one it does not know', async () => {
    const url = `/api/plates/${seeded.plates.clips}`;
    expect((await send('GET', url, admin)).json().hassle).toBe('normal');
    expect((await send('PATCH', url, operator, { hassle: 'hassle' })).statusCode).toBe(403);
    expect((await send('PATCH', url, admin, { hassle: 'frantic' })).statusCode).toBe(400);
    const changed = await send('PATCH', url, admin, { hassle: 'hassle' });
    expect(changed.json()).toMatchObject({ hassle: 'hassle' });
    const catalog = await send('GET', '/api/scheduler/catalog', admin);
    expect(
      catalog.json().plates.find((plate: { id: string }) => plate.id === seeded.plates.clips),
    ).toMatchObject({ hassle: 'hassle' });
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
