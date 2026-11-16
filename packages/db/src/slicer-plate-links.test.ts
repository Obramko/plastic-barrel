import { randomBytes } from 'node:crypto';
import { rectangleBed } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AccountRepository } from './accounts.ts';
import { PlateRepository } from './plates.ts';
import { PrinterModelRepository } from './printer-models.ts';
import { PrinterRepository } from './printers.ts';
import { SlicerPlateLinkRepository } from './slicer-plate-links.ts';
import {
  createTestDatabase,
  createTestFiles,
  type TestDatabase,
  type TestFiles,
} from './test-db.ts';

let test: TestDatabase;
let storage: TestFiles;
let plates: PlateRepository;
let models: PrinterModelRepository;
let accounts: AccountRepository;
let links: SlicerPlateLinkRepository;
let printers: PrinterRepository;
let catTower: string;
let whiskers: string;

const AT = new Date('2026-11-15T09:30:00Z');
const LATER = new Date('2026-11-15T10:00:00Z');

beforeAll(async () => {
  test = await createTestDatabase();
  storage = await createTestFiles(test.db);
  plates = new PlateRepository(test.db);
  models = new PrinterModelRepository(test.db, storage.files);
  accounts = new AccountRepository(test.db, () => []);
  links = new SlicerPlateLinkRepository(test.db);
  printers = new PrinterRepository(test.db, randomBytes(32), storage.files);
  const bed = { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 };
  const model = await models.createModel({ vendor: 'Whisker Works', name: 'Cat Tower', bed });
  catTower = (await models.createProfile({ modelId: model.id, name: 'Cat Tower 0.4' })).id;
  whiskers = (await accounts.createUser('whiskers', 'hash', [])).id;
});

afterAll(async () => {
  await storage?.remove();
  await test?.drop();
});

const plate = (name: string, printerProfileId = catTower) =>
  plates.create({ name, printerProfileId, requiredTags: [] });

