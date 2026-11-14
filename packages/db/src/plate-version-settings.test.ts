import { Readable } from 'node:stream';
import { rectangleBed, type SlicerSettings } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ColourRepository } from './colours.ts';
import { GCODE_KIND } from './files/gcode-kind.ts';
import { PartRepository } from './parts.ts';
import { PlateFileRepository } from './plate-files.ts';
import { PlateVersionSettingsRepository } from './plate-version-settings.ts';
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
let settings: PlateVersionSettingsRepository;
let catTower: string;
let pla: string;

const AT = new Date('2026-11-14T09:30:00Z');
const WAND: SlicerSettings = {
  slicer: { name: 'OrcaSlicer', version: '2.4.1' },
  values: { sparse_infill_density: '20%', brim_type: 'no_brim' },
  cut: [],
};

beforeAll(async () => {
  test = await createTestDatabase();
  storage = await createTestFiles(test.db);
  plates = new PlateRepository(test.db);
  files = new PlateFileRepository(test.db, storage.files);
  parts = new PartRepository(test.db, storage.files);
  settings = new PlateVersionSettingsRepository(test.db);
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

async function version(name: string, withFile = true) {
  const handle = await parts.create(`${name} handle`);
  const plate = await plates.create({ name, printerProfileId: catTower, requiredTags: [] });
  const stored = await plates.addVersion(plate.id, {
    yields: { [handle.id]: 4 },
    slots: [{ slot: 0, filamentProfileId: pla, grams: 41.3 }],
  });
  if (withFile) {
    const sha = (await storage.files.put(Readable.from([Buffer.from(`; ${name}\n`)]), GCODE_KIND))
      .sha256;
    await test.db.transaction().execute(async (trx) => {
      await files.attach(trx, stored.id, 'original', sha);
      await files.attach(trx, stored.id, 'marked', sha);
    });
  }
  return { plate, version: stored };
}

describe('PlateVersionSettingsRepository', () => {
  it('keeps the settings of a version, and null for a file without a block', async () => {
    const { version: wand } = await version('Wand handles x4');
    const { version: post } = await version('Post base');
    expect(await settings.get(wand.id)).toBeNull();

    await settings.put(wand.id, WAND, AT);
    await settings.put(post.id, null, AT);
    expect(await settings.get(wand.id)).toEqual({ settings: WAND, readAt: AT });
    expect(await settings.get(post.id)).toEqual({ settings: null, readAt: AT });
  });

  it('a second write of a version changes nothing', async () => {
    const { version: v } = await version('Feather clips');
    await settings.put(v.id, WAND, AT);
    await settings.put(v.id, null, new Date('2026-11-15T00:00:00Z'));
    expect(await settings.get(v.id)).toEqual({ settings: WAND, readAt: AT });
  });

  it('outlives the files of a version and goes with the version', async () => {
    const { version: v } = await version('Laser mouse');
    await settings.put(v.id, WAND, AT);
    await files.deleteFiles(v.id, AT);
    expect(await settings.get(v.id)).toEqual({ settings: WAND, readAt: AT });

    await test.db.deleteFrom('plate_versions').where('id', '=', v.id).execute();
    expect(
      await test.db
        .selectFrom('plate_version_settings')
        .selectAll()
        .where('version_id', '=', v.id)
        .execute(),
    ).toEqual([]);
  });

  it('lists versions with an original and no settings, oldest first', async () => {
    const before = new Set((await settings.missing()).map((entry) => entry.versionId));
    const { version: first } = await version('Scratching post');
    const { version: second } = await version('Cat wand');
    const { version: none } = await version('Ball track', false);
    const { version: done } = await version('Tunnel');
    await settings.put(done.id, WAND, AT);
    const missing = (await settings.missing()).filter((entry) => !before.has(entry.versionId));
    expect(missing.map((entry) => entry.versionId)).toEqual([first.id, second.id]);
    expect(missing[0]?.sha256).toBe((await files.files(first.id)).original);
    expect(missing.map((entry) => entry.versionId)).not.toContain(none.id);
  });
});
