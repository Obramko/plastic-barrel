import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { FakeClock, rectangleBed } from '@plastic-barrel/core';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FILE_GRACE_MS } from './files/index.ts';
import { IMAGE_KIND } from './images.ts';
import { ModelRuleError, PrinterModelRepository } from './printer-models.ts';
import { PrinterRepository } from './printers.ts';
import { SettingsRepository } from './settings.ts';
import {
  createTestDatabase,
  createTestFiles,
  type TestDatabase,
  type TestFiles,
} from './test-db.ts';

let test: TestDatabase;

let storage: TestFiles;
let models: PrinterModelRepository;
let printers: PrinterRepository;

const NOW = new Date('2026-10-27T10:00:00Z');
const clock = new FakeClock(new Date('2026-10-27T09:00:00Z'));
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
const JPEG = Buffer.from('ffd8ffe000104a464946', 'hex');

/** Stores a picture and returns its hash. */
async function picture(bytes: Buffer): Promise<string> {
  return (await storage.files.put(Readable.from([bytes]), IMAGE_KIND)).sha256;
}

beforeAll(async () => {
  test = await createTestDatabase();
  storage = await createTestFiles(test.db, { clock });
  models = new PrinterModelRepository(test.db, storage.files);
  printers = new PrinterRepository(test.db, randomBytes(32), storage.files);
});

afterAll(async () => {
  await test?.drop();
  await storage?.remove();
});

const bed = { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 };

async function newModel(name: string) {
  return models.createModel({ vendor: 'Whiskers Works', name, bed, variants: ['0.4', '0.6'] });
}

