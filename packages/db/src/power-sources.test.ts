import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LocationRepository } from './locations.ts';
import { PlaceRepository } from './places.ts';
import { PowerSourceRepository, PowerSourceRuleError } from './power-sources.ts';
import { PrinterRepository } from './printers.ts';
import {
  createTestDatabase,
  createTestFiles,
  type TestDatabase,
  type TestFiles,
} from './test-db.ts';

let test: TestDatabase;
let storage: TestFiles;
let sources: PowerSourceRepository;
let printers: PrinterRepository;
let locations: LocationRepository;
let farmId: string;

beforeAll(async () => {
  test = await createTestDatabase();
  sources = new PowerSourceRepository(test.db);
  storage = await createTestFiles(test.db);
  printers = new PrinterRepository(test.db, randomBytes(32), storage.files);
  locations = new LocationRepository(test.db);
  farmId = (await locations.default()).id;
});

afterAll(async () => {
  await storage?.remove();
  await test?.drop();
});

const newPrinter = (name: string, extra: Record<string, unknown> = {}) =>
  printers.create({
    name,
    adapter: 'moonraker',
    baseUrl: `http://${name.toLowerCase()}.local:7125`,
    apiKey: null,
    ...extra,
  });

describe('PowerSourceRepository', () => {
  it('creates, changes and lists sources', async () => {
    const shelf = await sources.create({ locationId: farmId, name: 'Shelf circuit', capacity: 3 });
    expect(shelf).toEqual({
      id: expect.any(String),
      locationId: farmId,
      name: 'Shelf circuit',
      capacity: 3,
    });
    expect(await sources.get(shelf.id)).toEqual(shelf);
    const changed = await sources.update(shelf.id, { name: 'Cat shelf', capacity: 4 });
    expect(changed).toEqual({ ...shelf, name: 'Cat shelf', capacity: 4 });
    expect((await sources.list()).map((source) => source.name)).toContain('Cat shelf');
    expect(
      await sources.update('00000000-0000-4000-8000-000000000000', { capacity: 2 }),
    ).toBeNull();
    await sources.remove(shelf.id);
    expect(await sources.get(shelf.id)).toBeNull();
  });

  it('refuses a location that does not exist', async () => {
    await expect(
      sources.create({
        locationId: '00000000-0000-4000-8000-000000000000',
        name: 'Ghost',
        capacity: 1,
      }),
    ).rejects.toThrow(expect.objectContaining({ code: 'unknown_location' }));
  });

  it('refuses a capacity under 1', async () => {
    await expect(
      sources.create({ locationId: farmId, name: 'Dead outlet', capacity: 0 }),
    ).rejects.toThrow();
  });

  it('refuses to delete a source while printers use it', async () => {
    const source = await sources.create({ locationId: farmId, name: 'Window outlet', capacity: 2 });
    const luna = await newPrinter('Luna', { powerSourceId: source.id });
    await expect(sources.remove(source.id)).rejects.toBeInstanceOf(PowerSourceRuleError);
    await expect(sources.remove(source.id)).rejects.toThrow(
      expect.objectContaining({ code: 'in_use' }),
    );
    await printers.update(luna.id, { powerSourceId: null });
    await sources.remove(source.id);
    expect(await sources.get(source.id)).toBeNull();
  });

  it('deletes the sources of a location with it', async () => {
    const annex = await locations.create({ name: 'Annex', timeZone: null });
    const source = await sources.create({ locationId: annex.id, name: 'Annex fuse', capacity: 1 });
    await locations.remove(annex.id, new Date('2026-10-31T05:00:00Z'));
    expect(await sources.get(source.id)).toBeNull();
  });
});

describe('a printer and its power source', () => {
  it('has no limit without a source', async () => {
    const mittens = await newPrinter('Mittens');
    expect(mittens.power).toBeNull();
  });

  it('reads the source name back', async () => {
    const source = await sources.create({ locationId: farmId, name: 'Hall fuse', capacity: 5 });
    const socks = await newPrinter('Socks', { powerSourceId: source.id });
    expect(socks.power).toEqual({
      sourceId: source.id,
      sourceName: 'Hall fuse',
      from: 'printer',
    });
    await sources.update(source.id, { name: 'Hall circuit' });
    expect((await printers.get(socks.id))?.power).toEqual({
      sourceId: source.id,
      sourceName: 'Hall circuit',
      from: 'printer',
    });
  });

  it('refuses a source in another location than the printer', async () => {
    const annex = await locations.create({ name: 'Garage', timeZone: null });
    const garageFuse = await sources.create({
      locationId: annex.id,
      name: 'Garage fuse',
      capacity: 2,
    });
    await expect(newPrinter('Tiger', { powerSourceId: garageFuse.id })).rejects.toThrow(
      expect.objectContaining({ code: 'other_location' }),
    );
    const tiger = await newPrinter('Tiger');
    await expect(printers.update(tiger.id, { powerSourceId: garageFuse.id })).rejects.toThrow(
      expect.objectContaining({ code: 'other_location' }),
    );
    const garage = await new PlaceRepository(test.db).create({
      name: 'Garage bench',
      kind: 'table',
      rows: 1,
      columns: 2,
      locationId: annex.id,
    });
    const ginger = await newPrinter('Ginger', {
      powerSourceId: garageFuse.id,
      placement: { placeId: garage.id, row: 0, column: 0 },
    });
    expect(ginger.power?.sourceName).toBe('Garage fuse');
    // Moving the printer out of the location its source is in is refused too.
    await expect(printers.update(ginger.id, { placement: null })).rejects.toThrow(
      expect.objectContaining({ code: 'other_location' }),
    );
    await printers.update(ginger.id, { placement: null, powerSourceId: null });
  });

  it('refuses a source that does not exist', async () => {
    await expect(
      newPrinter('Nala', { powerSourceId: '00000000-0000-4000-8000-000000000000' }),
    ).rejects.toThrow(expect.objectContaining({ code: 'unknown_power_source' }));
  });
});

