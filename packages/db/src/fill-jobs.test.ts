import { rectangleBed } from '@plastic-barrel/core';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AccountRepository } from './accounts.ts';
import { ColourRepository } from './colours.ts';
import { type FillJob, FillJobRepository } from './fill-jobs.ts';
import { PartRepository } from './parts.ts';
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
let jobs: FillJobRepository;
let plates: PlateRepository;
let whiskers: string;
let mittens: string;
let wand: { id: string; version: string };
let handle: string;
let slots: Array<{ slot: number; filamentProfileId: string; grams: number }>;
let mouse: { id: string; version: string };

const at = (minute: number) => new Date(Date.UTC(2026, 11, 28, 9, minute));

beforeAll(async () => {
  test = await createTestDatabase();
  storage = await createTestFiles(test.db);
  jobs = new FillJobRepository(test.db);
  plates = new PlateRepository(test.db);
  const models = new PrinterModelRepository(test.db, storage.files);
  const bed = { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 };
  const model = await models.createModel({ vendor: 'Whisker Works', name: 'Cat Tower', bed });
  const tower = await models.createProfile({ modelId: model.id, name: 'Cat Tower 0.4' });
  const colours = new ColourRepository(test.db);
  const pla = await colours.createProfile({
    name: 'Cat PLA',
    printerProfileId: tower.id,
    material: 'PLA',
  });
  slots = [{ slot: 0, filamentProfileId: pla.id, grams: 10 }];
  handle = (await new PartRepository(test.db, storage.files).create('Handle')).id;
  const plate = async (name: string) => {
    const { id } = await plates.create({ name, printerProfileId: tower.id, requiredTags: [] });
    const version = await plates.addVersion(id, { yields: { [handle]: 1 }, slots });
    return { id, version: version.id };
  };
  wand = await plate('Cat wand');
  mouse = await plate('Laser mouse');
  const accounts = new AccountRepository(test.db, () => []);
  whiskers = (await accounts.createUser('whiskers', 'hash', [])).id;
  mittens = (await accounts.createUser('mittens', 'hash', [])).id;
});

afterAll(async () => {
  await storage?.remove();
  await test?.drop();
});

beforeEach(async () => {
  await sql`delete from fill_jobs`.execute(test.db);
});

const put = (userId: string, plate: typeof wand, minute: number, more: Partial<FillJob> = {}) =>
  jobs.put({
    userId,
    plateId: plate.id,
    sourceVersionId: plate.version,
    request: { counts: [1] },
    results: [],
    state: 'waiting',
    problem: null,
    queuedAt: at(minute),
    endedAt: null,
    ...more,
  });

describe('FillJobRepository', () => {
  it('keeps one job for a person and a plate', async () => {
    const first = await put(whiskers, wand, 0);
    const again = await put(whiskers, wand, 5, { request: { counts: [1, 7] } });
    expect(again.id).toBe(first.id);
    expect(await jobs.latest(whiskers, wand.id)).toEqual(again);
    expect(again.request).toEqual({ counts: [1, 7] });
    expect((await put(mittens, wand, 1)).id).not.toBe(first.id);
    expect(await jobs.latest(whiskers, mouse.id)).toBeNull();
  });

  it('gives the jobs in the order they were asked for', async () => {
    const third = await put(whiskers, mouse, 3);
    const first = await put(mittens, wand, 1);
    const second = await put(whiskers, wand, 2);
    expect((await jobs.next())?.id).toBe(first.id);
    await jobs.save(first.id, { state: 'running' });
    expect((await jobs.next())?.id).toBe(second.id);
    // The running one is before both.
    expect([await jobs.ahead(second), await jobs.ahead(third)]).toEqual([1, 2]);
    await jobs.save(first.id, { state: 'ended', endedAt: at(9) });
    expect(await jobs.ahead(third)).toBe(1);
    expect((await jobs.unfinished(whiskers)).map(({ id }) => id)).toEqual([second.id, third.id]);
  });

  it('a job that ran when the server stopped is interrupted, one that waited still waits', async () => {
    const running = await put(whiskers, wand, 1, { state: 'running', results: [{ most: 5 }] });
    const waiting = await put(mittens, wand, 2);
    await jobs.interruptRunning(at(10));
    expect(await jobs.get(running.id)).toMatchObject({
      state: 'interrupted',
      endedAt: at(10),
      results: [{ most: 5 }],
    });
    expect((await jobs.get(waiting.id))?.state).toBe('waiting');
  });

  it('forgets a job some time after it ended', async () => {
    const old = await put(whiskers, wand, 1, { state: 'ended', endedAt: at(1) });
    const fresh = await put(whiskers, mouse, 1, { state: 'failed', endedAt: at(5) });
    const waiting = await put(mittens, wand, 1);
    expect(await jobs.removeEnded(at(3))).toBe(1);
    expect(await jobs.get(old.id)).toBeNull();
    expect(await jobs.get(fresh.id)).not.toBeNull();
    expect(await jobs.get(waiting.id)).not.toBeNull();
  });

  it('a job leaves with its plate version, and saving it then does nothing', async () => {
    const version = await plates.addVersion(wand.id, { yields: { [handle]: 1 }, slots });
    const job = await put(whiskers, { id: wand.id, version: version.id }, 1);
    await sql`delete from plate_versions where id = ${version.id}`.execute(test.db);
    expect(await jobs.get(job.id)).toBeNull();
    await jobs.save(job.id, { state: 'ended', endedAt: at(2) });
  });
});
