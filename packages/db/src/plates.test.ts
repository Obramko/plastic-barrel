import { Readable } from 'node:stream';
import { rectangleBed } from '@plastic-barrel/core';
import { type KyselyPlugin, sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AccountRepository } from './accounts.ts';
import { CatalogRuleError } from './catalog-errors.ts';
import { ColourRepository } from './colours.ts';
import { GCODE_KIND } from './files/gcode-kind.ts';
import { PartRepository } from './parts.ts';
import { PlateFileRepository } from './plate-files.ts';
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
let parts: PartRepository;
let colours: ColourRepository;
let luna: string;
let tiger: string;
let basic: string;

beforeAll(async () => {
  test = await createTestDatabase();
  storage = await createTestFiles(test.db);
  plates = new PlateRepository(test.db);
  parts = new PartRepository(test.db, storage.files);
  colours = new ColourRepository(test.db);
  const models = new PrinterModelRepository(test.db, storage.files);
  const bed = { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 };
  const model = await models.createModel({ vendor: 'Whisker Works', name: 'Cat 220', bed });
  luna = (await models.createProfile({ modelId: model.id, name: 'Luna 0.4' })).id;
  tiger = (await models.createProfile({ modelId: model.id, name: 'Tiger 0.6' })).id;
  basic = (
    await colours.createProfile({ name: 'Cat PLA Basic', printerProfileId: luna, material: 'PLA' })
  ).id;
});

afterAll(async () => {
  await storage?.remove();
  await test?.drop();
});

async function codeOf(work: Promise<unknown>): Promise<string | undefined> {
  try {
    await work;
  } catch (error) {
    if (error instanceof CatalogRuleError) return error.code;
    throw error;
  }
  return undefined;
}

async function gcode(text: string): Promise<string> {
  return (await storage.files.put(Readable.from([Buffer.from(text)]), GCODE_KIND)).sha256;
}

