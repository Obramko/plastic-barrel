import { Readable } from 'node:stream';
import { rectangleBed } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CatalogRuleError } from './catalog-errors.ts';
import { ColourRepository } from './colours.ts';
import { GCODE_KIND } from './files/gcode-kind.ts';
import { IMAGE_KIND } from './images.ts';
import { PartRepository } from './parts.ts';
import { PlateFileRepository } from './plate-files.ts';
import { PlateRepository } from './plates.ts';
import { PrinterModelRepository } from './printer-models.ts';
import {
  createTestDatabase,
  createTestFiles,
  type TestDatabase,
  type TestFiles,
} from './test-db.ts';

let test: TestDatabase;
let storage: TestFiles;
let plates: PlateRepository;
let files: PlateFileRepository;
let parts: PartRepository;
let catTower: string;
let pla: string;

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

beforeAll(async () => {
  test = await createTestDatabase();
  storage = await createTestFiles(test.db);
  plates = new PlateRepository(test.db);
  files = new PlateFileRepository(test.db, storage.files);
  parts = new PartRepository(test.db, storage.files);
  const models = new PrinterModelRepository(test.db, storage.files);
  const bed = { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 };
  const model = await models.createModel({ vendor: 'Whisker Works', name: 'Cat Tower', bed });
  catTower = (await models.createProfile({ modelId: model.id, name: 'Cat Tower 0.4' })).id;
  pla = (
    await new ColourRepository(test.db).createProfile({
      name: 'Cat PLA Black',
      printerProfileId: catTower,
      material: 'PLA',
    })
  ).id;
});

afterAll(async () => {
  await storage?.remove();
  await test?.drop();
});

async function put(text: string): Promise<string> {
  return (await storage.files.put(Readable.from([Buffer.from(text)]), GCODE_KIND)).sha256;
}

async function version(name: string) {
  const handle = await parts.create(`${name} handle`);
  const plate = await plates.create({ name, printerProfileId: catTower, requiredTags: [] });
  const stored = await plates.addVersion(plate.id, {
    yields: { [handle.id]: 4 },
    slots: [{ slot: 0, filamentProfileId: pla, grams: 41.3 }],
  });
  return { plate, version: stored, handle };
}

async function uses(versionId: string) {
  return test.db
    .selectFrom('file_usage')
    .select(['role', 'sha256'])
    .where('consumer', '=', 'plate_version')
    .where('ref_id', '=', versionId)
    .orderBy('role')
    .execute();
}

describe('PlateFileRepository', () => {
  it("a version's three files are attached and released with the version", async () => {
    const { version: v } = await version('Wand handles x4');
    const original = await put('; wand handles\nG28\n');
    const marked = await put('; wand handles\nRESPOND\nG28\n');
    const thumbnail = (await storage.files.put(Readable.from([PNG]), IMAGE_KIND)).sha256;
    await test.db.transaction().execute(async (trx) => {
      await files.attach(trx, v.id, 'original', original);
      await files.attach(trx, v.id, 'marked', marked);
      await files.attach(trx, v.id, 'thumbnail', thumbnail);
    });
    expect(await files.files(v.id)).toEqual({ original, marked, thumbnail, project: null });
    expect((await uses(v.id)).map((use) => use.role)).toEqual(['marked', 'original', 'thumbnail']);

    const released = await test.db.transaction().execute(async (trx) => files.release(trx, v.id));
    expect(released.sort()).toEqual([original, marked, thumbnail].sort());
    expect(await files.files(v.id)).toEqual({
      original: null,
      marked: null,
      thumbnail: null,
      project: null,
    });
    expect(await uses(v.id)).toEqual([]);
  });

  it('a version has a file only when it has a marked file', async () => {
    const { plate, version: v } = await version('Feather clips');
    await test.db.transaction().execute(async (trx) => {
      await files.attach(trx, v.id, 'original', await put('; clips\n'));
    });
    expect((await plates.get(plate.id))?.versions[0]?.hasFile).toBe(false);
    await test.db.transaction().execute(async (trx) => {
      await files.attach(trx, v.id, 'marked', await put('; clips\nRESPOND\n'));
    });
    expect((await plates.get(plate.id))?.versions[0]?.hasFile).toBe(true);
  });

  it('objects keep their order and their part', async () => {
    const { version: v, handle } = await version('Wand handles x5');
    const objects = [
      { name: 'handle_2', outline: [[1, 1] as [number, number]], partId: handle.id },
      { name: 'handle_1', outline: null, partId: handle.id },
      { name: 'purge_tower', outline: null, partId: null },
    ];
    await test.db.transaction().execute(async (trx) => files.setObjects(trx, v.id, objects));
    expect(await files.objects(v.id)).toEqual(objects);
  });

  it('the objects of several versions are read together, without those that have none', async () => {
    const { version: v, handle } = await version('Wand handles x7');
    const { version: empty } = await version('Wand handles x8');
    const objects = [
      { name: 'handle_2', outline: null, partId: handle.id },
      { name: 'purge_tower', outline: null, partId: null },
    ];
    await test.db.transaction().execute(async (trx) => files.setObjects(trx, v.id, objects));
    expect(await files.objectsOf([v.id, empty.id])).toEqual(
      new Map([[v.id, objects.map(({ name, partId }) => ({ name, partId }))]]),
    );
    expect(await files.objectsOf([])).toEqual(new Map());
  });

  it('a part used by an object cannot be deleted', async () => {
    const { version: v, handle } = await version('Wand handles x6');
    await test.db
      .transaction()
      .execute(async (trx) =>
        files.setObjects(trx, v.id, [{ name: 'handle_1', outline: null, partId: handle.id }]),
      );
    const refused = await parts.delete(handle.id).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(CatalogRuleError);
    expect((refused as CatalogRuleError).code).toBe('in_use');
  });

  it('the newest original of a plate is that of its highest version with one', async () => {
    const { plate, version: first, handle } = await version('Laser mouse shells x8');
    expect(await files.newestOriginal(plate.id)).toBeNull();
    const one = await put('; shells v1\n');
    await test.db
      .transaction()
      .execute(async (trx) => files.attach(trx, first.id, 'original', one));
    const second = await plates.addVersion(plate.id, {
      yields: { [handle.id]: 8 },
      slots: [{ slot: 0, filamentProfileId: pla, grams: 20 }],
    });
    expect(await files.newestOriginal(plate.id)).toEqual({ versionNumber: 1, sha256: one });
    const two = await put('; shells v2\n');
    await test.db
      .transaction()
      .execute(async (trx) => files.attach(trx, second.id, 'original', two));
    expect(await files.newestOriginal(plate.id)).toEqual({ versionNumber: 2, sha256: two });
  });
});