describe('SlicerPlateLinkRepository', () => {
  it('makes a link and finds it by its key', async () => {
    const handles = await plate('Wand handles x4');
    const key = { printerProfileId: catTower, projectName: 'Cat wand', plateKey: '#1' };
    const made = await links.put(key, handles.id, whiskers, AT);
    expect(made).toMatchObject({ ...key, plateId: handles.id, madeBy: whiskers, madeAt: AT });
    expect(await links.find(key)).toMatchObject({ id: made.id, plateId: handles.id });
    expect(await links.find({ ...key, plateKey: '#2' })).toBeNull();
    expect(await links.get(made.id)).toMatchObject({ id: made.id, plateName: 'Wand handles x4' });
  });

  it('moves a link instead of making a second one for the same key', async () => {
    const clips = await plate('Feather clips x8');
    const hollow = await plate('Feather clips x8 hollow');
    const key = { printerProfileId: catTower, projectName: 'Cat wand', plateKey: 'Clips' };
    const made = await links.put(key, clips.id, null, AT);
    const moved = await links.put(key, hollow.id, whiskers, LATER);
    expect(moved).toMatchObject({
      id: made.id,
      plateId: hollow.id,
      madeBy: whiskers,
      madeAt: AT,
      updatedAt: LATER,
    });
    expect(await links.listByPlate(clips.id)).toEqual([]);
    expect(await links.listByPlate(hollow.id)).toMatchObject([{ id: made.id, plateKey: 'Clips' }]);
  });

  it('removes a link', async () => {
    const mouse = await plate('Laser mouse');
    const key = { printerProfileId: catTower, projectName: 'Laser mouse', plateKey: '#1' };
    const made = await links.put(key, mouse.id, null, AT);
    expect(await links.remove(made.id)).toBe(true);
    expect(await links.remove(made.id)).toBe(false);
    expect(await links.find(key)).toBeNull();
  });

  it('goes with its plate', async () => {
    const post = await plate('Scratching post base');
    const key = { printerProfileId: catTower, projectName: 'Scratching post', plateKey: '#1' };
    await links.put(key, post.id, null, AT);
    await plates.delete(post.id);
    expect(await links.find(key)).toBeNull();
  });

  it('goes with its printer profile', async () => {
    const model = await models.createModel({
      vendor: 'Whisker Works',
      name: 'Kitten Tower',
      bed: { polygon: rectangleBed(180, 180), exclude: [], maxHeight: 180 },
    });
    const kitten = (await models.createProfile({ modelId: model.id, name: 'Kitten 0.4' })).id;
    // The profile has no plates of its own, so it can go; the link's key names it.
    const bell = await plate('Bell ball');
    const key = { printerProfileId: kitten, projectName: 'Bell ball', plateKey: '#1' };
    await links.put(key, bell.id, null, AT);
    expect(await models.deleteProfile(kitten)).toBe(true);
    expect(await links.find(key)).toBeNull();
  });

  it('keeps a link when the person who made it goes', async () => {
    const tabby = (await accounts.createUser('tabby', 'hash', [])).id;
    const ball = await plate('Rattle ball');
    const key = { printerProfileId: catTower, projectName: 'Rattle ball', plateKey: '#1' };
    await links.put(key, ball.id, tabby, AT);
    await accounts.deleteUser(tabby);
    expect(await links.find(key)).toMatchObject({ plateId: ball.id, madeBy: null });
  });

  describe('one-off links', () => {
    const printer = async (name: string) =>
      (
        await printers.create({
          name,
          adapter: 'moonraker',
          baseUrl: 'http://127.0.0.1:1',
          apiKey: null,
        })
      ).id;

    it('remembers printing a slicer plate once, on a printer or on the farm’s pick', async () => {
      const tiger = await printer('Tiger');
      const key = { printerProfileId: catTower, projectName: 'Keychain cat', plateKey: '#1' };
      const made = await links.putOneOff(key, tiger, whiskers, AT);
      expect(made).toMatchObject({ ...key, printerId: tiger, madeBy: whiskers, madeAt: AT });
      expect(await links.findOneOff(key)).toMatchObject({ id: made?.id, printerId: tiger });
      // A one-off link names no plate: the plate lookups do not see it.
      expect(await links.find(key)).toBeNull();
      const moved = await links.putOneOff(key, null, null, LATER);
      expect(moved).toMatchObject({ id: made?.id, printerId: null, madeAt: AT, updatedAt: LATER });
    });

    it('leaves a link to a plate as it is', async () => {
      const bell = await plate('Bell keychain');
      const key = { printerProfileId: catTower, projectName: 'Bell keychain', plateKey: '#1' };
      const linked = await links.put(key, bell.id, whiskers, AT);
      expect(await links.putOneOff(key, null, null, LATER)).toBeNull();
      expect(await links.find(key)).toMatchObject({
        id: linked.id,
        plateId: bell.id,
        updatedAt: AT,
      });
      expect(await links.findOneOff(key)).toBeNull();
    });

    it('becomes a link to a plate when the slicer plate is linked', async () => {
      const ears = await plate('Cat ears');
      const key = { printerProfileId: catTower, projectName: 'Cat ears', plateKey: '#1' };
      const made = await links.putOneOff(key, null, null, AT);
      const linked = await links.put(key, ears.id, whiskers, LATER);
      expect(linked).toMatchObject({ id: made?.id, plateId: ears.id });
      expect(await links.findOneOff(key)).toBeNull();
    });

    it('forgets the printer when the printer goes', async () => {
      const mittens = await printer('Mittens');
      const key = { printerProfileId: catTower, projectName: 'Cat bell', plateKey: '#1' };
      await links.putOneOff(key, mittens, null, AT);
      await printers.archive(mittens, { at: AT });
      expect(await printers.deleteArchived(mittens, AT)).toBe('deleted');
      expect(await links.findOneOff(key)).toMatchObject({ printerId: null });
    });
  });
});
