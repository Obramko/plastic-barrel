import { randomBytes } from 'node:crypto';
import { rectangleBed } from '@plastic-barrel/core';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ImageRepository } from './images.ts';
import { ModelRuleError, PrinterModelRepository } from './printer-models.ts';
import { PrinterRepository } from './printers.ts';
import { createTestDatabase, type TestDatabase } from './test-db.ts';

let test: TestDatabase;
let models: PrinterModelRepository;
let printers: PrinterRepository;

const NOW = new Date('2026-10-27T10:00:00Z');
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');

beforeAll(async () => {
  test = await createTestDatabase();
  models = new PrinterModelRepository(test.db);
  printers = new PrinterRepository(test.db, randomBytes(32));
});

afterAll(async () => {
  await test?.drop();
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

  it('imports a model twice into one row and never deletes a profile', async () => {
    const images = new ImageRepository(test.db);
    const imageId = await images.put(PNG);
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
    const imported = await models.imported('orca');
    expect(imported.models).toHaveLength(1);
    expect(imported.profiles.map((profile) => profile.source?.key).sort()).toEqual(['P4', 'P6']);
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
