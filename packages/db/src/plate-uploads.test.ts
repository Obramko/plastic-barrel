import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import {
  FakeClock,
  type GcodeAnalysis,
  rectangleBed,
  type UploadProposal,
  uploadAnalysis,
} from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AccountRepository } from './accounts.ts';
import { ColourRepository } from './colours.ts';
import { GCODE_KIND } from './files/gcode-kind.ts';
import { PROJECT_KIND } from './files/project-kind.ts';
import { FILE_GRACE_MS } from './files/store.ts';
import { IMAGE_KIND } from './images.ts';
import { PartRepository } from './parts.ts';
import {
  type NewUpload,
  PlateUploadRepository,
  UploadNotFoundError,
  UploadStateError,
} from './plate-uploads.ts';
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
let uploads: PlateUploadRepository;
let whiskers: string;
let catTower: string;
const clock = new FakeClock(new Date('2026-11-05T10:00:00Z'));

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

const ANALYSIS: GcodeAnalysis = {
  slicer: { family: 'prusa', name: 'OrcaSlicer', version: '2.2.0' },
  printTimeS: 8045,
  printer: {
    settingsId: 'Cat Tower 0.4',
    model: 'Cat Tower',
    variant: '0.4',
    nozzleDiametersMm: [0.4],
  },
  slots: [
    {
      slot: 0,
      profileName: 'Cat PLA Black',
      material: 'PLA',
      grams: 41.3,
      firstLayerBedC: 60,
      nozzleC: null,
      feed: 'tool',
    },
  ],
  pauseChanges: [],
  objects: [{ name: 'handle_1', outline: [[1, 2]] }],
  idexMode: null,
  repeat: null,
  thumbnail: { width: 300, height: 300, mediaType: 'image/png', bytes: new Uint8Array(PNG) },
  thumbnailSizes: [{ width: 300, height: 300, format: 'PNG' }],
  settings: {
    slicer: { name: 'OrcaSlicer', version: '2.2.0' },
    values: { sparse_infill_density: '15%', brim_type: 'auto_brim' },
    cut: [],
  },
};

beforeAll(async () => {
  test = await createTestDatabase();
  storage = await createTestFiles(test.db, { clock });
  uploads = new PlateUploadRepository(test.db, storage.files);
  whiskers = (await new AccountRepository(test.db, () => []).createUser('whiskers', 'hash', [])).id;
  const models = new PrinterModelRepository(test.db, storage.files);
  const bed = { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 };
  const model = await models.createModel({ vendor: 'Whisker Works', name: 'Cat Tower', bed });
  catTower = (await models.createProfile({ modelId: model.id, name: 'Cat Tower 0.4' })).id;
});

afterAll(async () => {
  await storage?.remove();
  await test?.drop();
});

async function gcode(text: string): Promise<string> {
  return (await storage.files.put(Readable.from([Buffer.from(text)]), GCODE_KIND)).sha256;
}

function proposal(overrides: Partial<UploadProposal> = {}): UploadProposal {
  return {
    profileId: catTower,
    plateId: null,
    newPlateName: 'Wand handles x4',
    objectMap: [{ object: 'handle_1', partId: null, newPartName: 'handle' }],
    mismatch: null,
    ...overrides,
  };
}

async function upload(text: string, overrides: Partial<NewUpload> = {}) {
  return uploads.create({
    originalName: 'Wand handles x4.gcode',
    source: 'browser',
    sentBy: whiskers,
    slicerEndpointId: null,
    sha256: await gcode(text),
    thumbnailSha256: null,
    printRequested: false,
    analysis: uploadAnalysis(ANALYSIS),
    proposal: proposal(),
    reasons: ['new_plate'],
    ...overrides,
  });
}

async function usesOf(id: string) {
  return test.db
    .selectFrom('file_usage')
    .select(['role', 'sha256'])
    .where('consumer', '=', 'plate_upload')
    .where('ref_id', '=', id)
    .orderBy('role')
    .execute();
}

