import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ColourRepository } from '../colours.ts';
import { migrateTo, migrateToLatest } from '../migrations.ts';
import { PartRepository } from '../parts.ts';
import { PlateRepository } from '../plates.ts';
import { PrinterModelRepository } from '../printer-models.ts';
import {
  createTestDatabase,
  createTestFiles,
  type TestDatabase,
  type TestFiles,
} from '../test-db.ts';

const BEFORE = '0173-restored-reason';

let test: TestDatabase;
let storage: TestFiles;

beforeEach(async () => {
  test = await createTestDatabase();
  storage = await createTestFiles(test.db);
});

afterEach(async () => {
  await storage.remove();
  await test.drop();
});

describe('the migration that adds spool weights', () => {
  it('takes the slicer’s density of each slot from the settings kept, and leaves out nonsense', async () => {
    const models = new PrinterModelRepository(test.db, storage.files);
    const bed = { polygon: [], exclude: [], maxHeight: 250 };
    const model = await models.createModel({ vendor: 'Whisker Works', name: 'Cat Tower', bed });
    const profile = await models.createProfile({ modelId: model.id, name: 'Cat Tower 0.4' });
    const pla = await new ColourRepository(test.db).createProfile({
      printerProfileId: profile.id,
      name: 'Cat PLA',
      material: 'PLA',
    });
    const mouse = await new PartRepository(test.db, storage.files).create('Laser mouse');
    const plates = new PlateRepository(test.db);
    const plate = await plates.create({
      name: 'Laser mouse',
      printerProfileId: profile.id,
      requiredTags: [],
    });
    const version = async (density: string | null) => {
      const made = await plates.addVersion(plate.id, {
        yields: { [mouse.id]: 1 },
        slots: [0, 1].map((slot) => ({ slot, filamentProfileId: pla.id, grams: 10 })),
        roles: [{ partId: mouse.id, roleId: mouse.roles[0]?.id ?? '', slot: 0 }],
      });
      const settings = { values: density === null ? {} : { filament_density: density } };
      await sql`insert into plate_version_settings (version_id, settings, read_at)
        values (${made.id}, ${JSON.stringify(settings)}, now())`.execute(test.db);
      return made.id;
    };
    const versions = [
      await version('1.27,1.24'),
      await version('1.27'),
      await version('0,purr'),
      await version(null),
    ];

    await migrateTo(test.db, BEFORE);
    await migrateToLatest(test.db);

    const read = await Promise.all(versions.map((id) => plates.version(id)));
    expect(read.map((one) => one?.slots.map((slot) => slot.slicerDensity))).toEqual([
      [1.27, 1.24],
      [1.27, undefined],
      [undefined, undefined],
      [undefined, undefined],
    ]);
  });
});
