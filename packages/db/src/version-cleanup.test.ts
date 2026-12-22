import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { FakeClock } from '@plastic-barrel/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GCODE_KIND } from './files/gcode-kind.ts';
import { PROJECT_KIND } from './files/project-kind.ts';
import { IMAGE_KIND } from './images.ts';
import { MARKED_COPY_RECIPE, PlateFileRepository } from './plate-files.ts';
import { PlateVersionProjectRepository } from './plate-version-projects.ts';
import { PlateRepository } from './plates.ts';
import {
  createTestDatabase,
  createTestFiles,
  seedCatalog,
  type TestDatabase,
  type TestFiles,
} from './test-db.ts';
import { VersionCleanupRepository } from './version-cleanup.ts';

const DAY = 24 * 3600_000;
const NOW = new Date('2026-12-22T12:00:00Z');
const RULE = { keep: 3, before: new Date(NOW.getTime() - 90 * DAY) };
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY);
const NOTHING = { versions: 0, plates: 0, bytes: 0 };

let test: TestDatabase;
let storage: TestFiles;
let plates: PlateRepository;
let versionFiles: PlateFileRepository;
let projects: PlateVersionProjectRepository;
let cleanup: VersionCleanupRepository;
let plate: { id: string; partId: string; pla: string };
let made = 0;

async function put(text: string) {
  return storage.files.put(Readable.from([Buffer.from(text)]), GCODE_KIND);
}

/** A version of the wand handles plate made `days` ago, with 1000 bytes of gcode and a marked copy. */
async function version(days: number, text?: string): Promise<string> {
  const id = randomUUID();
  await plates.addVersion(plate.id, {
    id,
    yields: { [plate.partId]: 4 },
    slots: [{ slot: 0, filamentProfileId: plate.pla, grams: 30 }],
    durationS: 3600,
    bedTempC: 60,
  });
  made += 1;
  const original = await put(text ?? `; wand ${made}\n`.padEnd(1000, 'G'));
  const marked = await storage.files.build(
    original,
    { recipe: MARKED_COPY_RECIPE, argument: id },
    GCODE_KIND,
  );
  await test.db.transaction().execute(async (trx) => {
    await versionFiles.attach(trx, id, 'original', original.sha256);
    await versionFiles.attach(trx, id, 'marked', marked.sha256);
  });
  await test.db
    .updateTable('plate_versions')
    .set({ created_at: daysAgo(days) })
    .where('id', '=', id)
    .execute();
  return id;
}

/** Gives a version a slicer project of 500 bytes, attached `days` ago, and returns its hash. */
async function project(versionId: string, days: number, text = versionId): Promise<string> {
  const bytes = Buffer.concat([Buffer.from('504b0304', 'hex'), Buffer.from(text.padEnd(496, '.'))]);
  const { sha256 } = await storage.files.put(Readable.from([bytes]), PROJECT_KIND);
  const info = {
    plateIndex: 1,
    slicer: { name: 'OrcaSlicer', version: '2.3.1', checked: true },
    objectSettings: [],
    differences: [],
  };
  await projects.attach(versionId, sha256, info, null, daysAgo(days));
  return sha256;
}

async function printed(versionId: string, days: number, state = 'ended'): Promise<void> {
  await test.db
    .insertInto('print_runs')
    .values({
      printer_name: 'Ginger',
      version_id: versionId,
      source: 'manager',
      state,
      outcome: state === 'ended' ? 'complete' : null,
      settled_at: state === 'ended' ? daysAgo(days) : null,
      yields: JSON.stringify({}),
      created_at: daysAgo(days),
    })
    .execute();
}

async function withFile(): Promise<string[]> {
  const rows = await test.db
    .selectFrom('plate_version_files')
    .innerJoin('plate_versions', 'plate_versions.id', 'plate_version_files.version_id')
    .select('plate_versions.id')
    .where('plate_id', '=', plate.id)
    .where('role', '=', 'marked')
    .orderBy('number')
    .execute();
  return rows.map(({ id }) => id);
}

beforeEach(async () => {
  test = await createTestDatabase();
  const clock = new FakeClock(NOW);
  storage = await createTestFiles(test.db, { clock });
  plates = new PlateRepository(test.db);
  versionFiles = new PlateFileRepository(test.db, storage.files);
  projects = new PlateVersionProjectRepository(test.db, versionFiles, storage.files);
  cleanup = new VersionCleanupRepository(test.db, storage.files, versionFiles);
  const catalog = await seedCatalog(test.db, storage.files);
  plate = {
    id: catalog.plates.handles,
    partId: catalog.parts.handle,
    pla: catalog.profiles.pla,
  };
  // Only the versions a test makes count.
  await test.db.deleteFrom('plate_versions').where('plate_id', '=', plate.id).execute();
});

