import { createHash } from 'node:crypto';
import { rectangleBed } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrinterModelRepository } from './printer-models.ts';
import { SlicerEndpointExistsError, SlicerEndpointRepository } from './slicer-endpoints.ts';
import {
  createTestDatabase,
  createTestFiles,
  type TestDatabase,
  type TestFiles,
} from './test-db.ts';

let test: TestDatabase;
let storage: TestFiles;
let endpoints: SlicerEndpointRepository;
let models: PrinterModelRepository;
let modelId: string;

beforeAll(async () => {
  test = await createTestDatabase();
  storage = await createTestFiles(test.db);
  endpoints = new SlicerEndpointRepository(test.db);
  models = new PrinterModelRepository(test.db, storage.files);
  const bed = { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 };
  modelId = (await models.createModel({ vendor: 'Whisker Works', name: 'Cat Tower', bed })).id;
});

afterAll(async () => {
  await storage?.remove();
  await test?.drop();
});

const profile = async (name: string) => (await models.createProfile({ modelId, name })).id;
const sha = (text: string) => createHash('sha256').update(text).digest('hex');

describe('SlicerEndpointRepository', () => {
  it('the key is shown once and only its hash is stored', async () => {
    const catTower = await profile('Cat Tower 0.4');
    const { endpoint, key } = await endpoints.create(catTower);
    expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(endpoint).toMatchObject({
      printerProfileId: catTower,
      replacedAt: null,
      lastFileAt: null,
    });
    expect(endpoint.segment).toMatch(/^[A-Za-z0-9_-]{16,}$/);
    expect(JSON.stringify(endpoint)).not.toContain(key);
    const row = await test.db.selectFrom('slicer_endpoints').selectAll().executeTakeFirstOrThrow();
    expect(row.key_hash).toBe(sha(key));
    expect(JSON.stringify(await endpoints.list())).not.toContain(key);
    expect((await endpoints.verify(endpoint.segment, key))?.id).toBe(endpoint.id);
    expect(await endpoints.verify(endpoint.segment, `${key}x`)).toBeNull();
    expect(await endpoints.verify('no-such-segment', key)).toBeNull();
  });

  it('replacing the key makes the old one fail', async () => {
    const { endpoint, key } = await endpoints.create(await profile('Kitten Mini 0.6'));
    const replaced = await endpoints.replaceKey(endpoint.id, new Date('2026-11-05T10:00:00Z'));
    expect(replaced?.key).not.toBe(key);
    expect(replaced?.endpoint.replacedAt).toEqual(new Date('2026-11-05T10:00:00Z'));
    expect(replaced?.endpoint.segment).toBe(endpoint.segment);
    expect(await endpoints.verify(endpoint.segment, key)).toBeNull();
    expect((await endpoints.verify(endpoint.segment, replaced?.key ?? ''))?.id).toBe(endpoint.id);
  });

  it('a profile has one endpoint, which goes with it', async () => {
    const twins = await profile('Twins 0.4');
    const { endpoint } = await endpoints.create(twins);
    await expect(endpoints.create(twins)).rejects.toBeInstanceOf(SlicerEndpointExistsError);
    expect((await endpoints.byProfile(twins))?.id).toBe(endpoint.id);
    await models.deleteProfile(twins);
    expect(await endpoints.get(endpoint.id)).toBeNull();
  });

  it('a received file sets the time of the last file, and an endpoint can be deleted', async () => {
    const { endpoint } = await endpoints.create(await profile('Socks 0.4'));
    await endpoints.touch(endpoint.id, new Date('2026-11-05T11:00:00Z'));
    expect((await endpoints.get(endpoint.id))?.lastFileAt).toEqual(
      new Date('2026-11-05T11:00:00Z'),
    );
    expect(await endpoints.delete(endpoint.id)).toBe(true);
    expect(await endpoints.get(endpoint.id)).toBeNull();
    expect(await endpoints.delete(endpoint.id)).toBe(false);
  });
});
