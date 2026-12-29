import { rectangleBed } from '@plastic-barrel/core';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AccountRepository } from './accounts.ts';
import { ColourRepository } from './colours.ts';
import { FillBedRepository, type FillInput } from './fill-beds.ts';
import { PartRepository } from './parts.ts';
import { PlateRepository, type PlateWithVersions } from './plates.ts';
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
let beds: FillBedRepository;
let tower: { id: string; name: string };
let mittens: { id: string; name: string };
let pla: string;
let handle: string;
let clip: string;
let whiskers: string;
let source: PlateWithVersions;

const AT = new Date('2026-12-28T09:30:00Z');

beforeAll(async () => {
  test = await createTestDatabase();
  storage = await createTestFiles(test.db);
  plates = new PlateRepository(test.db);
  beds = new FillBedRepository(test.db, plates);
  const models = new PrinterModelRepository(test.db, storage.files);
  const bed = { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 };
  const model = await models.createModel({ vendor: 'Whisker Works', name: 'Cat Tower', bed });
  tower = await models.createProfile({ modelId: model.id, name: 'Cat Tower 0.4' });
  mittens = await models.createProfile({ modelId: model.id, name: 'Mittens 180' });
  const colours = new ColourRepository(test.db);
  pla = (
    await colours.createProfile({ name: 'Cat PLA', printerProfileId: tower.id, material: 'PLA' })
  ).id;
  const parts = new PartRepository(test.db, storage.files);
  handle = (await parts.create('Handle')).id;
  clip = (await parts.create('Clip')).id;
  whiskers = (await new AccountRepository(test.db, () => []).createUser('whiskers', 'hash', [])).id;
});

afterAll(async () => {
  await storage?.remove();
  await test?.drop();
});

/** A plate with one version that gives `yields`. */
async function plate(name: string, yields: Record<string, number>) {
  const made = await plates.create({ name, printerProfileId: tower.id, requiredTags: ['small'] });
  await plates.addVersion(made.id, {
    yields,
    slots: [{ slot: 0, filamentProfileId: pla, grams: 10 }],
  });
  return (await plates.get(made.id)) as PlateWithVersions;
}

beforeEach(async () => {
  await sql`truncate plates cascade`.execute(test.db);
  source = await plate('Cat wand', { [handle]: 1, [clip]: 3 });
});

const set = (clips = 3) => [
  { name: 'Handle', count: 1, partId: handle },
  { name: 'Clip.stl', count: clips, partId: clip },
];

const input = (over: Partial<FillInput['projects'][number]> = {}): FillInput => ({
  source: {
    versionId: source.versions[0]?.id as string,
    plateId: source.id,
    printerProfileId: tower.id,
    requiredTags: ['small'],
    objects: set(),
  },
  projects: [{ name: 'Cat wand', profile: tower, objects: set(), counts: [1, 5], ...over }],
  by: whiskers,
  at: AT,
});

const names = async () => (await plates.list()).map((each) => each.name).sort();

