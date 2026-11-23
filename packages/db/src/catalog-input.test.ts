import { Readable } from 'node:stream';
import {
  buildCatalogInput,
  FakeClock,
  type SchedulerOrder,
  type SpoolmanFilament,
  spareSpoolsOf,
} from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CatalogInputRepository } from './catalog-input.ts';
import { ColourRepository } from './colours.ts';
import { GCODE_KIND } from './files/gcode-kind.ts';
import { OrderRepository } from './orders.ts';
import { PartRepository } from './parts.ts';
import { PlateFileRepository } from './plate-files.ts';
import { PlateRepository } from './plates.ts';
import {
  createTestDatabase,
  createTestFiles,
  type SeededCatalog,
  seedCatalog,
  type TestDatabase,
  type TestFiles,
} from './test-db.ts';

let test: TestDatabase;
let storage: TestFiles;
let seeded: SeededCatalog;
let catalog: CatalogInputRepository;
let orders: OrderRepository;
let plates: PlateRepository;
let parts: PartRepository;
let bodyPart: string;
let bodyRole: string;
let bodiesPlate: string;
const clock = new FakeClock(new Date('2026-11-04T10:00:00Z'));

const filament = (id: string, material: string, colourHex: string): SpoolmanFilament => ({
  id,
  name: id,
  vendor: null,
  material,
  colourHex,
  multiColourHexes: null,
  multiColourKind: null,
});
const FILAMENTS = [
  filament('f-black', 'PLA', '#111111'),
  filament('f-grey', 'PLA', '#888888'),
  filament('f-blue', 'PLA', '#0000ff'),
  filament('f-pink', 'PLA', '#ff88aa'),
];

/** Gives a version a sliced file and its marked copy, so it prints. */
async function markedFile(versionId: string, text: string): Promise<void> {
  const original = (await storage.files.put(Readable.from([Buffer.from(text)]), GCODE_KIND)).sha256;
  const marked = (
    await storage.files.put(Readable.from([Buffer.from(`${text}\nM118`)]), GCODE_KIND)
  ).sha256;
  const files = new PlateFileRepository(test.db, storage.files);
  await test.db.transaction().execute(async (trx) => {
    await files.attach(trx, versionId, 'original', original);
    await files.attach(trx, versionId, 'marked', marked);
  });
}

beforeAll(async () => {
  test = await createTestDatabase();
  storage = await createTestFiles(test.db);
  seeded = await seedCatalog(test.db, storage.files);
  catalog = new CatalogInputRepository(test.db, storage.files);
  orders = new OrderRepository(test.db, clock);
  plates = new PlateRepository(test.db);
  parts = new PartRepository(test.db, storage.files);
  const colours = new ColourRepository(test.db);
  const byId = new Map(FILAMENTS.map((f) => [f.id, f]));
  await colours.linkFilament('f-black', seeded.colours.black, byId);
  await colours.linkFilament('f-grey', seeded.colours.grey, byId);
  await colours.linkFilament('f-pink', seeded.colours.pink, byId);
  await colours.linkProfile(seeded.profiles.pla, ['f-black', 'f-grey', 'f-blue', 'f-pink']);
  // A part of one colour printed on its own, for one-slot plates.
  const body = await parts.create('Mouse body');
  bodyPart = body.id;
  bodyRole = body.roles[0]?.id ?? '';
  const plate = await plates.create({
    name: 'Mouse bodies x4',
    printerProfileId: seeded.printerProfileId,
    requiredTags: [],
  });
  bodiesPlate = plate.id;
  const version = await plates.addVersion(plate.id, {
    yields: { [bodyPart]: 4 },
    slots: [{ slot: 0, filamentProfileId: seeded.profiles.pla, grams: 40 }],
    durationS: 3600,
    bedTempC: 60,
  });
  await markedFile(version.id, '; bodies');
});

afterAll(async () => {
  await storage?.remove();
  await test?.drop();
});

const build = async (filaments: SpoolmanFilament[] | null = FILAMENTS) =>
  buildCatalogInput(await catalog.snapshot(), filaments);

