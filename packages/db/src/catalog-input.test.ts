import { Readable } from 'node:stream';
import {
  allocate,
  allocateRun,
  buildCatalogInput,
  decide,
  demandOf,
  FakeClock,
  type SchedulerOrder,
  type SchedulerPrinter,
  type SpoolmanFilament,
  spareSpoolsOf,
} from '@plastic-barrel/core';
import { laserMouse as laserMouseFarm } from '@plastic-barrel/core/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CatalogInputRepository } from './catalog-input.ts';
import { ColourRepository } from './colours.ts';
import { GCODE_KIND } from './files/gcode-kind.ts';
import { OrderBookStore } from './order-book-store.ts';
import { OrderRepository } from './orders.ts';
import { PartRepository } from './parts.ts';
import { PlateFileRepository } from './plate-files.ts';
import { PlateRepository } from './plates.ts';
import { QueueRepository } from './queues.ts';
import { SettingsRepository } from './settings.ts';
import { StockRepository } from './stock.ts';
import {
  createTestDatabase,
  createTestFiles,
  type SeededCatalog,
  seedCatalog,
  seedRun,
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
let stock: StockRepository;
let bodyPart: string;
let bodyRole: string;
let bodiesPlate: string;
const clock = new FakeClock(new Date('2026-11-04T10:00:00Z'));
const actor = { userId: null };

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
  const store = new OrderBookStore(test.db, { clock, filaments: async () => FILAMENTS });
  catalog = new CatalogInputRepository(test.db, storage.files);
  orders = new OrderRepository(test.db, store);
  stock = new StockRepository(test.db, store);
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
  buildCatalogInput(await catalog.snapshot(filaments), filaments, new Map());

describe('the scheduler’s catalog input', () => {
  let mice: string;
  let bodies: string;

  it('a laser mouse order with grey or black bodies and pink ears gives one demand with two role rules', async () => {
    mice = (
      await orders.create(
        {
          name: 'Laser mice',
          priority: 1,
          deadline: null,
          target: { kind: 'product', productId: seeded.products.mouse, kits: 5 },
          batchSize: 5,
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
        actor,
      )
    ).order.id;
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

  it('a plate carries its hassle level, normal until a person sets it', async () => {
    expect((await build()).plates.find((p) => p.id === bodiesPlate)?.hassle).toBe('normal');
    await plates.update(bodiesPlate, { hassle: 'calm' });
    expect((await build()).plates.find((p) => p.id === bodiesPlate)?.hassle).toBe('calm');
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

  it('Luna with a black spool on a one-slot body plate gets a start, and Tiger with a blue spool waits no_matching_colour', async () => {
    bodies = (
      await orders.create(
        {
          name: 'Mouse bodies',
          priority: 1,
          deadline: null,
          target: { kind: 'part', partId: bodyPart, count: 8 },
          batchSize: 8,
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
        actor,
      )
    ).order.id;
    const input = await build();
    const farm = laserMouseFarm();
    const queueId = (await new QueueRepository(test.db).list())[0]?.id ?? '';
    const printers = farm.printers.map(
      (p): SchedulerPrinter => ({ ...p, profileId: seeded.printerProfileId, queueIds: [queueId] }),
    );
    const scheduler = {
      ...farm,
      printers,
      queues: [
        {
          ...(farm.queues[0] as (typeof farm.queues)[number]),
          id: queueId,
          printerIds: printers.map((p) => p.id),
        },
      ],
      plates: input.plates.filter((p) => p.id === bodiesPlate),
      orders: input.orders.filter((o) => o.id === bodies),
    };
    const decisions = decide(scheduler);
    expect(decisions.find((d) => d.printerId === 'luna')).toMatchObject({
      kind: 'start',
      chosen: { plateId: bodiesPlate },
    });
    expect(decisions.find((d) => d.printerId === 'tiger')).toMatchObject({
      kind: 'wait',
      reason: 'no_matching_colour',
    });
  });

  it('the engine’s per-order counts equal the sums of the order book’s batch lines', async () => {
    const input = await build();
    const farm = laserMouseFarm();
    const luna = { ...(farm.printers[0] as SchedulerPrinter), profileId: seeded.printerProfileId };
    const plate = input.plates.find((p) => p.id === bodiesPlate);
    if (plate === undefined) throw new Error('no plate');
    const engine = allocate(
      luna,
      plate,
      { orders: input.orders, queues: [] },
      demandOf(input.orders),
      new Set(),
    );
    const book = (await catalog.snapshot(FILAMENTS)).book;
    const lines = allocateRun(
      book,
      new Map(),
      {
        yields: plate.yields,
        filaments: { [bodyPart]: { [bodyRole]: { kind: 'filaments', filamentIds: ['f-black'] } } },
      },
      engine.map((share) => ({ orderId: share.orderId, parts: share.parts })),
    );
    for (const share of engine) {
      for (const [part, count] of Object.entries(share.parts)) {
        const sum = lines
          .filter((l) => l.orderId === share.orderId && l.partId === part)
          .reduce((s, l) => s + l.count, 0);
        expect(sum).toBe(count);
      }
    }
  });

  it('hex rules resolve to nothing while Spoolman is unavailable', async () => {
    const hex = (
      await orders.create(
        {
          name: 'Hex bodies',
          priority: 1,
          deadline: null,
          target: { kind: 'part', partId: bodyPart, count: 2 },
          batchSize: 2,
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
        actor,
      )
    ).order.id;
    const known = (await build()).orders.find((o) => o.id === hex);
    expect(known?.demand[0]?.roles[0]?.accepts).toEqual([['f-black']]);
    const unknown = (await build(null)).orders.find((o) => o.id === hex);
    expect(unknown?.demand[0]?.roles[0]?.accepts).toEqual([[]]);
    await orders.cancel(hex, actor);
  });

  it('a paused order gives no demand', async () => {
    await orders.setPaused(bodies, true, actor);
    expect((await build()).orders.map((o: SchedulerOrder) => o.id)).not.toContain(bodies);
    await orders.setPaused(bodies, false, actor);
  });

  it('with stock off the demand counts no free stock', async () => {
    const settings = new SettingsRepository(test.db);
    await settings.setFarm({ stockFeature: 'off' }, clock.now());
    await seedRun(test.db, '88888888-8888-4888-8888-888888888888');
    await stock.recordGoodParts(
      {
        runId: '88888888-8888-4888-8888-888888888888',
        lines: [{ orderId: null, batchId: null, partId: bodyPart, count: 3 }],
        filaments: { [bodyPart]: { [bodyRole]: { kind: 'filaments', filamentIds: ['f-black'] } } },
      },
      actor,
    );
    const off = (await build()).orders.find((o) => o.id === bodies);
    expect(off?.demand[0]?.count).toBe(8);
    await settings.setFarm({ stockFeature: 'on' }, clock.now());
    await orders.update(bodies, {}, actor);
    const on = (await build()).orders.find((o) => o.id === bodies);
    expect(on?.demand[0]?.count).toBe(5);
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