describe('PlateRepository', () => {
  it('a plate without a printer profile is refused', async () => {
    expect(
      await codeOf(
        plates.create({
          name: 'Ghost plate',
          printerProfileId: '00000000-0000-4000-8000-000000000000',
          requiredTags: [],
        }),
      ),
    ).toBe('unknown_printer_profile');
  });

  it('stores versions with their map, and only one with a file is printable', async () => {
    const handle = await parts.create('Handle');
    const plate = await plates.create({
      name: 'Wand handles x4',
      printerProfileId: luna,
      requiredTags: ['small'],
    });
    const first = await plates.addVersion(plate.id, {
      yields: { [handle.id]: 4 },
      slots: [{ slot: 0, filamentProfileId: basic, grams: 42.5 }],
      durationS: 5400,
      bedTempC: 60,
    });
    expect(first).toMatchObject({
      number: 1,
      hasFile: false,
      roles: [{ partId: handle.id, roleId: handle.roles[0]?.id, slot: 0 }],
      slots: [{ slot: 0, filamentProfileId: basic, grams: 42.5, feed: 'tool' }],
    });
    const versionFiles = new PlateFileRepository(test.db, storage.files);
    await test.db.transaction().execute(async (trx) => {
      await versionFiles.attach(
        trx,
        first.id,
        'original',
        await gcode('; cat wand handles\nG28\n'),
      );
      await versionFiles.attach(
        trx,
        first.id,
        'marked',
        await gcode('; cat wand handles\nM118\nG28\n'),
      );
    });
    const read = await plates.get(plate.id);
    expect(read?.versions.map((v) => [v.number, v.hasFile, v.hasThumbnail])).toEqual([
      [1, true, false],
    ]);
    await test.db.transaction().execute(async (trx) => {
      await versionFiles.attach(
        trx,
        first.id,
        'thumbnail',
        await gcode('; a cat wand picture\nG28\n'),
      );
    });
    expect((await plates.list()).find((p) => p.id === plate.id)?.versions[0]?.hasThumbnail).toBe(
      true,
    );
    expect(read).toMatchObject({
      name: 'Wand handles x4',
      requiredTags: ['small'],
      archived: false,
    });
  });

  it('a slot keeps its feed and a version its pause changes', async () => {
    const mouse = await parts.create('Laser mouse shell');
    const plate = await plates.create({
      name: 'Laser mouse shells x8',
      printerProfileId: luna,
      requiredTags: [],
    });
    const roles = [{ partId: mouse.id, roleId: mouse.roles[0]?.id ?? '', slot: 0 }];
    const pauseChanges = [
      { toSlot: 1, share: 0.42 },
      { toSlot: 0, share: 0.77 },
    ];
    const stored = await plates.addVersion(plate.id, {
      yields: { [mouse.id]: 8 },
      slots: [
        { slot: 0, filamentProfileId: basic, grams: 12.1, feed: 'pause' },
        { slot: 1, filamentProfileId: basic, grams: 3.4, feed: 'pause' },
      ],
      roles,
      pauseChanges,
    });
    expect(stored.slots.map((slot) => slot.feed)).toEqual(['pause', 'pause']);
    expect(stored.pauseChanges).toEqual(pauseChanges);
    // A slot without a feed is fed by a tool of its own.
    const tool = await plates.addVersion(plate.id, {
      yields: { [mouse.id]: 8 },
      slots: [{ slot: 0, filamentProfileId: basic, grams: 15 }],
      roles,
    });
    expect(tool.slots[0]?.feed).toBe('tool');
    expect(tool.pauseChanges).toEqual([]);
  });

  it('says whether the code of a plate clears it, off until somebody turns it on', async () => {
    const input = { name: 'Belt wands', printerProfileId: luna, requiredTags: [] };
    const plate = await plates.create(input);
    expect(plate.clearsItself).toBe(false);
    expect((await plates.update(plate.id, { clearsItself: true })).clearsItself).toBe(true);
    expect((await plates.update(plate.id, { name: 'Belt wands 2' })).clearsItself).toBe(true);
    expect((await plates.create({ ...input, clearsItself: true })).clearsItself).toBe(true);
  });

  it('a version keeps the loop of its file', async () => {
    const mouse = await parts.create('Repeated mouse shell');
    const plate = await plates.create({
      name: 'Repeated wands',
      printerProfileId: luna,
      requiredTags: [],
    });
    const inner = [{ from: 0.8, to: 0.85 }];
    const repeat = { passes: null, from: 0.1, to: 0.9, filamentMm: 1200, inner };
    const input = {
      yields: { [mouse.id]: 8 },
      slots: [{ slot: 0, filamentProfileId: basic, grams: 15 }],
      roles: [{ partId: mouse.id, roleId: mouse.roles[0]?.id ?? '', slot: 0 }],
    };
    const looped = await plates.addVersion(plate.id, { ...input, repeat });
    expect(looped.repeat).toEqual(repeat);
    const plain = await plates.addVersion(plate.id, input);
    expect(plain.repeat).toBeNull();
  });

  it('the version keeps the nozzle temperature per slot', async () => {
    const mouse = await parts.create('Laser mouse ears');
    const plate = await plates.create({
      name: 'Laser mouse ears x8',
      printerProfileId: luna,
      requiredTags: [],
    });
    const roles = [{ partId: mouse.id, roleId: mouse.roles[0]?.id ?? '', slot: 0 }];
    const stored = await plates.addVersion(plate.id, {
      yields: { [mouse.id]: 8 },
      slots: [
        { slot: 0, filamentProfileId: basic, grams: 12.1, feed: 'pause', nozzleC: 220 },
        { slot: 1, filamentProfileId: basic, grams: 3.4, feed: 'pause', nozzleC: 230 },
      ],
      roles,
    });
    expect(stored.slots.map((slot) => slot.nozzleC)).toEqual([220, 230]);
    expect((await plates.version(stored.id))?.slots.map((slot) => slot.nozzleC)).toEqual([
      220, 230,
    ]);
    // A slot whose file did not say keeps null.
    const unknown = await plates.addVersion(plate.id, {
      yields: { [mouse.id]: 8 },
      slots: [{ slot: 0, filamentProfileId: basic, grams: 15 }],
      roles,
    });
    expect(unknown.slots[0]?.nozzleC).toBeNull();
  });

  it('the version keeps the slicer’s filament density per slot', async () => {
    const mouse = await parts.create('Laser mouse wheels');
    const plate = await plates.create({
      name: 'Laser mouse wheels x8',
      printerProfileId: luna,
      requiredTags: [],
    });
    const stored = await plates.addVersion(plate.id, {
      yields: { [mouse.id]: 8 },
      slots: [
        { slot: 0, filamentProfileId: basic, grams: 12.1, feed: 'pause', slicerDensity: 1.27 },
        { slot: 1, filamentProfileId: basic, grams: 3.4, feed: 'pause' },
      ],
      roles: [{ partId: mouse.id, roleId: mouse.roles[0]?.id ?? '', slot: 0 }],
    });
    const read = await plates.version(stored.id);
    expect(read?.slots.map((slot) => slot.slicerDensity)).toEqual([1.27, undefined]);
  });

  it('a version that leaves a colour unmapped is refused, and a mapped one copies on', async () => {
    const mouse = await parts.create('Laser mouse');
    const body = mouse.roles[0];
    if (body === undefined) throw new Error('no role');
    await parts.renameRole(mouse.id, body.id, 'body');
    const withEars = await parts.addRole(mouse.id, 'ears');
    const ears = withEars.roles[1];
    if (ears === undefined) throw new Error('no ears');
    const plate = await plates.create({
      name: 'Laser mice',
      printerProfileId: luna,
      requiredTags: [],
    });
    const slots = [
      { slot: 0, filamentProfileId: basic, grams: 20 },
      { slot: 1, filamentProfileId: basic, grams: 4 },
    ];
    expect(await codeOf(plates.addVersion(plate.id, { yields: { [mouse.id]: 2 }, slots }))).toBe(
      'role_unmapped',
    );
    const roles = [
      { partId: mouse.id, roleId: body.id, slot: 0 },
      { partId: mouse.id, roleId: ears.id, slot: 1 },
    ];
    await plates.addVersion(plate.id, { yields: { [mouse.id]: 2 }, slots, roles });
    const second = await plates.addVersion(plate.id, { yields: { [mouse.id]: 3 }, slots });
    expect(second.roles).toEqual(roles);
    expect(await codeOf(parts.removeRole(mouse.id, ears.id))).toBe('in_use');
    expect(await codeOf(parts.delete(mouse.id))).toBe('in_use');
  });

  it('a slot with a profile of another printer profile is refused foreign_profile', async () => {
    const clip = await parts.create('Feather clip A');
    const plate = await plates.create({ name: 'Clips', printerProfileId: tiger, requiredTags: [] });
    expect(
      await codeOf(
        plates.addVersion(plate.id, {
          yields: { [clip.id]: 6 },
          slots: [{ slot: 0, filamentProfileId: basic, grams: 10 }],
        }),
      ),
    ).toBe('foreign_profile');
  });

  it('the plate read says which versions leave a new colour unmapped', async () => {
    const ball = await parts.create('Bell ball');
    const plate = await plates.create({
      name: 'Bell balls',
      printerProfileId: luna,
      requiredTags: [],
    });
    await plates.addVersion(plate.id, {
      yields: { [ball.id]: 8 },
      slots: [{ slot: 0, filamentProfileId: basic, grams: 15 }],
    });
    const named = await parts.renameRole(ball.id, ball.roles[0]?.id ?? '', 'shell');
    const withBell = await parts.addRole(named.id, 'bell');
    const read = await plates.get(plate.id);
    expect(read?.versions[0]?.unmapped).toEqual([
      { partId: ball.id, roleId: withBell.roles[1]?.id },
    ]);
  });

  it('a version names who sent the file it was made from, once, or nobody', async () => {
    const accounts = new AccountRepository(test.db, () => []);
    const ginger = await accounts.createUser('ginger', 'hash', []);
    const part = await parts.create('Laser mouse shell');
    const plate = await plates.create({
      name: 'Laser mice',
      printerProfileId: luna,
      requiredTags: [],
    });
    const version = (n: number) =>
      plates.addVersion(plate.id, {
        yields: { [part.id]: n },
        slots: [{ slot: 0, filamentProfileId: basic, grams: 10 }],
      });
    const sent = await version(1);
    const anonymous = await version(2);
    const byHand = await version(3);
    const upload = (versionId: string, sentBy: string | null, sha: string) =>
      sql`insert into plate_uploads
        (original_name, source, sha256, analysis, proposal, reasons, state, version_id, sent_by)
        values ('Laser mice.gcode', 'slicer', ${sha}, '{}', '{}', '{}', 'confirmed', ${versionId},
          ${sentBy})`.execute(test.db);
    await upload(sent.id, ginger.id, 'a'.repeat(64));
    await upload(sent.id, null, 'b'.repeat(64));
    await upload(anonymous.id, null, 'c'.repeat(64));

    const read = await plates.get(plate.id);
    expect(read?.versions.map((v) => [v.id, v.sentByName])).toEqual([
      [sent.id, 'ginger'],
      [anonymous.id, null],
      [byHand.id, null],
    ]);
  });

  it('lists plates in the same number of queries however many there are', async () => {
    const seen = { queries: 0 };
    const counting: KyselyPlugin = {
      transformQuery: ({ node }) => {
        seen.queries += 1;
        return node;
      },
      transformResult: async ({ result }) => result,
    };
    const counted = new PlateRepository(test.db.withPlugin(counting));
    const addPlate = async (name: string) => {
      const part = await parts.create(`${name} part`);
      const plate = await plates.create({ name, printerProfileId: luna, requiredTags: [] });
      await plates.addVersion(plate.id, {
        yields: { [part.id]: 2 },
        slots: [{ slot: 0, filamentProfileId: basic, grams: 10 }],
        durationS: 600,
        bedTempC: 60,
      });
    };
    await addPlate('Scratching post A');
    await counted.list();
    const before = seen.queries;
    seen.queries = 0;
    for (const name of ['Scratching post B', 'Scratching post C', 'Scratching post D']) {
      await addPlate(name);
    }
    const listed = await counted.list();
    expect(seen.queries).toBe(before);
    expect(listed).toEqual(await Promise.all(listed.map(async (p) => plates.get(p.id))));
  });

  it('renames, tags, archives, lists and deletes a plate without versions', async () => {
    const plate = await plates.create({
      name: 'Scratching post',
      printerProfileId: luna,
      requiredTags: [],
    });
    const changed = await plates.update(plate.id, {
      name: 'Scratching post base',
      requiredTags: ['large'],
      archived: true,
    });
    expect(changed).toMatchObject({
      name: 'Scratching post base',
      requiredTags: ['large'],
      archived: true,
    });
    expect((await plates.list({ archived: true })).map((p) => p.id)).toContain(plate.id);
    expect((await plates.list({ archived: false })).map((p) => p.id)).not.toContain(plate.id);
    await plates.delete(plate.id);
    expect(await plates.get(plate.id)).toBeNull();
    const used = (await plates.list()).find((p) => p.name === 'Wand handles x4');
    expect(await codeOf(plates.delete(used?.id ?? ''))).toBe('in_use');
  });

  it('a service plate is made once, keeps versions with no yields and refuses a part', async () => {
    const handle = await parts.create('Cleaning pass handle');
    const normal = await plates.create({
      name: 'Normal plate',
      printerProfileId: luna,
      requiredTags: [],
    });
    expect(normal.service).toBe(false);
    const service = await plates.create({
      name: 'Aardvark bed cleaning',
      printerProfileId: luna,
      requiredTags: [],
      service: true,
    });
    expect(service.service).toBe(true);
    expect((await plates.get(service.id))?.service).toBe(true);
    expect(await plates.update(service.id, { name: 'Bed cleaning' })).toMatchObject({
      service: true,
    });

    const version = await plates.addVersion(service.id, {
      yields: {},
      slots: [{ slot: 0, filamentProfileId: basic, grams: 2 }],
      durationS: 600,
      bedTempC: 60,
    });
    expect(version).toMatchObject({ number: 1, yields: {}, roles: [] });
    const { rows } = await sql<{ count: string }>`
      select count(*) from plate_version_parts where version_id = ${version.id}`.execute(test.db);
    expect(rows[0]?.count).toBe('0');

    expect(
      await codeOf(
        plates.addVersion(service.id, {
          yields: { [handle.id]: 1 },
          slots: [{ slot: 0, filamentProfileId: basic, grams: 2 }],
        }),
      ),
    ).toBe('service_yields');
    expect(
      await codeOf(
        plates.addVersion(normal.id, {
          yields: {},
          slots: [{ slot: 0, filamentProfileId: basic, grams: 2 }],
        }),
      ),
    ).toBe('no_yields');
  });

  it('changing the printer profile moves every slot to the profile of the same name and creates a missing one without links', async () => {
    const clip = await parts.create('Feather clip B');
    const petg = await colours.createProfile({
      name: 'Cat PETG',
      printerProfileId: luna,
      material: 'PETG',
    });
    await colours.linkProfile(petg.id, ['7']);
    const plate = await plates.create({
      name: 'Clips B',
      printerProfileId: luna,
      requiredTags: ['small'],
    });
    await plates.addVersion(plate.id, {
      yields: { [clip.id]: 6 },
      slots: [{ slot: 0, filamentProfileId: petg.id, grams: 10 }],
    });
    const moved = await plates.changePrinterProfile(plate.id, tiger);
    expect(moved).toMatchObject({ printerProfileId: tiger, requiredTags: ['small'] });
    const onTiger = await colours.listProfiles({ printerProfileId: tiger });
    const created = onTiger.find((p) => p.name === 'Cat PETG');
    expect(created).toMatchObject({ material: 'PETG', filamentIds: [] });
    expect(moved.versions[0]?.slots[0]?.filamentProfileId).toBe(created?.id);
    expect((await colours.getProfile(petg.id))?.filamentIds).toEqual(['7']);
  });

  it('changing the printer profile keeps the links of a profile that already exists', async () => {
    const clip = await parts.create('Feather clip C');
    const existing = await colours.createProfile({
      name: 'Cat PLA Basic',
      printerProfileId: tiger,
      material: 'PLA',
    });
    await colours.linkProfile(existing.id, ['1', '2']);
    const plate = await plates.create({
      name: 'Clips C',
      printerProfileId: luna,
      requiredTags: [],
    });
    await plates.addVersion(plate.id, {
      yields: { [clip.id]: 6 },
      slots: [{ slot: 0, filamentProfileId: basic, grams: 10 }],
    });
    const moved = await plates.changePrinterProfile(plate.id, tiger);
    expect(moved.versions[0]?.slots[0]?.filamentProfileId).toBe(existing.id);
    expect((await colours.getProfile(existing.id))?.filamentIds).toEqual(['1', '2']);
  });

  it('a same-named profile of another material refuses the change', async () => {
    const clip = await parts.create('Feather clip D');
    const silk = await colours.createProfile({
      name: 'Cat Silk',
      printerProfileId: luna,
      material: 'PLA',
    });
    await colours.createProfile({ name: 'Cat Silk', printerProfileId: tiger, material: 'PETG' });
    const plate = await plates.create({
      name: 'Clips D',
      printerProfileId: luna,
      requiredTags: [],
    });
    await plates.addVersion(plate.id, {
      yields: { [clip.id]: 6 },
      slots: [{ slot: 0, filamentProfileId: silk.id, grams: 10 }],
    });
    expect(await codeOf(plates.changePrinterProfile(plate.id, tiger))).toBe('material_mismatch');
    expect((await plates.get(plate.id))?.printerProfileId).toBe(luna);
  });
});

