import { randomBytes } from 'node:crypto';
import { type LightDescriptor, rectangleBed } from '@plastic-barrel/core';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LightRepository, ownLightPrinter } from './lights.ts';
import { PrinterModelRepository } from './printer-models.ts';
import { PrinterRepository } from './printers.ts';
import {
  createTestDatabase,
  createTestFiles,
  type TestDatabase,
  type TestFiles,
} from './test-db.ts';

let test: TestDatabase;
let storage: TestFiles;
let lights: LightRepository;
let printers: PrinterRepository;
let models: PrinterModelRepository;

beforeAll(async () => {
  test = await createTestDatabase();
  storage = await createTestFiles(test.db);
  lights = new LightRepository(test.db);
  printers = new PrinterRepository(test.db, randomBytes(32), storage.files);
  models = new PrinterModelRepository(test.db, storage.files);
});

afterAll(async () => {
  await storage?.remove();
  await test?.drop();
});

const newPrinter = (name: string) =>
  printers.create({
    name,
    adapter: 'moonraker',
    baseUrl: `http://${name.toLowerCase()}.local:7125`,
    apiKey: null,
  });

const head: LightDescriptor = {
  name: 'Head',
  kind: 'klipper_pin',
  params: { pin: 'case_light' },
  cameras: [],
  disabled: false,
  tuning: {},
};
const frame: LightDescriptor = {
  name: 'Frame',
  kind: 'klipper_led',
  params: { led: 'frame' },
  cameras: ['Whisker cam'],
  disabled: false,
  tuning: { onDelayS: 4, level: { brightnessPct: 60, colour: '#ffcc00' } },
};

const bed = { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 };

