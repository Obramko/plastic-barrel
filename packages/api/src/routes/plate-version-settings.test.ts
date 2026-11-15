import { randomUUID } from 'node:crypto';
import { rectangleBed } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let viewer: string;
let catTower: string;
let pla: string;

const AT = new Date('2026-11-14T09:30:00Z');

async function version(name: string) {
  const handle = await t.parts.create(`${name} handle`);
  const plate = await t.plates.create({ name, printerProfileId: catTower, requiredTags: [] });
  return t.plates.addVersion(plate.id, {
    yields: { [handle.id]: 4 },
    slots: [{ slot: 0, filamentProfileId: pla, grams: 41.3 }],
  });
}

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('socks', 'socks-socks', ['viewer']);
  viewer = await t.login('socks', 'socks-socks');
  const bed = { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 };
  const model = await t.models.createModel({ vendor: 'Whisker Works', name: 'Cat Tower', bed });
  catTower = (await t.models.createProfile({ modelId: model.id, name: 'Cat Tower 0.4' })).id;
  pla = (
    await t.colours.createProfile({
      name: 'Cat PLA Black',
      printerProfileId: catTower,
      material: 'PLA',
    })
  ).id;
});

afterAll(async () => {
  await t?.close();
});

const get = (url: string, session: string | null = viewer) =>
  t.app.inject({
    method: 'GET',
    url,
    ...(session === null ? {} : { cookies: { pb_session: session } }),
  });

describe('GET /api/plate-versions/{id}/settings', () => {
  it('answers the profiles, the keys changed from the base and every key, sorted', async () => {
    const v = await version('Wand handles x4');
    await t.versionSettings.put(
      v.id,
      {
        slicer: { name: 'OrcaSlicer', version: '2.4.1' },
        values: {
          sparse_infill_density: '20%',
          brim_type: 'no_brim',
          machine_start_gcode: 'START_PRINT',
          print_settings_id: '0.20mm Standard @Cat Tower - Whiskers',
          filament_settings_id: '"Cat PLA Black"',
          printer_settings_id: 'Cat Tower 0.4 nozzle',
          inherits_group: '"0.20mm Standard @Cat Tower";"Generic PLA @System";',
          different_settings_to_system: '"brim_type;sparse_infill_density";;',
        },
        cut: ['machine_start_gcode'],
      },
      AT,
    );
    const response = await get(`/api/plate-versions/${v.id}/settings`);
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body).toMatchObject({
      state: 'read',
      slicer: { name: 'OrcaSlicer', version: '2.4.1' },
      profiles: {
        print: {
          name: '0.20mm Standard @Cat Tower - Whiskers',
          base: '0.20mm Standard @Cat Tower',
        },
        filaments: [{ name: 'Cat PLA Black', base: 'Generic PLA @System' }],
        printer: { name: 'Cat Tower 0.4 nozzle', base: null },
      },
      changedFromBase: {
        print: ['brim_type', 'sparse_infill_density'],
        filaments: [[]],
        printer: [],
      },
    });
    expect(body.settings.map((entry: { key: string }) => entry.key)).toEqual([
      'brim_type',
      'different_settings_to_system',
      'filament_settings_id',
      'inherits_group',
      'machine_start_gcode',
      'print_settings_id',
      'printer_settings_id',
      'sparse_infill_density',
    ]);
    expect(body.settings[4]).toEqual({
      key: 'machine_start_gcode',
      value: 'START_PRINT',
      cut: true,
    });
    expect(body.settings[0]).toEqual({ key: 'brim_type', value: 'no_brim', cut: false });
  });

  it('answers one filament and the changed keys without groups when the slicer did not quote them', async () => {
    const v = await version('Laser mouse shells x2');
    await t.versionSettings.put(
      v.id,
      {
        slicer: { name: 'OrcaSlicer', version: '2.3.1' },
        values: {
          filament_settings_id: '"Cat PLA Black @Cat Tower"',
          inherits_group:
            '"0.20mm Standard @Cat Tower";"Generic PLA @System";"Cat Tower 0.4 nozzle"',
          different_settings_to_system: 'brim_type;sparse_infill_density;nozzle_temperature;z_hop',
        },
        cut: [],
      },
      AT,
    );
    const body = (await get(`/api/plate-versions/${v.id}/settings`)).json();
    expect(body.profiles.filaments).toEqual([
      { name: 'Cat PLA Black @Cat Tower', base: 'Generic PLA @System' },
    ]);
    expect(body.changedFromBase).toEqual({
      print: [],
      filaments: [[]],
      printer: [],
      ungrouped: ['brim_type', 'sparse_infill_density', 'nozzle_temperature', 'z_hop'],
    });
  });

  it('says when the file carried no settings and when they are not known', async () => {
    const bare = await version('Post base');
    await t.versionSettings.put(bare.id, null, AT);
    expect((await get(`/api/plate-versions/${bare.id}/settings`)).json()).toEqual({
      state: 'not_written',
      slicer: null,
      profiles: null,
      changedFromBase: null,
      settings: null,
      objectSettings: null,
    });

    const unknown = await version('Laser mouse');
    expect((await get(`/api/plate-versions/${unknown.id}/settings`)).json()).toEqual({
      state: 'unknown',
      slicer: null,
      profiles: null,
      changedFromBase: null,
      settings: null,
      objectSettings: null,
    });
  });

  it('answers 404 for a version that does not exist and 401 without a session', async () => {
    const missing = await get(`/api/plate-versions/${randomUUID()}/settings`);
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toMatchObject({ code: 'version_not_found' });
    const v = await version('Feather clips');
    expect((await get(`/api/plate-versions/${v.id}/settings`, null)).statusCode).toBe(401);
  });
});