describe('PrinterModelRepository', () => {
  it('stores a model entered by hand with its bed', async () => {
    const model = await newModel('Mittens 220');
    expect(model).toMatchObject({
      vendor: 'Whiskers Works',
      name: 'Mittens 220',
      technology: 'fff',
      variants: ['0.4', '0.6'],
      bed,
      imageId: null,
      source: null,
      printerCount: 0,
    });
    expect((await models.listModels()).map((m) => m.name)).toContain('Mittens 220');
  });

  it('changes a model and refuses an unknown one', async () => {
    const model = await newModel('Socks 180');
    const tall = { ...bed, maxHeight: 300 };
    expect(await models.updateModel(model.id, { name: 'Socks 181', bed: tall }, NOW)).toBe(true);
    expect(await models.getModel(model.id)).toMatchObject({
      name: 'Socks 181',
      bed: tall,
      updatedAt: NOW,
    });
    expect(
      await models.updateModel('00000000-0000-4000-8000-000000000000', { name: 'x' }, NOW),
    ).toBe(false);
  });

  it('keeps a profile on its model’s bed unless it has its own', async () => {
    const model = await newModel('Tabby 250');
    const plain = await models.createProfile({
      modelId: model.id,
      name: 'Tabby 250 0.4 nozzle',
      variant: '0.4',
      nozzleDiameters: [0.4],
      gcodeFlavor: 'klipper',
    });
    expect(plain).toMatchObject({ variant: '0.4', nozzleDiameters: [0.4], bed: null });
    const own = { polygon: rectangleBed(200, 200), exclude: [], maxHeight: 240 };
    const big = await models.createProfile({
      modelId: model.id,
      name: 'Tabby 250 0.8 nozzle',
      variant: '0.8',
      nozzleDiameters: [0.8, 0.8],
      bed: own,
    });
    expect(big.bed).toEqual(own);
    expect(await models.updateProfile(big.id, { bed: null, nozzleType: 'hardened_steel' })).toBe(
      true,
    );
    expect(await models.getProfile(big.id)).toMatchObject({
      bed: null,
      nozzleType: 'hardened_steel',
    });
  });

  it('stores a profile’s mode, single unless it says otherwise', async () => {
    const model = await newModel('Cat Tower 500');
    const single = await models.createProfile({
      modelId: model.id,
      name: 'Cat Tower 500 0.4 nozzle',
      variant: '0.4',
      nozzleDiameters: [0.4, 0.4],
    });
    expect(single.mode).toBe('single');
    const strip = {
      polygon: [
        [125, 0],
        [375, 0],
        [375, 500],
        [125, 500],
      ] as Array<[number, number]>,
      exclude: [],
      maxHeight: 500,
    };
    const copy = await models.createProfile({
      modelId: model.id,
      name: 'Cat Tower 500 COPY MODE 0.4 nozzle',
      variant: '0.4',
      nozzleDiameters: [0.4, 0.4],
      mode: 'copy',
      bed: strip,
    });
    expect(copy).toMatchObject({ mode: 'copy', bed: strip });
    const mirror = await models.createProfile({
      modelId: model.id,
      name: 'Cat Tower 500 MIRROR MODE 0.4 nozzle',
      mode: 'mirror',
    });
    expect(mirror).toMatchObject({ mode: 'mirror', bed: null });
    expect(await models.updateProfile(mirror.id, { mode: 'copy' })).toBe(true);
    expect((await models.getProfile(mirror.id))?.mode).toBe('copy');
  });

  it('refuses to change the mode of a profile that has plates', async () => {
    const model = await newModel('Cat Tower 400');
    const profile = await models.createProfile({ modelId: model.id, name: 'Cat Tower 400 0.4' });
    await test.db
      .insertInto('plates')
      .values({ name: 'Laser mice', printer_profile_id: profile.id } as never)
      .execute();
    await expect(models.updateProfile(profile.id, { mode: 'copy' })).rejects.toMatchObject({
      code: 'profile_has_plates',
    });
    expect(
      await models.updateProfile(profile.id, { mode: 'single', name: 'Cat Tower 400 0.4 nozzle' }),
    ).toBe(true);
  });

  it('refuses a copy or mirror profile as a printer’s profile', async () => {
    const model = await newModel('Cat Tower 300');
    const single = await models.createProfile({ modelId: model.id, name: 'Tower 0.4' });
    const copy = await models.createProfile({
      modelId: model.id,
      name: 'Tower copy 0.4',
      mode: 'copy',
    });
    const input = { adapter: 'moonraker', baseUrl: 'http://tiger.local', apiKey: null } as const;
    await expect(
      printers.create({ ...input, name: 'Tiger', profileId: copy.id }),
    ).rejects.toMatchObject({ code: 'mode_profile' });
    const tiger = await printers.create({ ...input, name: 'Tiger', profileId: single.id });
    await expect(printers.update(tiger.id, { profileId: copy.id })).rejects.toMatchObject({
      code: 'mode_profile',
    });
    await expect(models.deleteProfile(single.id, { replacementId: copy.id })).rejects.toMatchObject(
      { code: 'mode_profile' },
    );
  });

  it('refuses a profile for a model that does not exist', async () => {
    await expect(
      models.createProfile({ modelId: '00000000-0000-4000-8000-000000000000', name: 'Ghost' }),
    ).rejects.toMatchObject({ code: 'unknown_model' });
  });

  it('refuses to delete a profile or its model while a printer uses it', async () => {
    const model = await newModel('Ginger 300');
    const profile = await models.createProfile({ modelId: model.id, name: 'Ginger 0.4' });
    const printer = await printers.create({
      name: 'Ginger',
      adapter: 'moonraker',
      baseUrl: 'http://ginger.local',
      apiKey: null,
      profileId: profile.id,
    });
    expect((await models.getModel(model.id))?.printerCount).toBe(1);
    expect((await models.getProfile(profile.id))?.printerCount).toBe(1);
    const refused = await models.deleteProfile(profile.id).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(ModelRuleError);
    expect(refused).toMatchObject({ code: 'profile_in_use', printers: ['Ginger'] });
    await expect(models.deleteModel(model.id)).rejects.toMatchObject({ code: 'model_in_use' });

    await printers.update(printer.id, { profileId: null });
    expect(await models.deleteModel(model.id)).toBe(true);
    expect(await models.getProfile(profile.id)).toBeNull();
    expect(await models.deleteModel(model.id)).toBe(false);
  });

  it('moves the printers of a deleted profile to a replacement of the same model', async () => {
    const model = await newModel('Tabby 250');
    const old = await models.createProfile({ modelId: model.id, name: 'Tabby 0.4' });
    const replacement = await models.createProfile({ modelId: model.id, name: 'Tabby 0.6' });
    const other = await models.createProfile({
      modelId: (await newModel('Calico 180')).id,
      name: 'Calico 0.4',
    });
    const created = await Promise.all(
      ['Tabby', 'Tom'].map((name) =>
        printers.create({
          name,
          adapter: 'moonraker',
          baseUrl: `http://${name.toLowerCase()}.local`,
          apiKey: null,
          profileId: old.id,
        }),
      ),
    );

    for (const [replacementId, code] of [
      [other.id, 'invalid_replacement'],
      [old.id, 'invalid_replacement'],
      ['00000000-0000-4000-8000-000000000000', 'unknown_profile'],
    ] as const) {
      await expect(models.deleteProfile(old.id, { replacementId })).rejects.toMatchObject({
        code,
      });
    }
    expect((await models.getProfile(old.id))?.printerCount).toBe(2);

    expect(await models.deleteProfile(old.id, { replacementId: replacement.id })).toBe(true);
    expect(await models.getProfile(old.id)).toBeNull();
    for (const printer of created) {
      expect((await printers.get(printer.id))?.profileId).toBe(replacement.id);
    }
    expect((await models.getProfile(replacement.id))?.printerCount).toBe(2);
  });

  it('holds its picture as a use and releases the old one when it changes', async () => {
    const model = await newModel('Pickles 200');
    const first = await picture(Buffer.concat([PNG, Buffer.from('one')]));
    const second = await picture(Buffer.concat([JPEG, Buffer.from('two')]));
    expect(await models.setModelImage(model.id, first, NOW)).toBe(true);
    expect(await storage.files.isUsed(first, { consumers: ['printer_model'], role: 'photo' })).toBe(
      true,
    );

    clock.advance(FILE_GRACE_MS + 1000);
    await models.setModelImage(model.id, second, NOW);
    expect((await models.getModel(model.id))?.imageId).toBe(second);
    expect(await storage.files.stat(first)).toBeNull();

    clock.advance(FILE_GRACE_MS + 1000);
    await models.setModelImage(model.id, null, NOW);
    expect((await models.getModel(model.id))?.imageId).toBeNull();
    expect(await storage.files.stat(second)).toBeNull();
    expect(await models.setModelImage('00000000-0000-4000-8000-000000000000', first, NOW)).toBe(
      false,
    );
  });

  it('keeps a picture another model shows, and releases it with the last one', async () => {
    const shared = await picture(Buffer.concat([PNG, Buffer.from('shared')]));
    const one = await newModel('Pickles 300');
    const two = await newModel('Pickles 400');
    await models.setModelImage(one.id, shared, NOW);
    await models.setModelImage(two.id, shared, NOW);
    clock.advance(FILE_GRACE_MS + 1000);

    expect(await models.deleteModel(one.id)).toBe(true);
    expect(await storage.files.stat(shared)).not.toBeNull();
    expect(await models.deleteModel(two.id)).toBe(true);
    expect(await storage.files.stat(shared)).toBeNull();
  });

  it('imports a model twice into one row and never deletes a profile', async () => {
    const imageId = await picture(PNG);
    const source = (key: string) => ({
      id: 'orca',
      key,
      ref: { commit: 'abc123', path: `machine/${key}.json` },
    });
    const first = await models.importModel(
      {
        model: { vendor: 'Whiskers Works', name: 'Pounce 220', bed, source: source('Pounce') },
        profiles: [
          { name: 'Pounce 0.4', variant: '0.4', nozzleDiameters: [0.4], source: source('P4') },
          { name: 'Pounce 0.6', variant: '0.6', nozzleDiameters: [0.6], source: source('P6') },
        ],
        imageId,
      },
      NOW,
    );
    expect(first.created).toBe(true);
    expect(first.profiles.every((profile) => profile.created)).toBe(true);

    const taller = { ...bed, maxHeight: 260 };
    const second = await models.importModel(
      {
        model: {
          vendor: 'Whiskers Works',
          name: 'Pounce 220',
          bed: taller,
          source: source('Pounce'),
        },
        profiles: [
          { name: 'Pounce 0.4', variant: '0.4', nozzleDiameters: [0.4], source: source('P4') },
        ],
      },
      NOW,
    );
    expect(second).toMatchObject({ modelId: first.modelId, created: false });
    const model = await models.getModel(first.modelId);
    expect(model).toMatchObject({
      bed: taller,
      imageId,
      source: { id: 'orca', key: 'Pounce', ref: { commit: 'abc123' } },
    });
    const newer = await picture(Buffer.concat([JPEG, Buffer.from('newer')]));
    clock.advance(FILE_GRACE_MS + 1000);
    await models.importModel(
      {
        model: {
          vendor: 'Whiskers Works',
          name: 'Pounce 220',
          bed: taller,
          source: source('Pounce'),
        },
        profiles: [],
        imageId: newer,
      },
      NOW,
    );
    expect((await models.getModel(first.modelId))?.imageId).toBe(newer);
    expect(await storage.files.isUsed(newer, { consumers: ['printer_model'], role: 'photo' })).toBe(
      true,
    );
    expect(await storage.files.stat(imageId)).toBeNull();
    // Importing without a picture keeps the one it has.
    await models.importModel(
      {
        model: {
          vendor: 'Whiskers Works',
          name: 'Pounce 220',
          bed: taller,
          source: source('Pounce'),
        },
        profiles: [],
      },
      NOW,
    );
    expect((await models.getModel(first.modelId))?.imageId).toBe(newer);
    const imported = await models.imported('orca');
    expect(imported.models).toHaveLength(1);
    expect(imported.profiles.map((profile) => profile.source?.key).sort()).toEqual(['P4', 'P6']);
  });

  it('folds a stored copy-mode model into its model when that is imported', async () => {
    const source = (key: string, extra: Record<string, string> = {}) => ({
      id: 'orca',
      key,
      ref: { commit: 'abc123', ...extra },
    });
    const strip = {
      polygon: [
        [125, 0],
        [375, 0],
        [375, 500],
        [125, 500],
      ] as Array<[number, number]>,
      exclude: [],
      maxHeight: 500,
    };
    const whole = { polygon: rectangleBed(500, 500), exclude: [], maxHeight: 500 };
    const imageId = await picture(Buffer.concat([PNG, Buffer.from('copy tower')]));
    const old = await models.importModel(
      {
        model: {
          vendor: 'Cat Tower Co',
          name: 'Cat Tower 500 COPY MODE',
          bed: strip,
          source: source('Cat Tower Co/Cat Tower 500 COPY MODE', {
            model: 'Cat Tower 500 COPY MODE',
          }),
        },
        profiles: [
          {
            name: 'Cat Tower 500 COPY MODE 0.6 nozzle',
            variant: '0.6',
            nozzleDiameters: [0.6, 0.6],
            source: source('Cat Tower Co/Cat Tower 500 COPY MODE 0.6 nozzle'),
          },
        ],
        imageId,
      },
      NOW,
    );
    const single = await models.importModel(
      {
        model: {
          vendor: 'Cat Tower Co',
          name: 'Cat Tower 500',
          bed: whole,
          source: source('Cat Tower Co/Cat Tower 500'),
        },
        profiles: [
          {
            name: 'Cat Tower 500 0.6 nozzle',
            variant: '0.6',
            nozzleDiameters: [0.6, 0.6],
            source: source('Cat Tower Co/Cat Tower 500 0.6 nozzle'),
          },
        ],
      },
      NOW,
    );
    expect(await models.getModel(old.modelId)).toBeNull();
    const moved = await models.getProfile(old.profiles[0]?.id ?? '');
    expect(moved).toMatchObject({
      modelId: single.modelId,
      mode: 'copy',
      bed: strip,
      source: { ref: { model: 'Cat Tower 500 COPY MODE' } },
    });
    expect(
      await storage.files.isUsed(imageId, { consumers: ['printer_model'], role: 'photo' }),
    ).toBe(false);
  });

  it('writes a preset’s thumbnails to the profile and keeps a value a person set', async () => {
    const settings = new SettingsRepository(test.db);
    const source = (key: string) => ({ id: 'orca', key, ref: { commit: 'abc123' } });
    const input = (thumbnails: Array<string | null>) => ({
      model: { vendor: 'Whiskers Works', name: 'Biscuit 220', bed, source: source('Biscuit') },
      profiles: ['A', 'B', 'C'].map((letter, i) => ({
        name: `Biscuit ${letter}`,
        variant: String(i + 4),
        nozzleDiameters: [0.4],
        ...(thumbnails[i] === null ? {} : { serviceThumbnails: thumbnails[i] }),
        source: source(`B${letter}`),
      })),
    });
    const first = await models.importModel(
      input(['380x380/COLPIC,210x210/COLPIC', '32x32/PNG', null]),
      NOW,
    );
    const [a, b, c] = first.profiles.map((profile) => profile.id);
    expect(await settings.overrides('profile', a ?? '')).toEqual({
      serviceThumbnails: '380x380/COLPIC,210x210/COLPIC',
    });
    expect(await settings.overrides('profile', c ?? '')).toEqual({});

    // A person sets the second profile's value, and the third profile gains one in the preset. The
    // first keeps what it has too: a value an earlier import wrote looks like a person's.
    await settings.setOverrides('profile', b ?? '', { serviceThumbnails: '48x48/JPG' }, NOW);
    await models.importModel(input(['300x300/PNG', '380x380/COLPIC', '64x64/PNG']), NOW);
    expect((await settings.overrides('profile', a ?? '')).serviceThumbnails).toBe(
      '380x380/COLPIC,210x210/COLPIC',
    );
    expect((await settings.overrides('profile', b ?? '')).serviceThumbnails).toBe('48x48/JPG');
    expect((await settings.overrides('profile', c ?? '')).serviceThumbnails).toBe('64x64/PNG');
  });

  it('stores one row when first imports of a model run at once', async () => {
    const source = (key: string) => ({ id: 'orca', key, ref: { commit: 'abc123' } });
    const input = {
      model: { vendor: 'Whiskers Works', name: 'Zoomies 300', bed, source: source('Zoomies') },
      profiles: [
        { name: 'Zoomies 0.4', variant: '0.4', nozzleDiameters: [0.4], source: source('Z4') },
      ],
    };
    // Open the connections first, so the imports' transactions overlap instead of queueing.
    await Promise.all([1, 2, 3, 4].map(() => sql`select pg_sleep(0.05)`.execute(test.db)));
    const results = await Promise.all(
      [1, 2, 3, 4].map(() => models.importModel(structuredClone(input), NOW)),
    );
    const modelIds = new Set(results.map((result) => result.modelId));
    expect(modelIds.size).toBe(1);
    expect(results.filter((result) => result.created)).toHaveLength(1);
    expect(new Set(results.flatMap((result) => result.profiles.map((p) => p.id))).size).toBe(1);
    expect(results.flatMap((result) => result.profiles).filter((p) => p.created)).toHaveLength(1);
  });
});