describe('current and deleted versions', () => {
  async function wandWithVersions(name: string, count: number) {
    const handle = await parts.create(`Handle of ${name}`);
    const plate = await plates.create({ name, printerProfileId: luna, requiredTags: [] });
    const versions = [];
    for (let i = 0; i < count; i++) {
      versions.push(
        await plates.addVersion(plate.id, {
          yields: { [handle.id]: 4 },
          slots: [{ slot: 0, filamentProfileId: basic, grams: 40 }],
          durationS: 3600,
          bedTempC: 60,
        }),
      );
    }
    return { plate, handle, ids: versions.map((version) => version.id) };
  }

  it('remembers the version a person chose', async () => {
    const { plate, ids } = await wandWithVersions('Wand handles C1', 2);
    expect((await plates.get(plate.id))?.chosenVersionId).toBeNull();
    const chosen = await plates.choose(plate.id, ids[0] ?? '');
    expect(chosen.chosenVersionId).toBe(ids[0]);
    expect((await plates.list()).find((p) => p.id === plate.id)?.chosenVersionId).toBe(ids[0]);
  });

  it('refuses a version of another plate and a deleted one', async () => {
    const one = await wandWithVersions('Wand handles C2', 2);
    const other = await wandWithVersions('Wand handles C3', 1);
    expect(await codeOf(plates.choose(one.plate.id, other.ids[0] ?? ''))).toBe('not_found');
    await plates.markDeleted(one.ids[0] ?? '', new Date('2026-12-16T10:00:00Z'));
    expect(await codeOf(plates.choose(one.plate.id, one.ids[0] ?? ''))).toBe('not_found');
  });

  it('a deleted version leaves the plate but is still found by its id', async () => {
    const { plate, ids } = await wandWithVersions('Wand handles C4', 2);
    const at = new Date('2026-12-16T10:00:00Z');
    await plates.markDeleted(ids[1] ?? '', at);
    expect((await plates.get(plate.id))?.versions.map((v) => v.number)).toEqual([1]);
    expect(
      (await plates.list()).find((p) => p.id === plate.id)?.versions.map((v) => v.number),
    ).toEqual([1]);
    const found = await plates.version(ids[1] ?? '');
    expect([found?.number, found?.deletedAt]).toEqual([2, at]);
    expect((await plates.version(ids[0] ?? ''))?.deletedAt).toBeNull();
  });

  it('deleting the chosen version empties the choice', async () => {
    const { plate, ids } = await wandWithVersions('Wand handles C5', 2);
    await plates.choose(plate.id, ids[0] ?? '');
    await plates.markDeleted(ids[0] ?? '', new Date('2026-12-16T10:00:00Z'));
    expect((await plates.get(plate.id))?.chosenVersionId).toBeNull();
  });

  it('numbers never repeat after a deletion', async () => {
    const { plate, handle, ids } = await wandWithVersions('Wand handles C6', 2);
    await plates.markDeleted(ids[1] ?? '', new Date('2026-12-16T10:00:00Z'));
    const next = await plates.addVersion(plate.id, {
      yields: { [handle.id]: 4 },
      slots: [{ slot: 0, filamentProfileId: basic, grams: 40 }],
    });
    expect(next.number).toBe(3);
  });

  it('a new version that can print empties the choice; one without a print time keeps it', async () => {
    const { plate, handle, ids } = await wandWithVersions('Wand handles C7', 2);
    await plates.choose(plate.id, ids[0] ?? '');
    const slots = [{ slot: 0, filamentProfileId: basic, grams: 40 }];
    await plates.addVersion(plate.id, { yields: { [handle.id]: 4 }, slots, bedTempC: 60 });
    expect((await plates.get(plate.id))?.chosenVersionId).toBe(ids[0]);
    await plates.addVersion(plate.id, {
      yields: { [handle.id]: 4 },
      slots,
      durationS: 3600,
      bedTempC: 60,
    });
    expect((await plates.get(plate.id))?.chosenVersionId).toBeNull();
  });
});