describe('LightRepository', () => {
  it('descriptors round-trip per owner, in order', async () => {
    const model = await models.createModel({ vendor: 'Whiskers Works', name: 'Tabby', bed });
    const profile = await models.createProfile({ modelId: model.id, name: 'Tabby 0.4' });
    const mittens = await newPrinter('Mittens');
    await lights.setDescriptors('model', model.id, [head, frame]);
    await lights.setDescriptors('profile', profile.id, [{ ...head, disabled: true }]);
    await lights.setDescriptors('printer', mittens.id, [frame]);
    expect(await lights.descriptorsOf('model', model.id)).toEqual([head, frame]);
    expect(await lights.descriptorsOf('profile', profile.id)).toEqual([
      { ...head, disabled: true },
    ]);
    expect(await lights.descriptorsOf('printer', mittens.id)).toEqual([frame]);
    await lights.setDescriptors('model', model.id, [frame]);
    expect(await lights.descriptorsOf('model', model.id)).toEqual([frame]);
    const all = await lights.descriptors();
    expect(all.map((stored) => [stored.ownerKind, stored.descriptor.name])).toEqual(
      expect.arrayContaining([
        ['model', 'Frame'],
        ['profile', 'Head'],
        ['printer', 'Frame'],
      ]),
    );
  });

  it('two lights of one owner may not share a name', async () => {
    const whiskers = await newPrinter('Whiskers');
    await expect(lights.setDescriptors('printer', whiskers.id, [head, head])).rejects.toThrow();
    expect(await lights.descriptorsOf('printer', whiskers.id)).toEqual([]);
  });

  it('deleting a printer deletes its descriptors and its modes', async () => {
    const socks = await newPrinter('Socks');
    await lights.setDescriptors('printer', socks.id, [head]);
    await lights.setMode(`${socks.id}:Head`, 'on', null, null, new Date('2026-11-06T21:00:00Z'));
    await printers.archive(socks.id, { at: new Date('2026-11-06T21:00:00Z') });
    await printers.deleteArchived(socks.id, new Date('2026-11-06T21:00:00Z'));
    expect(await lights.descriptorsOf('printer', socks.id)).toEqual([]);
    expect((await lights.modes()).map((mode) => mode.lightId)).not.toContain(`${socks.id}:Head`);
  });

  it('a shared light keeps its printers', async () => {
    const tiger = await newPrinter('Tiger');
    const luna = await newPrinter('Luna');
    const rack = await lights.createShared({
      name: 'Rack strip',
      kind: 'wled_http',
      params: { address: '192.168.1.20' },
      cameras: [],
      tuning: { control: 'enforced' },
      printerIds: [tiger.id, luna.id, tiger.id],
      drivingPrinterId: null,
    });
    expect(rack).toEqual({
      id: expect.any(String),
      name: 'Rack strip',
      kind: 'wled_http',
      params: { address: '192.168.1.20' },
      cameras: [],
      tuning: { control: 'enforced' },
      printerIds: [tiger.id, luna.id].sort(),
      drivingPrinterId: null,
    });
    const changed = await lights.updateShared(rack.id, {
      ...rack,
      printerIds: [luna.id],
      drivingPrinterId: luna.id,
      kind: 'moonraker_wled',
      params: { strip: 'rack' },
    });
    expect(changed).toMatchObject({ printerIds: [luna.id], drivingPrinterId: luna.id });
    await printers.archive(luna.id, { at: new Date('2026-11-06T21:00:00Z') });
    await printers.deleteArchived(luna.id, new Date('2026-11-06T21:00:00Z'));
    expect(await lights.sharedLight(rack.id)).toMatchObject({
      printerIds: [],
      drivingPrinterId: null,
    });
    expect(await lights.updateShared(randomUUIDLike(), { ...rack })).toBeNull();
  });

  it('the mode survives a restart: it is stored, and auto removes it', async () => {
    const ginger = await newPrinter('Ginger');
    const lamp = await lights.createShared({
      name: 'Table lamp',
      kind: 'moonraker_power',
      params: { device: 'table_lamp' },
      cameras: [],
      tuning: {},
      printerIds: [ginger.id],
      drivingPrinterId: ginger.id,
    });
    const at = new Date('2026-11-06T21:00:00Z');
    const level = { brightnessPct: 40, colour: null };
    await lights.setMode(`${ginger.id}:Head`, 'on', level, null, at);
    await lights.setMode(lamp.id, 'off', null, null, at);
    await lights.setMode(lamp.id, 'on', null, null, at);
    const again = new LightRepository(test.db);
    expect(await again.modes()).toEqual(
      expect.arrayContaining([
        { lightId: `${ginger.id}:Head`, mode: 'on', level },
        { lightId: lamp.id, mode: 'on', level: null },
      ]),
    );
    await lights.setMode(lamp.id, 'auto', null, null, at);
    expect((await lights.modes()).map((mode) => mode.lightId)).not.toContain(lamp.id);
    expect(await lights.removeShared(lamp.id)).toBe(true);
    expect(await lights.removeShared(lamp.id)).toBe(false);
  });

  it('an own light id names its printer', () => {
    expect(ownLightPrinter('mittens-id:Head')).toBe('mittens-id');
    expect(ownLightPrinter('2d4f6a1e-0000-4000-8000-000000000000')).toBeNull();
  });

  it('every new table and column has a description', async () => {
    const rows = await sql<{ table_name: string; column_name: string; description: string | null }>`
      select c.table_name, c.column_name, col_description(
        (quote_ident(c.table_schema) || '.' || quote_ident(c.table_name))::regclass, c.ordinal_position
      ) as description
      from information_schema.columns c
      where c.table_name in ('light_descriptors', 'shared_lights', 'shared_light_printers', 'light_modes')
    `.execute(test.db);
    expect(rows.rows.length).toBeGreaterThan(20);
    expect(rows.rows.filter((row) => !row.description)).toEqual([]);
    const tables = await sql<{ description: string | null }>`
      select obj_description(t::regclass) as description
      from unnest(array['light_descriptors', 'shared_lights', 'shared_light_printers', 'light_modes']) t
    `.execute(test.db);
    expect(tables.rows.every((row) => row.description)).toBe(true);
  });
});

function randomUUIDLike(): string {
  return '00000000-0000-4000-8000-000000000000';
}
