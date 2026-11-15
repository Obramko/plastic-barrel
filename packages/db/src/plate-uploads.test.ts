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
import { type NewUpload, PlateUploadRepository, UploadStateError } from './plate-uploads.ts';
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