afterEach(async () => {
  await storage?.remove();
  await test?.drop();
});

/** Bytes stored during the test count as old, or `purge` would leave them for an hour. */
const aged = () =>
  test.db
    .updateTable('stored_files')
    .set({ touched_at: daysAgo(200) })
    .execute();

describe('the cleanup of old version files', () => {
  it('takes the files of versions past the newest three that nobody printed for 90 days', async () => {
    const ids = [];
    for (const days of [200, 190, 180, 170, 160, 100]) ids.push(await version(days));
    await printed(ids[0] as string, 120);
    await printed(ids[1] as string, 7);
    await aged();

    expect(await cleanup.preview(RULE)).toEqual({ versions: 2, plates: 1, bytes: 2000 });
    const before = await storage.files.stats();
    expect(await cleanup.clean(RULE, NOW)).toBe(2);
    const after = await storage.files.stats();
    const bytes = (stats: typeof before) =>
      stats.backends.reduce((sum, backend) => sum + backend.bytes, 0);

    expect(bytes(before) - bytes(after)).toBe(2000);
    expect(await withFile()).toEqual([ids[1], ids[3], ids[4], ids[5]]);
    const read = await plates.version(ids[0] as string);
    expect(read).toMatchObject({
      number: expect.any(Number),
      yields: { [plate.partId]: 4 },
      hasFile: false,
      filesDeletedAt: NOW,
      deletedAt: null,
    });
    expect(await cleanup.preview(RULE)).toEqual(NOTHING);
    expect(await cleanup.clean(RULE, NOW)).toBe(0);
  });

  it('a version made less than 90 days ago stays though it never printed', async () => {
    for (const days of [30, 20, 10, 5, 1]) await version(days);
    expect(await cleanup.preview(RULE)).toEqual(NOTHING);
  });

  it('keeps the version a person marked as current, and the newest that can print', async () => {
    const chosen = await version(300);
    const printable = await version(290);
    const old = await version(280);
    const later = [];
    for (const days of [270, 260, 250]) later.push(await version(days));
    await test.db
      .updateTable('plate_versions')
      .set({ bed_temp_c: null })
      .where('id', 'in', [old, ...later])
      .execute();
    await plates.choose(plate.id, chosen);
    await cleanup.clean(RULE, NOW);
    expect(await withFile()).toEqual([chosen, printable, ...later]);
  });

  it('keeps a version a print or a send still uses', async () => {
    const printing = await version(300);
    const sending = await version(290);
    const free = await version(280);
    for (const days of [270, 260, 250]) await version(days);
    await printed(printing, 200, 'printing');
    const { id } = await test.db
      .insertInto('distributions')
      .values({ plate_id: plate.id, version_id: sending, started_by: null, created_at: NOW })
      .returning('id')
      .executeTakeFirstOrThrow();
    const printer = await test.db
      .insertInto('printers')
      .values({
        name: 'Ginger',
        adapter: 'moonraker',
        base_url: 'http://cat.local',
        api_key_encrypted: '',
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await test.db
      .insertInto('distribution_targets')
      .values({
        distribution_id: id,
        printer_id: printer.id,
        state: 'waiting',
        retry_at: null,
        problem: null,
        updated_at: NOW,
      })
      .execute();
    await cleanup.clean(RULE, NOW);
    const left = await withFile();
    expect(left).toContain(printing);
    expect(left).toContain(sending);
    expect(left).not.toContain(free);
  });

  it('bytes another version still uses stay, and the preview does not count them', async () => {
    const shared = '; the same wand\n'.padEnd(1000, 'G');
    await version(300, shared);
    for (const days of [270, 260]) await version(days);
    const current = await version(250, shared);
    await aged();
    expect(await cleanup.preview(RULE)).toEqual({ versions: 1, plates: 1, bytes: 0 });
    await cleanup.clean(RULE, NOW);
    const { original } = await versionFiles.files(current);
    expect(await storage.files.stat(original as string)).not.toBeNull();
  });

  it('keeps the picture until a person deletes the version, and then lets it go', async () => {
    const old = await version(300);
    for (const days of [270, 260, 250]) await version(days);
    const picture = await storage.files.put(
      Readable.from([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')]),
      IMAGE_KIND,
    );
    await test.db
      .transaction()
      .execute((trx) => versionFiles.attach(trx, old, 'thumbnail', picture.sha256));
    await cleanup.clean(RULE, NOW);
    expect(await versionFiles.files(old)).toMatchObject({
      original: null,
      marked: null,
      thumbnail: picture.sha256,
    });
    await versionFiles.deleteFiles(old, daysAgo(-1));
    expect((await versionFiles.files(old)).thumbnail).toBeNull();
    expect((await plates.version(old))?.filesDeletedAt).toEqual(NOW);
  });

  it('the slicer project goes with the sliced files and counts as freed', async () => {
    const old = await version(300);
    const sha256 = await project(old, 300);
    for (const days of [270, 260]) await version(days);
    const current = await version(250);
    await project(current, 250);
    await aged();

    expect(await cleanup.preview(RULE)).toEqual({ versions: 1, plates: 1, bytes: 1500 });
    expect(await cleanup.clean(RULE, NOW)).toBe(1);
    expect(await projects.get(old)).toBeNull();
    expect((await versionFiles.files(old)).project).toBeNull();
    expect(await storage.files.stat(sha256)).toBeNull();
    expect(await projects.get(current)).not.toBeNull();
  });

  it('a project another version or an upload still uses stays, and is not counted', async () => {
    const [shared, uploaded] = [await version(300), await version(290)];
    const both = await project(shared, 300, 'Cat wand');
    const waiting = await project(uploaded, 290, 'Laser mouse');
    for (const days of [270, 260]) await version(days);
    const current = await version(250);
    await project(current, 250, 'Cat wand');
    await test.db
      .insertInto('file_usage')
      .values({ sha256: waiting, consumer: 'plate_upload', ref_id: randomUUID(), role: 'project' })
      .execute();
    await aged();

    expect(await cleanup.preview(RULE)).toEqual({ versions: 2, plates: 1, bytes: 2000 });
    await cleanup.clean(RULE, NOW);
    expect(await projects.get(shared)).toBeNull();
    expect(await projects.get(uploaded)).toBeNull();
    expect((await projects.get(current))?.sha256).toBe(both);
    expect(await storage.files.stat(both)).not.toBeNull();
    expect(await storage.files.stat(waiting)).not.toBeNull();
  });

  it('a version that lost its sliced files earlier loses its project too and keeps that day', async () => {
    const old = await version(300);
    const recent = await version(290);
    for (const days of [270, 260, 250]) await version(days);
    for (const id of [old, recent]) {
      await project(id, 280);
      await test.db.transaction().execute(async (trx) => {
        await versionFiles.release(trx, id, 'original');
        await versionFiles.release(trx, id, 'marked');
      });
      await test.db
        .updateTable('plate_versions')
        .set({ files_deleted_at: daysAgo(20) })
        .where('id', '=', id)
        .execute();
    }
    await printed(recent, 7);
    await aged();

    expect(await cleanup.preview(RULE)).toEqual({ versions: 1, plates: 1, bytes: 500 });
    expect(await cleanup.clean(RULE, NOW)).toBe(1);
    expect(await projects.get(old)).toBeNull();
    expect(await projects.get(recent)).not.toBeNull();
    expect((await plates.version(old))?.filesDeletedAt).toEqual(daysAgo(20));
    expect(await cleanup.preview(RULE)).toEqual(NOTHING);
  });

  it('a project a person added after the sliced files were gone counts from that day', async () => {
    const old = await version(300);
    for (const days of [270, 260, 250]) await version(days);
    await cleanup.clean(RULE, daysAgo(120));
    await project(old, 10);
    expect(await cleanup.preview(RULE)).toEqual(NOTHING);
    expect(await cleanup.clean(RULE, NOW)).toBe(0);
    await project(old, 100);
    expect(await cleanup.clean(RULE, NOW)).toBe(1);
  });

  it('a version that never had a sliced file keeps its project', async () => {
    const empty = await version(300);
    await test.db.transaction().execute((trx) => versionFiles.release(trx, empty));
    await project(empty, 300);
    for (const days of [270, 260, 250]) await version(days);
    expect(await cleanup.clean(RULE, NOW)).toBe(0);
    expect(await projects.get(empty)).not.toBeNull();
    expect((await plates.version(empty))?.filesDeletedAt).toBeNull();
  });
});