describe('FillBedRepository', () => {
  it('makes a plate for each bed and gives the source plate its own', async () => {
    const [project] = await beds.fill(input());
    expect(project).toMatchObject({ name: 'Cat wand', fileName: 'Cat wand Cat Tower 0.4' });
    expect(project?.beds).toMatchObject([
      {
        count: 1,
        name: 'Cat wand ×1 – Cat Tower 0.4',
        plateId: source.id,
        plateName: 'Cat wand',
        made: false,
      },
      {
        count: 5,
        name: 'Cat wand ×5 – Cat Tower 0.4',
        plateName: 'Cat wand ×5 – Cat Tower 0.4',
        made: true,
      },
    ]);
    const five = await plates.get(project?.beds[1]?.plateId as string);
    expect(five).toMatchObject({ requiredTags: ['small'], versions: [], waitsForFile: true });
    expect((await plates.get(source.id))?.waitsForFile).toBe(false);
  });

  it('makes a plate for the same bed on another printer', async () => {
    const [project] = await beds.fill(input({ profile: mittens, counts: [1] }));
    expect(project?.beds).toMatchObject([{ made: true, plateName: 'Cat wand ×1 – Mittens 180' }]);
  });

  it('finds the plates of the same beds when they are filled again', async () => {
    const [first] = await beds.fill(input());
    const five = first?.beds[1]?.plateId as string;
    await plates.update(five, { name: 'Five wands' });
    const [again] = await beds.fill(input({ counts: [1, 5, 10] }));
    expect(again?.beds).toMatchObject([
      { made: false },
      { made: false, plateId: five, plateName: 'Five wands' },
      { made: true },
    ]);
  });

  it('makes a new plate in place of an archived one', async () => {
    const [first] = await beds.fill(input({ counts: [5] }));
    await plates.update(first?.beds[0]?.plateId as string, { archived: true });
    const [again] = await beds.fill(input({ counts: [5] }));
    expect(again?.beds).toMatchObject([{ made: true, name: 'Cat wand ×5 – Cat Tower 0.4' }]);
  });

  it('numbers a project with another set, and finds it by the set again', async () => {
    await beds.fill(input({ counts: [5] }));
    // No ×1 of the first set is there; the project still gets a number, so its beds stay together.
    const [other] = await beds.fill(input({ objects: set(2), counts: [1] }));
    expect(other).toMatchObject({ name: 'Cat wand 2', fileName: 'Cat wand 2 Cat Tower 0.4' });
    expect(other?.beds).toMatchObject([{ name: 'Cat wand 2 ×1 – Cat Tower 0.4', made: true }]);
    const [again] = await beds.fill(input({ objects: set(2), counts: [1, 5] }));
    expect(again?.name).toBe('Cat wand 2');
    expect(again?.beds).toMatchObject([{ made: false }, { made: true }]);
  });

  it('takes a plate made by hand with the bed’s name and parts, and leaves one with others', async () => {
    const five = await plate('cat wand ×5', { [handle]: 5, [clip]: 15 });
    const [project] = await beds.fill(input({ counts: [5] }));
    expect(project?.beds).toMatchObject([{ plateId: five.id, made: false }]);
    await plate('Cat wand ×10', { [handle]: 10 });
    const [other] = await beds.fill(input({ counts: [10] }));
    expect(other?.beds).toMatchObject([{ name: 'Cat wand ×10 – Cat Tower 0.4', made: true }]);
    await plate('Cat wand ×12 – Cat Tower 0.4', { [handle]: 12 });
    const [next] = await beds.fill(input({ counts: [12] }));
    expect(next?.beds).toMatchObject([{ name: 'Cat wand 2 ×12 – Cat Tower 0.4', made: true }]);
  });

  it('makes nothing when one project cannot be filled', async () => {
    const request = input();
    const nobody = { id: '00000000-0000-4000-8000-000000000000', name: 'Ghost' };
    request.projects.push({ name: 'Cat wand', profile: nobody, objects: set(), counts: [1] });
    await expect(beds.fill(request)).rejects.toMatchObject({ code: 'unknown_printer_profile' });
    expect(await names()).toEqual(['Cat wand']);
  });

  it('gives the beds that wait, until their file comes or they are filled again', async () => {
    await beds.fill(input({ counts: [5] }));
    const [bed] = await beds.waiting(tower.id);
    expect(bed).toMatchObject({
      fileName: 'Cat wand Cat Tower 0.4',
      name: 'Cat wand',
      count: 5,
      objects: set(),
      madeBy: whiskers,
      sourceVersionId: source.versions[0]?.id,
    });
    expect(await beds.waiting(mittens.id)).toEqual([]);
    await beds.markSent(bed?.id as string, AT);
    expect(await beds.waiting(tower.id)).toEqual([]);
    await beds.fill(input({ counts: [5] }));
    expect(await beds.waiting(tower.id)).toHaveLength(1);
  });
});