describe('the scheduler’s catalog input', () => {
  let mice: string;
  let bodies: string;

  it('a laser mouse order with grey or black bodies and pink ears gives one demand with two role rules', async () => {
    mice = (
      await orders.create(
        {
          name: 'Laser mice',
          deadline: null,
          target: { kind: 'product', productId: seeded.products.mouse, kits: 5 },
          parts: [
            {
              partId: seeded.parts.mouse,
              margin: null,
              rules: [
                {
                  roleId: seeded.roles.body,
                  materials: ['PLA'],
                  mode: 'named',
                  values: [seeded.colours.grey, seeded.colours.black],
                  mixing: false,
                },
                {
                  roleId: seeded.roles.ears,
                  materials: ['PLA'],
                  mode: 'named',
                  values: [seeded.colours.pink],
                  mixing: false,
                },
              ],
            },
          ],
        },
        null,
      )
    ).id;
    const input = await build();
    const order = input.orders.find((o) => o.id === mice);
    expect(order?.demand).toEqual([
      {
        partId: seeded.parts.mouse,
        count: 6,
        perKit: 1,
        roles: [
          {
            roleId: seeded.roles.body,
            materials: ['PLA'],
            accepts: [['f-grey'], ['f-black']],
            mixing: false,
          },
          { roleId: seeded.roles.ears, materials: ['PLA'], accepts: [['f-pink']], mixing: false },
        ],
      },
    ]);
  });

  it('plates keep their printer profile, a slot carries its profile’s material and links', async () => {
    const input = await build();
    const mousePlate = input.plates.find((p) => p.id === seeded.plates.mice);
    expect(mousePlate).toMatchObject({
      profileId: seeded.printerProfileId,
      filamentG: 38,
      slots: [
        {
          slot: 0,
          material: 'PLA',
          compatibleFilamentIds: ['f-black', 'f-blue', 'f-grey', 'f-pink'],
        },
        { slot: 1, material: 'PLA' },
      ],
    });
  });

  it("a plate carries its version's print time from history next to the slicer's", async () => {
    const before = (await build()).plates.find((p) => p.id === bodiesPlate);
    expect(before).toMatchObject({ durationS: 3600, historyS: null });
    const versionId = before?.versionId ?? '';
    await test.db
      .insertInto('print_runs')
      .values({
        printer_id: null,
        printer_name: 'Luna',
        version_id: versionId,
        source: 'manager',
        started_by: null,
        path: 'Mouse bodies x4.gcode',
        state: 'ended',
        outcome: 'complete',
        yields: JSON.stringify({ [bodyPart]: 4 }),
        created_at: new Date('2026-11-01T10:00:00Z'),
        printed_s: 3100,
      })
      .execute();
    const after = (await build()).plates.find((p) => p.id === bodiesPlate);
    expect(after).toMatchObject({ durationS: 3600, historyS: 3100 });
  });

  it('the newest version without a file falls back to the older printable one', async () => {
    const input = await build();
    const clips = input.plates.find((p) => p.id === seeded.plates.clips);
    const read = await plates.get(seeded.plates.clips);
    expect(clips?.versionId).toBe(read?.versions[0]?.id);
  });

  it('an archived plate gives nothing, and a plate whose part gained a colour gives nothing', async () => {
    await plates.update(seeded.plates.handles, { archived: true });
    const ball = await parts.create('Bell ball');
    const bells = await plates.create({
      name: 'Bells',
      printerProfileId: seeded.printerProfileId,
      requiredTags: [],
    });
    const version = await plates.addVersion(bells.id, {
      yields: { [ball.id]: 8 },
      slots: [{ slot: 0, filamentProfileId: seeded.profiles.pla, grams: 10 }],
      durationS: 600,
      bedTempC: 60,
    });
    await markedFile(version.id, '; bells');
    expect((await build()).plates.map((p) => p.id)).toContain(bells.id);
    await parts.renameRole(ball.id, ball.roles[0]?.id ?? '', 'shell');
    await parts.addRole(ball.id, 'bell');
    const ids = (await build()).plates.map((p) => p.id);
    expect(ids).not.toContain(bells.id);
    expect(ids).not.toContain(seeded.plates.handles);
    await plates.update(seeded.plates.handles, { archived: false });
  });

  it('a mouse bodies order for grey or black bodies gives its whole count as demand', async () => {
    bodies = (
      await orders.create(
        {
          name: 'Mouse bodies',
          deadline: null,
          target: { kind: 'part', partId: bodyPart, count: 8 },
          parts: [
            {
              partId: bodyPart,
              margin: null,
              rules: [
                {
                  roleId: bodyRole,
                  materials: ['PLA'],
                  mode: 'named',
                  values: [seeded.colours.grey, seeded.colours.black],
                  mixing: false,
                },
              ],
            },
          ],
        },
        null,
      )
    ).id;
    expect((await build()).orders.find((o) => o.id === bodies)?.demand[0]?.count).toBe(8);
  });

  it('hex rules resolve to nothing while Spoolman is unavailable', async () => {
    const hex = (
      await orders.create(
        {
          name: 'Hex bodies',
          deadline: null,
          target: { kind: 'part', partId: bodyPart, count: 2 },
          parts: [
            {
              partId: bodyPart,
              margin: null,
              rules: [
                {
                  roleId: bodyRole,
                  materials: ['PLA'],
                  mode: 'hex',
                  values: ['#111111'],
                  mixing: false,
                },
              ],
            },
          ],
        },
        null,
      )
    ).id;
    const known = (await build()).orders.find((o) => o.id === hex);
    expect(known?.demand[0]?.roles[0]?.accepts).toEqual([['f-black']]);
    const unknown = (await build(null)).orders.find((o) => o.id === hex);
    expect(unknown?.demand[0]?.roles[0]?.accepts).toEqual([[]]);
    await orders.cancel(hex);
  });

  it('a paused order gives no demand', async () => {
    await orders.setPaused(bodies, true);
    expect((await build()).orders.map((o: SchedulerOrder) => o.id)).not.toContain(bodies);
    await orders.setPaused(bodies, false);
  });

  it('the parts an order made come off its demand', async () => {
    await orders.update(bodies, { made: { [bodyPart]: 3 } });
    expect((await build()).orders.find((o) => o.id === bodies)?.demand[0]?.count).toBe(5);
  });

  it('spare spools are the spools no printer has active', () => {
    const spares = spareSpoolsOf(
      [
        { id: '1', filamentId: 'f-black', remainingG: 800, usedG: 200, registeredAt: null },
        { id: '2', filamentId: 'f-grey', remainingG: 1000, usedG: 0, registeredAt: null },
      ],
      new Set(['1']),
      FILAMENTS,
    );
    expect(spares).toEqual([{ id: '2', filamentId: 'f-grey', material: 'PLA', remainingG: 1000 }]);
  });
});
