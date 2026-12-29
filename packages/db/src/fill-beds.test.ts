import { Readable } from 'node:stream';
import { rectangleBed } from '@plastic-barrel/core';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AccountRepository } from './accounts.ts';
import { ColourRepository } from './colours.ts';
import { PROJECT_KIND } from './files/project-kind.ts';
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
  beds = new FillBedRepository(test.db, plates, storage.files);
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

  it('knows the same beds when their objects are called something else', async () => {
    const [first] = await beds.fill(input({ counts: [1, 5] }));
    const objects = set().map((object) => ({
      ...object,
      name: `Fluffy ${object.name}`,
      source: object.name,
    }));
    const [again] = await beds.fill(input({ counts: [1, 5], objects }));
    expect(again?.name).toBe(first?.name);
    expect(again?.beds.map(({ plateId, made }) => [plateId, made])).toEqual(
      first?.beds.map(({ plateId }) => [plateId, false]),
    );
    expect(again?.beds[0]?.plateId).toBe(source.id);
    expect((await beds.waiting(tower.id))[0]?.objects).toEqual(objects);
    expect(await beds.aliases()).toEqual([
      { name: 'Fluffy Handle', partId: handle },
      { name: 'Handle', partId: handle },
      { name: 'Fluffy Clip.stl', partId: clip },
      { name: 'Clip.stl', partId: clip },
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

  it('gives a bed laid out again the empty plate it has under another name', async () => {
    const [old] = await beds.fill(input({ counts: [5] }));
    const five = old?.beds[0]?.plateId;
    const [renamed] = await beds.fill(input({ name: 'Handle + Clip', counts: [5] }));
    expect(renamed).toMatchObject({
      name: 'Handle + Clip',
      fileName: 'Handle + Clip Cat Tower 0.4',
    });
    expect(renamed?.beds).toMatchObject([{ plateId: five, made: false }]);
    // Another plate may have other parts under the same object names.
    const other = await plate('Laser mouse', { [handle]: 1, [clip]: 3 });
    const request = input({ name: 'Mouse', counts: [5] });
    request.source = {
      ...request.source,
      plateId: other.id,
      versionId: other.versions[0]?.id as string,
    };
    expect((await beds.fill(request))[0]?.beds).toMatchObject([{ made: true }]);
  });

  describe('the project of a bed', () => {
    const project = (text: string) =>
      storage.files.put(Readable.from([Buffer.from(`PK\x03\x04${text}`)]), PROJECT_KIND);
    const uses = async (sha256: string) =>
      (
        await test.db
          .selectFrom('file_usage')
          .select(['consumer', 'role'])
          .where('sha256', '=', sha256)
          .execute()
      ).length;

    it('stays with the plates that wait, and says what goes on their beds', async () => {
      const [filled] = await beds.fill(input({ counts: [1, 5, 10] }));
      const [own, five, ten] = filled?.beds ?? [];
      const waits = {
        fileName: 'Cat wand Cat Tower 0.4',
        count: 5,
        objects: set(),
        source: { plateId: source.id, plateName: 'Cat wand' },
        project: null,
      };
      expect(await beds.ofPlate(five?.plateId as string)).toMatchObject(waits);
      const file = await project('three beds');
      const kept = await beds.keep(
        [own, five, ten].map((bed) => bed?.id as string),
        file.sha256,
      );
      // The source plate has a version, whose project it is.
      expect(kept).toEqual([five?.plateId, ten?.plateId]);
      expect(await beds.ofPlate(source.id)).toBeNull();
      expect(await beds.ofPlate(five?.plateId as string)).toMatchObject({
        ...waits,
        project: { sha256: file.sha256, plate: 2, plates: 3 },
      });
      expect(await uses(file.sha256)).toBe(2);
    });

    it('gives way to a newer one', async () => {
      const [filled] = await beds.fill(input({ counts: [5] }));
      const bed = filled?.beds[0];
      const [first, second] = [await project('first'), await project('second')];
      await beds.keep([bed?.id as string], first.sha256);
      await beds.keep([bed?.id as string], second.sha256);
      expect((await beds.ofPlate(bed?.plateId as string))?.project?.sha256).toBe(second.sha256);
      expect([await uses(first.sha256), await uses(second.sha256)]).toEqual([0, 1]);
    });

    it('goes with the plate, or once the plate has a version', async () => {
      const [filled] = await beds.fill(input({ counts: [5, 10] }));
      const [five, ten] = filled?.beds ?? [];
      const file = await project('gone');
      await beds.keep([five?.id as string, ten?.id as string], file.sha256);
      await plates.delete(five?.plateId as string);
      expect(await uses(file.sha256)).toBe(1);
      const released = await test.db
        .transaction()
        .execute((trx) => beds.release(trx, ten?.plateId as string));
      expect(released).toEqual([file.sha256]);
      expect(await uses(file.sha256)).toBe(0);
      expect((await beds.ofPlate(ten?.plateId as string))?.project).toBeNull();
    });
  });
});