describe('the power source chain', () => {
  it('a printer without its own source draws from its place, else from its location', async () => {
    const loft = await locations.create({ name: 'Loft', timeZone: null });
    const loftMain = await sources.create({ locationId: loft.id, name: 'Loft main', capacity: 4 });
    const inverter = await sources.create({ locationId: loft.id, name: 'Inverter', capacity: 2 });
    const places = new PlaceRepository(test.db);
    const shelf = await places.create({
      name: 'Loft shelf',
      kind: 'rack',
      rows: 1,
      columns: 2,
      locationId: loft.id,
    });
    const pumpkin = await newPrinter('Pumpkin', {
      placement: { placeId: shelf.id, row: 0, column: 0 },
    });
    expect(pumpkin.power).toBeNull();
    await locations.update(loft.id, { powerSourceId: loftMain.id });
    expect((await locations.get(loft.id))?.powerSourceId).toBe(loftMain.id);
    expect((await printers.get(pumpkin.id))?.power).toEqual({
      sourceId: loftMain.id,
      sourceName: 'Loft main',
      from: 'location',
    });
    await places.update(shelf.id, { powerSourceId: inverter.id });
    expect((await places.get(shelf.id))?.powerSourceId).toBe(inverter.id);
    expect((await printers.get(pumpkin.id))?.power).toMatchObject({
      sourceId: inverter.id,
      from: 'place',
    });
    await printers.update(pumpkin.id, { powerSourceId: loftMain.id });
    expect((await printers.get(pumpkin.id))?.power).toMatchObject({
      sourceId: loftMain.id,
      from: 'printer',
    });
  });

  it('a place or a location refuses a source of another location', async () => {
    const den = await locations.create({ name: 'Den', timeZone: null });
    const denFuse = await sources.create({ locationId: den.id, name: 'Den fuse', capacity: 1 });
    await expect(locations.update(farmId, { powerSourceId: denFuse.id })).rejects.toThrow(
      expect.objectContaining({ code: 'other_location' }),
    );
    const places = new PlaceRepository(test.db);
    await expect(
      places.create({
        name: 'Den desk',
        kind: 'table',
        rows: 1,
        columns: 1,
        powerSourceId: denFuse.id,
      }),
    ).rejects.toThrow(expect.objectContaining({ code: 'other_location' }));
    const desk = await places.create({
      name: 'Den desk',
      kind: 'table',
      rows: 1,
      columns: 1,
      locationId: den.id,
      powerSourceId: denFuse.id,
    });
    // Moving the place to another location would leave it on a source it cannot reach.
    await expect(places.update(desk.id, { locationId: farmId })).rejects.toThrow(
      expect.objectContaining({ code: 'other_location' }),
    );
  });

  it('a source a place or a location uses is not deleted, and the refusal counts the printers', async () => {
    const attic = await locations.create({ name: 'Attic', timeZone: null });
    const fuse = await sources.create({ locationId: attic.id, name: 'Attic fuse', capacity: 3 });
    const places = new PlaceRepository(test.db);
    const rack = await places.create({
      name: 'Attic rack',
      kind: 'rack',
      rows: 1,
      columns: 2,
      locationId: attic.id,
      powerSourceId: fuse.id,
    });
    await newPrinter('Smokey', { placement: { placeId: rack.id, row: 0, column: 0 } });
    await newPrinter('Nala', { placement: { placeId: rack.id, row: 0, column: 1 } });
    await expect(sources.remove(fuse.id)).rejects.toThrow(
      expect.objectContaining({ code: 'in_use', printers: 2 }),
    );
    await places.update(rack.id, { powerSourceId: null });
    await locations.update(attic.id, { powerSourceId: fuse.id });
    await expect(sources.remove(fuse.id)).rejects.toThrow(
      expect.objectContaining({ code: 'in_use', printers: 2 }),
    );
    await locations.update(attic.id, { powerSourceId: null });
    await sources.remove(fuse.id);
  });
});
