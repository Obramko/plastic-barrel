import { Readable } from 'node:stream';
import { rectangleBed } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ColourRepository } from './colours.ts';
import { PROJECT_KIND } from './files/project-kind.ts';
import { PartRepository } from './parts.ts';
import { PlateFileRepository } from './plate-files.ts';
import { PlateVersionProjectRepository, type ProjectInfo } from './plate-version-projects.ts';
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
let projects: PlateVersionProjectRepository;
let catTower: string;
let pla: string;

const AT = new Date('2026-11-14T09:30:00Z');
const INFO: ProjectInfo = {
  plateIndex: 1,
  slicer: { name: 'BambuStudio', version: '2.4.1', checked: true },
  objectSettings: [
    {
      name: 'Handle',
      copies: 4,
      settings: [{ key: 'brim_type', value: 'no_brim' }],
      parts: [],
      layerRanges: [],
    },
  ],
  differences: [{ key: 'sparse_infill_density', project: '15%', file: '20%' }],
};

beforeAll(async () => {
  test = await createTestDatabase();
  storage = await createTestFiles(test.db);
  plates = new PlateRepository(test.db);
  files = new PlateFileRepository(test.db, storage.files);
  parts = new PartRepository(test.db, storage.files);
  projects = new PlateVersionProjectRepository(test.db, files, storage.files);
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

async function version(name: string) {
  const handle = await parts.create(`${name} handle`);
  const plate = await plates.create({ name, printerProfileId: catTower, requiredTags: [] });
  return plates.addVersion(plate.id, {
    yields: { [handle.id]: 4 },
    slots: [{ slot: 0, filamentProfileId: pla, grams: 41.3 }],
  });
}

async function project(text: string): Promise<string> {
  const bytes = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from(text)]);
  return (await storage.files.put(Readable.from([bytes]), PROJECT_KIND)).sha256;
}

async function uses(sha256: string): Promise<number> {
  const rows = await test.db
    .selectFrom('file_usage')
    .selectAll()
    .where('sha256', '=', sha256)
    .execute();
  return rows.length;
}

describe('PlateVersionProjectRepository', () => {
  it('attaches a project to a version and reads it back', async () => {
    const v = await version('Wand handles x4');
    expect(await projects.get(v.id)).toBeNull();
    const sha = await project('cat wand');
    await projects.attach(v.id, sha, INFO, null, AT);
    expect(await projects.get(v.id)).toEqual({
      sha256: sha,
      ...INFO,
      attachedBy: null,
      attachedAt: AT,
    });
    expect((await files.files(v.id)).project).toBe(sha);
    expect(await uses(sha)).toBe(1);
  });

  it('replaces a project and lets the old bytes go', async () => {
    const v = await version('Feather clips');
    const first = await project('feather clips one');
    const second = await project('feather clips two');
    await projects.attach(v.id, first, INFO, null, AT);
    await projects.attach(v.id, second, { ...INFO, plateIndex: 2 }, null, AT);
    expect((await projects.get(v.id))?.plateIndex).toBe(2);
    expect(await uses(first)).toBe(0);
    expect(await uses(second)).toBe(1);
  });

  it('shares the bytes of one project between versions', async () => {
    const a = await version('Laser mouse A');
    const b = await version('Laser mouse B');
    const sha = await project('laser mouse');
    await projects.attach(a.id, sha, INFO, null, AT);
    await projects.attach(b.id, sha, INFO, null, AT);
    expect(await uses(sha)).toBe(2);
    expect(await projects.remove(a.id)).toBe(true);
    expect(await projects.get(a.id)).toBeNull();
    expect(await uses(sha)).toBe(1);
    expect(await projects.remove(a.id)).toBe(false);
  });

  it('goes with the files of a version and with the version', async () => {
    const v = await version('Scratching post');
    await projects.attach(v.id, await project('scratching post'), INFO, null, AT);
    await files.deleteFiles(v.id, AT);
    expect(await projects.get(v.id)).toBeNull();

    const w = await version('Ball track');
    await projects.attach(w.id, await project('ball track'), INFO, null, AT);
    await test.db.deleteFrom('plate_version_files').where('version_id', '=', w.id).execute();
    await test.db.deleteFrom('plate_versions').where('id', '=', w.id).execute();
    const rows = await test.db
      .selectFrom('plate_version_projects')
      .selectAll()
      .where('version_id', '=', w.id)
      .execute();
    expect(rows).toEqual([]);
  });
});