/** A run of an upload (or of none), written straight in: starting a one-off print is not this file's job. */
async function addRun(
  uploadId: string | null,
  run: {
    state: string;
    printerName?: string;
    path?: string;
    endedAt?: string;
    outcome?: 'complete' | 'cancelled' | 'error';
  },
): Promise<string> {
  const row = await test.db
    .insertInto('print_runs')
    .values({
      printer_id: null,
      printer_name: run.printerName ?? 'Luna',
      version_id: null,
      source: 'manager',
      upload_id: uploadId,
      path: run.path ?? 'One-off/file.gcode',
      state: run.state,
      outcome: run.outcome ?? null,
      yields: '{}',
      reached_at: JSON.stringify(run.endedAt === undefined ? {} : { ended: run.endedAt }),
      created_at: new Date('2026-11-05T09:00:00Z'),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

describe('PlateUploadRepository', () => {
  it('an upload is stored with its analysis and reasons', async () => {
    const created = await upload('; wand handles\n');
    expect(created).toMatchObject({
      originalName: 'Wand handles x4.gcode',
      source: 'browser',
      sentBy: whiskers,
      state: 'waiting',
      reasons: ['new_plate'],
      proposal: proposal(),
      versionId: null,
      decidedAt: null,
    });
    expect(created.analysis).toEqual(uploadAnalysis(ANALYSIS));
    expect(created.analysis.thumbnail).toEqual({ width: 300, height: 300, mediaType: 'image/png' });
    expect(await uploads.get(created.id)).toEqual(created);
    expect((await usesOf(created.id)).map((use) => use.role)).toEqual(['original']);
  });

  it('an upload keeps its thumbnail hash and whether print was asked', async () => {
    const thumbnail = (await storage.files.put(Readable.from([PNG]), IMAGE_KIND)).sha256;
    const created = await upload('; wand handles, print it\n', {
      source: 'slicer',
      sentBy: null,
      thumbnailSha256: thumbnail,
      printRequested: true,
    });
    expect(created).toMatchObject({
      thumbnailSha256: thumbnail,
      printRequested: true,
      sentBy: null,
    });
    expect((await usesOf(created.id)).map((use) => use.role)).toEqual(['original', 'thumbnail']);
  });

  it('an upload keeps the slicer plate it was sent from', async () => {
    const slicerPlate = {
      projectName: 'Cat wand',
      plateKey: '#1',
      remember: true,
      newPlateName: 'Wand handles x4 hollow',
    };
    const created = await upload('; wand handles from plate 1\n', { slicerPlate });
    expect(created.slicerPlate).toEqual(slicerPlate);
    expect((await uploads.get(created.id))?.slicerPlate).toEqual(slicerPlate);
    expect((await upload('; wand handles from the browser\n')).slicerPlate).toBeNull();
  });

  it('waiting uploads are counted and found by their hash', async () => {
    const before = await uploads.waitingCount();
    const created = await upload('; laser mouse shells\n');
    expect(await uploads.waitingCount()).toBe(before + 1);
    expect((await uploads.findWaitingBySha(created.sha256))?.id).toBe(created.id);
    expect((await uploads.list({ state: 'waiting' })).map((u) => u.id)).toContain(created.id);
    await uploads.markDiscarded(created.id, whiskers);
    expect(await uploads.waitingCount()).toBe(before);
    expect(await uploads.findWaitingBySha(created.sha256)).toBeNull();
  });

  it('discarding releases the file and refuses a second decision', async () => {
    const created = await upload('; scratching post base\n');
    const discarded = await uploads.markDiscarded(created.id, whiskers);
    expect(discarded).toMatchObject({ state: 'discarded', decidedBy: whiskers });
    expect(discarded.decidedAt).toBeInstanceOf(Date);
    expect(await usesOf(created.id)).toEqual([]);
    await expect(uploads.markDiscarded(created.id, whiskers)).rejects.toBeInstanceOf(
      UploadStateError,
    );
  });

  it('a waiting upload becomes one-off, keeps its file, thumbnail and settings, and does so once', async () => {
    const thumbnail = (
      await storage.files.put(
        Readable.from([Buffer.concat([PNG, Buffer.from('one-off')])]),
        IMAGE_KIND,
      )
    ).sha256;
    const created = await upload('; keychain cat\n', { thumbnailSha256: thumbnail });
    const oneOff = await uploads.makeOneOff(created.id, whiskers);
    expect(oneOff).toMatchObject({ state: 'one_off', decidedBy: whiskers, versionId: null });
    expect(oneOff.decidedAt).toBeInstanceOf(Date);
    expect(oneOff.analysis.settings).toEqual(ANALYSIS.settings);
    expect((await usesOf(created.id)).map((use) => use.role)).toEqual(['original', 'thumbnail']);
    expect(await uploads.findWaitingBySha(created.sha256)).toBeNull();
    expect((await uploads.list({ state: 'one_off' })).map((u) => u.id)).toContain(created.id);
    await expect(uploads.makeOneOff(created.id, whiskers)).rejects.toBeInstanceOf(UploadStateError);
    await expect(uploads.makeOneOff(randomUUID(), whiskers)).rejects.toBeInstanceOf(
      UploadNotFoundError,
    );
  });

  it('a decided upload does not become one-off', async () => {
    const created = await upload('; laser mouse\n');
    await uploads.markDiscarded(created.id, whiskers);
    await expect(uploads.makeOneOff(created.id, whiskers)).rejects.toMatchObject({
      state: 'discarded',
    });
  });

  it('discarding a one-off upload releases its file as for a waiting one, and the runs keep their link', async () => {
    const created = await upload('; cat wand one-off\n');
    await uploads.makeOneOff(created.id, whiskers);
    const run = await addRun(created.id, { state: 'ended', path: 'One-off/cat wand.gcode' });
    const discarded = await uploads.markDiscarded(created.id, whiskers);
    expect(discarded.state).toBe('discarded');
    expect(await usesOf(created.id)).toEqual([]);
    const kept = await test.db
      .selectFrom('print_runs')
      .select(['upload_id', 'path'])
      .where('id', '=', run)
      .executeTakeFirstOrThrow();
    expect(kept).toEqual({ upload_id: created.id, path: 'One-off/cat wand.gcode' });
    await expect(uploads.markDiscarded(created.id, whiskers)).rejects.toBeInstanceOf(
      UploadStateError,
    );
  });

  it('lists one-off uploads with their runs, newest first', async () => {
    const never = await uploads.makeOneOff(
      (await upload('; never printed\n', { originalName: 'Never.gcode' })).id,
      whiskers,
    );
    const printed = await uploads.makeOneOff(
      (await upload('; printed twice\n', { originalName: 'Twice.gcode' })).id,
      whiskers,
    );
    const open = await uploads.makeOneOff(
      (await upload('; printing now\n', { originalName: 'Now.gcode' })).id,
      whiskers,
    );
    await addRun(printed.id, {
      state: 'ended',
      printerName: 'Mittens',
      endedAt: '2026-11-07T08:00:00Z',
    });
    await addRun(printed.id, {
      state: 'ended',
      printerName: 'Luna',
      endedAt: '2026-11-09T08:00:00Z',
    });
    const openRun = await addRun(open.id, { state: 'printing', printerName: 'Tiger' });
    await addRun(null, { state: 'ended', printerName: 'Luna' });
    const waiting = await upload('; waiting\n');
    const listed = await uploads.listOneOff();
    const ids = listed.map((item) => item.upload.id);
    expect(ids).not.toContain(waiting.id);
    expect(ids.indexOf(open.id)).toBeLessThan(ids.indexOf(never.id));
    const byId = new Map(listed.map((item) => [item.upload.id, item]));
    expect(byId.get(never.id)).toMatchObject({ runCount: 0, openRun: null, lastRun: null });
    expect(byId.get(printed.id)).toMatchObject({
      runCount: 2,
      openRun: null,
      lastRun: { endedAt: new Date('2026-11-09T08:00:00Z'), printerName: 'Luna' },
    });
    expect(byId.get(open.id)).toMatchObject({
      runCount: 1,
      lastRun: null,
      openRun: { id: openRun, printerName: 'Tiger', state: 'printing' },
    });
  });

  it('counts only the complete runs of a one-off file as printed', async () => {
    const tried = await uploads.makeOneOff(
      (await upload('; printed once, cancelled after\n', { originalName: 'Tried.gcode' })).id,
      whiskers,
    );
    const failed = await uploads.makeOneOff(
      (await upload('; never printed through\n', { originalName: 'Failed.gcode' })).id,
      whiskers,
    );
    await addRun(tried.id, {
      state: 'ended',
      outcome: 'complete',
      printerName: 'Mittens',
      endedAt: '2026-11-07T08:00:00Z',
    });
    await addRun(tried.id, {
      state: 'ended',
      outcome: 'cancelled',
      printerName: 'Luna',
      endedAt: '2026-11-09T08:00:00Z',
    });
    await addRun(failed.id, {
      state: 'ended',
      outcome: 'error',
      printerName: 'Tiger',
      endedAt: '2026-11-08T08:00:00Z',
    });
    const byId = new Map((await uploads.listOneOff()).map((item) => [item.upload.id, item]));
    expect(byId.get(tried.id)).toMatchObject({
      runCount: 2,
      printedCount: 1,
      lastRun: { printerName: 'Luna' },
      lastPrinted: { endedAt: new Date('2026-11-07T08:00:00Z'), printerName: 'Mittens' },
    });
    expect(byId.get(failed.id)).toMatchObject({
      runCount: 1,
      printedCount: 0,
      lastPrinted: null,
    });
  });

  it('an upload carries its settings while it waits and drops them when decided', async () => {
    const created = await upload('; wand handles with settings\n');
    expect(created.analysis.settings).toEqual(ANALYSIS.settings);
    const discarded = await uploads.markDiscarded(created.id, whiskers);
    expect(discarded.analysis).not.toHaveProperty('settings');
    expect(discarded.analysis.slicer).toEqual(ANALYSIS.slicer);
  });

  it('a waiting upload takes a project, replaces it, drops it, and a decision releases it', async () => {
    const project = async (text: string) =>
      (
        await storage.files.put(
          Readable.from([
            Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from(text)]),
          ]),
          PROJECT_KIND,
        )
      ).sha256;
    const created = await upload('; wand handles with a project\n');
    expect(created.projectSha256).toBeNull();
    const first = await project('cat wand one');
    const second = await project('cat wand two');
    expect((await uploads.setProject(created.id, first)).projectSha256).toBe(first);
    expect((await uploads.setProject(created.id, second)).projectSha256).toBe(second);
    expect((await usesOf(created.id)).map((use) => use.role)).toEqual(['original', 'project']);
    expect((await usesOf(created.id)).find((use) => use.role === 'project')?.sha256).toBe(second);
    expect((await uploads.setProject(created.id, null)).projectSha256).toBeNull();
    expect((await usesOf(created.id)).map((use) => use.role)).toEqual(['original']);
    await uploads.setProject(created.id, first);
    await uploads.markDiscarded(created.id, whiskers);
    expect(await usesOf(created.id)).toEqual([]);
    await expect(uploads.setProject(created.id, second)).rejects.toBeInstanceOf(UploadStateError);
    // A one-off file keeps a project for the version a link makes later (plain printing 2.1).
    const once = await uploads.makeOneOff((await upload('; a keychain cat once\n')).id, whiskers);
    expect((await uploads.setProject(once.id, first)).projectSha256).toBe(first);
    expect((await usesOf(once.id)).map((use) => use.role)).toEqual(['original', 'project']);
  });

  it('a discarded upload’s file and thumbnail are deleted once the grace has passed', async () => {
    const thumbnail = (
      await storage.files.put(
        Readable.from([Buffer.concat([PNG, Buffer.from('discard')])]),
        IMAGE_KIND,
      )
    ).sha256;
    const created = await upload('; a file nobody wanted\n', { thumbnailSha256: thumbnail });
    await uploads.markDiscarded(created.id, whiskers);
    clock.advance(FILE_GRACE_MS + 1000);
    await storage.files.cleanup();
    expect(await storage.files.stat(created.sha256)).toBeNull();
    expect(await storage.files.stat(thumbnail)).toBeNull();
  });

  it('confirming records the version, releases the upload’s files and happens once', async () => {
    const handle = await new PartRepository(test.db, storage.files).create('Wand handle');
    const plates = new PlateRepository(test.db);
    const plate = await plates.create({
      name: 'Wand handles x4',
      printerProfileId: catTower,
      requiredTags: [],
    });
    const pla = await new ColourRepository(test.db).createProfile({
      name: 'Cat PLA Black',
      printerProfileId: catTower,
      material: 'PLA',
    });
    const v = await plates.addVersion(plate.id, {
      yields: { [handle.id]: 4 },
      slots: [{ slot: 0, filamentProfileId: pla.id, grams: 41.3 }],
    });
    const created = await upload('; wand handles v1\n');
    const confirmed = await test.db
      .transaction()
      .execute(async (trx) => uploads.markConfirmed(trx, created.id, v.id, whiskers));
    expect(confirmed).toMatchObject({ state: 'confirmed', versionId: v.id, decidedBy: whiskers });
    expect(await usesOf(created.id)).toEqual([]);
    await expect(
      test.db
        .transaction()
        .execute(async (trx) => uploads.markConfirmed(trx, created.id, v.id, whiskers)),
    ).rejects.toBeInstanceOf(UploadStateError);
  });
});
