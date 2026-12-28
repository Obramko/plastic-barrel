import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { type ColourRule, FakeClock } from '@plastic-barrel/core';
import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CatalogRuleError } from './catalog-errors.ts';
import { IMAGE_KIND } from './images.ts';
import { LocationRepository } from './locations.ts';
import { OrderRepository } from './orders.ts';
import { type MergeEffect, MergeRefused, PART_COLUMNS, PartMergeRepository } from './part-merge.ts';
import { PartRepository } from './parts.ts';
import { PauseRepository } from './pauses.ts';
import { PlateRepository } from './plates.ts';
import { type NewRun, PrintRunRepository } from './print-runs.ts';
import { PrinterRepository } from './printers.ts';
import { ProductRepository } from './products.ts';
import { ProposalRepository } from './proposals.ts';
import { QueueRepository } from './queues.ts';
import { SearchRepository } from './search.ts';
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
let parts: PartRepository;
let merges: PartMergeRepository;
let orders: OrderRepository;
let products: ProductRepository;
let queues: QueueRepository;
let runs: PrintRunRepository;
let plates: PlateRepository;
let pauses: PauseRepository;
/** The clip that stays and the one that goes, both on the cat wand and on its plate of clips. */
let kept: string;
let gone: string;
let queueId: string;
let printerId: string;
const clock = new FakeClock(new Date('2026-12-28T10:00:00Z'));

beforeEach(async () => {
  test = await createTestDatabase();
  const { db } = test;
  storage = await createTestFiles(db);
  seeded = await seedCatalog(db, storage.files);
  parts = new PartRepository(db, storage.files);
  merges = new PartMergeRepository(db, { files: storage.files, parts, clock });
  orders = new OrderRepository(db, clock);
  products = new ProductRepository(db);
  queues = new QueueRepository(db);
  runs = new PrintRunRepository(db);
  plates = new PlateRepository(db);
  pauses = new PauseRepository(db);
  kept = seeded.parts.clipA;
  gone = seeded.parts.clipB;
  const room = (await new LocationRepository(db).default()).id;
  queueId = (await queues.list({ kind: 'location', id: room }))[0]?.id as string;
  printerId = (
    await new PrinterRepository(db, randomBytes(32), storage.files).create({
      name: 'Luna',
      adapter: 'moonraker',
      baseUrl: 'http://127.0.0.1:1',
      apiKey: null,
    })
  ).id;
});

afterEach(async () => {
  await storage?.remove();
  await test?.drop();
});

const rule = (roleId: string, colour: string): ColourRule => ({
  roleId,
  materials: null,
  mode: 'named',
  values: [colour],
  effects: null,
});
const blackA = () => rule(seeded.roles.clipA, seeded.colours.black);
const blackB = () => rule(seeded.roles.clipB, seeded.colours.black);
const pinkB = () => rule(seeded.roles.clipB, seeded.colours.pink);

type Own = { margin?: { kind: 'percent' | 'count'; value: number } | null; rules?: ColourRule[] };

/** An order of cat wands, which need one of each clip. */
async function wands(name: string, kits: number, own: { kept?: Own; gone?: Own } = {}) {
  const line = (partId: string, { margin = null, rules = [] }: Own) => ({ partId, margin, rules });
  const created = await orders.create(
    {
      name,
      deadline: null,
      target: { kind: 'product', productId: seeded.products.wand, kits },
      parts: [
        ...(own.kept === undefined ? [] : [line(kept, own.kept)]),
        ...(own.gone === undefined ? [] : [line(gone, own.gone)]),
      ],
    },
    null,
  );
  return created.id;
}

const orderOf = async (id: string) => {
  const order = await orders.get(id);
  if (order === null) throw new Error('no order');
  return order;
};

const run = (change: Partial<NewRun> = {}): NewRun => ({
  printerId,
  printerName: 'Luna',
  versionId: null,
  source: 'manager',
  startedBy: null,
  path: 'clips.gcode',
  state: 'printing',
  yields: { [kept]: 6, [gone]: 6 },
  allocation: [],
  slots: [],
  overrides: { block: null, overBudget: false },
  at: clock.now(),
  ...change,
});

const merge = (from = gone, into = kept, colours?: Record<string, string>) =>
  merges.merge(into, [{ partId: from, ...(colours === undefined ? {} : { colours }) }], null);

const obstaclesOf = async (work: Promise<unknown>): Promise<MergeEffect['obstacles']> => {
  try {
    await work;
  } catch (error) {
    if (error instanceof MergeRefused) return error.obstacles;
    throw error;
  }
  return [];
};

const codeOf = async (work: Promise<unknown>): Promise<string | undefined> => {
  try {
    await work;
  } catch (error) {
    if (error instanceof CatalogRuleError) return error.code;
    throw error;
  }
  return undefined;
};

/** Puts the part that goes into every column that can name it. */
async function everywhere(): Promise<void> {
  const { db } = test;
  const older = await parts.create('Old clip');
  await merge(older.id, gone);
  const picture = await storage.files.put(Readable.from([PNG]), IMAGE_KIND);
  await parts.setPicture(gone, picture.sha256);
  const own = { kept: { rules: [blackA()] }, gone: { rules: [blackB()] } };
  const wandOrder = await wands('Ten wands', 10, own);
  const clipOrder = await orders.create(
    {
      name: 'Spare clips',
      deadline: null,
      target: { kind: 'part', partId: gone, count: 9 },
      parts: [{ partId: gone, margin: null, rules: [blackB()] }],
    },
    null,
  );
  await db
    .insertInto('order_made_parts')
    .values({ order_id: clipOrder.id, part_id: gone, count: 2 })
    .execute();
  await queues.addRow(
    queueId,
    {
      plateIds: [seeded.plates.clips],
      targets: { [kept]: 12, [gone]: 12 },
      rules: { [kept]: [blackA()], [gone]: [blackB()] },
    },
    { newAt: 1 },
  );
  const { id: versionId } = await db
    .selectFrom('plate_versions')
    .select('id')
    .where('plate_id', '=', seeded.plates.clips)
    .where('number', '=', 1)
    .executeTakeFirstOrThrow();
  await db
    .insertInto('plate_version_objects')
    .values({ version_id: versionId, position: 0, name: 'Clip B', outline: null, part_id: gone })
    .execute();
  const allocation = [{ orderId: wandOrder, partId: gone, count: 6 }];
  const ended = { outcome: 'complete' as const, at: clock.now() };
  const made = await runs.create(run({ versionId, allocation, state: 'ended', ended }));
  await runs.settle(made.id, clock.now(), { rejects: { [gone]: 1 } });
  await pauses.pause({
    kind: 'part',
    targetId: gone,
    until: null,
    byId: null,
    by: 'whiskers',
    at: clock.now(),
  });
  const objects = JSON.stringify([{ name: 'Clip B', count: 1, partId: gone }]);
  await sql`insert into fill_beds (plate_id, file_name, name, count, objects, made_at)
    values (${seeded.plates.clips}, 'Clips', 'Clips', 1, ${objects}::jsonb, now())`.execute(db);
  const proposal = JSON.stringify({ objectMap: [{ name: 'Clip B', partId: gone }] });
  await sql`insert into plate_uploads (original_name, source, sha256, analysis, proposal, reasons)
    values ('clips.gcode', 'browser', 'x', '{}', ${proposal}::jsonb, '{}')`.execute(db);
  await sql`insert into users (username, password_hash) values ('ginger', 'x')`.execute(db);
  const { rows } = await sql<{ id: string }>`select id from users`.execute(db);
  const proposals = new ProposalRepository(db);
  const said = await proposals.create(
    {
      action: 'rows.add',
      mode: 'simple',
      input: { targets: { [kept]: 4, [gone]: 5 } },
      view: { partId: gone },
      state: 'waiting',
      userId: rows[0]?.id as string,
      channel: 'telegram',
      address: '1',
      language: 'en',
      expiresAt: clock.now(),
    },
    clock.now(),
  );
  await sql`update proposals set outcome = ${JSON.stringify({ partId: gone })}::jsonb
    where id = ${said.id}`.execute(db);
}

/** The smallest PNG: one pixel. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

describe('PART_COLUMNS', () => {
  it('lists every foreign key to a part or a colour of a part', async () => {
    const { rows } = await sql<{ place: string }>`
      select rel.relname || '.' || att.attname as place from pg_constraint con
      join pg_class rel on rel.oid = con.conrelid
      join pg_attribute att on att.attrelid = con.conrelid and att.attnum = any(con.conkey)
      where con.contype = 'f' and con.confrelid in ('parts'::regclass, 'part_roles'::regclass)
      order by place`.execute(test.db);
    const places = [...new Set(rows.map(({ place }) => place))];
    expect(places, 'a new reference to a part: move it in part-merge.ts').toEqual([
      ...PART_COLUMNS.references,
    ]);
  });

  it('lists every document that speaks of parts, or the reason it is left out stands here', async () => {
    const { rows } = await sql<{ place: string }>`
      select rel.relname || '.' || att.attname as place from pg_attribute att
      join pg_class rel on rel.oid = att.attrelid and rel.relkind = 'r'
      join pg_namespace ns on ns.oid = rel.relnamespace and ns.nspname = 'public'
      where att.atttypid = 'jsonb'::regtype and not att.attisdropped
        and col_description(rel.oid, att.attnum) ~* '\\mparts?\\M|object map|ids and numbers|the card|undo'
      order by place`.execute(test.db);
    const WITHOUT_IDS = [
      // Groups of objects by their place in the project.
      'fill_jobs.request',
      // The parts of an object in the slicer's sense: names and settings.
      'plate_version_projects.object_settings',
    ];
    const known = [
      ...PART_COLUMNS.documents,
      ...PART_COLUMNS.kept,
      ...PART_COLUMNS.loose,
      ...WITHOUT_IDS,
    ];
    // The descriptions still say enough for this test to find those.
    expect(rows.map(({ place }) => place)).toEqual(
      expect.arrayContaining(PART_COLUMNS.documents as unknown as string[]),
    );
    const unknown = rows.map(({ place }) => place).filter((place) => !known.includes(place));
    expect(unknown, 'move it in part-merge.ts, or say here why not').toEqual([]);
  });

  it('leaves no trace of the part in any table', async () => {
    await everywhere();
    const { db } = test;
    const role = seeded.roles.clipB;
    const places = [
      ...PART_COLUMNS.references,
      ...PART_COLUMNS.loose,
      ...PART_COLUMNS.documents,
    ].map((place) => place.split('.') as [string, string]);
    const missing: string[] = [];
    for (const [table, column] of places) {
      const { rows } = await sql`select 1 from ${sql.table(table)}
        where ${sql.ref(column)}::text like ${`%${gone}%`}
          or ${sql.ref(column)}::text = ${role}`.execute(db);
      if (rows.length === 0) missing.push(`${table}.${column}`);
    }
    expect(missing, 'the fixture `everywhere` does not fill these').toEqual([]);

    const { effect } = await merge();

    expect(effect.obstacles).toEqual([]);
    const { rows: tables } = await sql<{ name: string }>`select relname as name from pg_class
      where relkind = 'r' and relnamespace = 'public'::regnamespace`.execute(db);
    const left: string[] = [];
    for (const { name } of tables) {
      const { rows } = await sql`select 1 from ${sql.table(name)} as t
        where t::text like ${`%${gone}%`} or t::text like ${`%${role}%`}`.execute(db);
      if (rows.length > 0) left.push(name);
    }
    // The table of merges keeps the old id so that links lead on.
    expect(left).toEqual(['part_merges']);
    expect((await parts.get(kept))?.mergedNames).toEqual(['Feather clip B', 'Old clip']);
    expect((await parts.mergedInto(gone))?.id).toBe(kept);
    const { rows: said } = await sql<{ input: unknown }>`select input from proposals`.execute(db);
    expect(said).toEqual([{ input: { targets: { [kept]: 9 } } }]);
  });
});

describe('PartMergeRepository', () => {
  it('keeps the name and the picture of the part that stays, or takes the other picture', async () => {
    const picture = await storage.files.put(Readable.from([PNG]), IMAGE_KIND);
    await parts.setPicture(gone, picture.sha256);
    const { part } = await merge();
    expect(part).toMatchObject({ id: kept, name: 'Feather clip A', imageId: picture.sha256 });
    expect(await parts.get(gone)).toBeNull();
    const { rows } = await sql`select ref_id from file_usage where consumer = 'part'`.execute(
      test.db,
    );
    expect(rows).toEqual([{ ref_id: kept }]);
  });

  it('a preview says what the merge would do and changes nothing', async () => {
    await everywhere();
    const dump = async () => {
      const { rows } = await sql`select t::text from orders t union all select t::text from parts t
        union all select t::text from bom_lines t union all select t::text from print_runs t
        order by 1`.execute(test.db);
      return rows;
    };
    const before = await dump();
    const effect = await merges.preview(kept, [{ partId: gone }]);
    expect(await dump()).toEqual(before);
    expect(effect).toEqual({
      products: [{ id: seeded.products.wand, name: 'Cat wand toy', quantity: 2 }],
      plates: [{ id: seeded.plates.clips, name: 'Feather clips' }],
      orders: [
        { id: expect.any(String), name: 'Spare clips', completes: false },
        { id: expect.any(String), name: 'Ten wands', completes: false },
      ],
      closedOrders: 0,
      rows: 1,
      queueIds: [queueId],
      prints: 1,
      running: 0,
      pauses: true,
      obstacles: [],
    });
    expect((await merge()).effect).toEqual(effect);
  });

  it('merges several parts at once, and follows a part merged before', async () => {
    const third = await parts.create('Feather clip C');
    await merges.merge(gone, [{ partId: third.id }], null);
    const fourth = await parts.create('Feather clip D');
    clock.advance(1000);
    await merges.merge(kept, [{ partId: gone }, { partId: fourth.id }], null);
    expect((await parts.mergedInto(third.id))?.id).toBe(kept);
    expect((await parts.get(kept))?.mergedNames).toEqual([
      'Feather clip B',
      'Feather clip D',
      'Feather clip C',
    ]);
  });

  it('refuses itself, a part twice, an archived part and one that is not there', async () => {
    expect(await codeOf(merge(kept, kept))).toBe('same_part');
    expect(await codeOf(merges.merge(kept, [{ partId: gone }, { partId: gone }], null))).toBe(
      'same_part',
    );
    expect(await codeOf(merges.merge(kept, [], null))).toBe('same_part');
    expect(await codeOf(merge('00000000-0000-4000-8000-000000000000'))).toBe('not_found');
    await parts.archive(gone, true);
    expect(await codeOf(merge())).toBe('archived_part');
  });

  describe('products', () => {
    it('adds up the quantities and joins the margins of a product with both', async () => {
      await merge();
      const wand = await products.get(seeded.products.wand);
      expect(wand?.lines.filter((line) => line.partId === kept)).toEqual([
        { partId: kept, quantity: 2, margin: { kind: 'percent', value: 5 } },
      ]);
      expect(wand?.lines).toHaveLength(2);
    });

    it('moves the line of a product with only the merged part', async () => {
      const ball = await products.create({
        name: 'Feather ball',
        customerId: null,
        lines: [{ partId: gone, quantity: 3, margin: { kind: 'count', value: 2 } }],
      });
      const { effect } = await merge();
      expect((await products.get(ball.id))?.lines).toEqual([
        { partId: kept, quantity: 3, margin: { kind: 'count', value: 2 } },
      ]);
      expect(effect.products.map(({ name, quantity }) => [name, quantity])).toEqual([
        ['Cat wand toy', 2],
        ['Feather ball', null],
      ]);
    });
  });

  describe('orders', () => {
    const needOf = async (id: string) =>
      (await orderOf(id)).needs.find((need) => need.partId === kept);

    it('needs as many parts as the two needed, never more', async () => {
      // 10 percent of 10 clips A is 1 spare; 5 percent of 20 is 1 too.
      const plain = await wands('Ten wands', 10);
      // 10 percent of 15 is 2; 5 percent of 30 would be 2 as well, but of 1 wand it is 1 of 2.
      const one = await wands('One wand', 1);
      const own = await wands('Own margins', 10, {
        kept: { margin: { kind: 'percent', value: 10 } },
        gone: { margin: { kind: 'count', value: 5 } },
      });
      await merge();
      expect(await needOf(plain)).toMatchObject({ required: 20, margin: 1 });
      expect((await orderOf(plain)).parts).toEqual([]);
      expect(await needOf(one)).toMatchObject({ required: 2, margin: 1 });
      expect(await needOf(own)).toMatchObject({ required: 20, margin: 6 });
      expect((await orderOf(own)).parts).toEqual([
        { partId: kept, margin: { kind: 'count', value: 6 }, rules: [] },
      ]);
    });

    it('keeps one rule where both parts had the same, and moves a rule to its colour', async () => {
      const both = await wands('Black wands', 2, {
        kept: { rules: [blackA()] },
        gone: { rules: [blackB()] },
      });
      const spare = await orders.create(
        {
          name: 'Pink clips',
          deadline: null,
          target: { kind: 'part', partId: gone, count: 4 },
          parts: [{ partId: gone, margin: null, rules: [pinkB()] }],
        },
        null,
      );
      await merge();
      expect((await orderOf(both)).parts).toEqual([
        { partId: kept, margin: null, rules: [blackA()] },
      ]);
      expect(await orderOf(spare.id)).toMatchObject({
        target: { kind: 'part', partId: kept, count: 4 },
        parts: [{ partId: kept, rules: [rule(seeded.roles.clipA, seeded.colours.pink)] }],
      });
    });

    it('is refused while an order needs the two in different colours, or one in any', async () => {
      const mixed = { kept: { rules: [blackA()] }, gone: { rules: [pinkB()] } };
      const id = await wands('Two colours', 2, mixed);
      const half = await wands('One colour', 2, { kept: { rules: [blackA()] } });
      const refused = await obstaclesOf(merge());
      expect(refused).toHaveLength(2);
      expect(refused).toEqual(
        expect.arrayContaining([
          { kind: 'order', partId: gone, orderId: id, name: 'Two colours' },
          { kind: 'order', partId: gone, orderId: half, name: 'One colour' },
        ]),
      );
      expect(await parts.get(gone)).not.toBeNull();
      expect((await merges.preview(kept, [{ partId: gone }])).obstacles).toHaveLength(2);
      await orders.cancel(id);
      await orders.cancel(half);
      expect(await obstaclesOf(merge())).toEqual([]);
      expect((await orderOf(id)).parts).toEqual([
        { partId: kept, margin: null, rules: [blackA()] },
      ]);
    });

    it('counts the parts made together, so an order may be done', async () => {
      const id = await wands('Two wands', 2, {
        kept: { margin: { kind: 'count', value: 0 } },
      });
      await test.db
        .insertInto('order_made_parts')
        .values([
          { order_id: id, part_id: seeded.parts.handle, count: 2 },
          { order_id: id, part_id: kept, count: 3 },
          { order_id: id, part_id: gone, count: 1 },
        ])
        .execute();
      const { effect } = await merge();
      expect(await orderOf(id)).toMatchObject({ state: 'done' });
      expect(await needOf(id)).toMatchObject({ made: 4 });
      expect(effect.orders).toEqual([{ id, name: 'Two wands', completes: true }]);
    });

    it('leaves no row where the hand counts of the two cancel out', async () => {
      const id = await wands('Two wands', 2);
      await test.db
        .insertInto('order_made_parts')
        .values([
          { order_id: id, part_id: kept, count: 3 },
          { order_id: id, part_id: gone, count: -3 },
        ])
        .execute();
      await merge();
      const { rows } = await sql`select 1 from order_made_parts`.execute(test.db);
      expect(rows).toEqual([]);
    });
  });

  describe('queue rows', () => {
    const add = (targets: Record<string, number | null>, rules = {}, orderId?: string) =>
      queues.addRow(
        queueId,
        {
          plateIds: [seeded.plates.clips],
          targets,
          rules,
          ...(orderId === undefined ? {} : { orderId }),
        },
        { newAt: 1 },
      );

    it('adds up targets and caps; no cap on either is no cap', async () => {
      const order = await wands('Wands', 10);
      const hand = await add({ [kept]: 6, [gone]: 12 });
      const capped = await add({ [kept]: 6, [gone]: 6 }, {}, order);
      const open = await add({ [kept]: 6, [gone]: null }, {}, order);
      await merge();
      const targets = async (id: string) => (await queues.row(id)).targets;
      expect(await targets(hand.id)).toEqual({ [kept]: 18 });
      expect(await targets(capped.id)).toEqual({ [kept]: 12 });
      expect(await targets(open.id)).toEqual({ [kept]: null });
    });

    it('is refused while a row prints the two in different colours', async () => {
      const rules = { [kept]: [blackA()], [gone]: [pinkB()] };
      const row = await add({ [kept]: 6, [gone]: 6 }, rules);
      expect(await obstaclesOf(merge())).toEqual([
        {
          kind: 'row',
          partId: gone,
          queueId,
          name: null,
          preset: 'manual',
          owner: expect.any(String),
        },
      ]);
      await queues.updateRow(row.id, { rules: { [kept]: [blackA()], [gone]: [blackB()] } });
      await merge();
      expect((await queues.row(row.id)).rules).toEqual({ [kept]: [blackA()] });
    });
  });

  describe('plates', () => {
    const versionsOf = async (id: string) => (await plates.get(id))?.versions ?? [];

    it('adds up what a version makes', async () => {
      await merge();
      expect((await versionsOf(seeded.plates.clips)).map(({ yields }) => yields)).toEqual([
        { [kept]: 12 },
        { [kept]: 16 },
      ]);
    });

    it('is refused while a version with its files prints the two from different slots', async () => {
      const { db } = test;
      const [first] = await versionsOf(seeded.plates.clips);
      const versionId = first?.id as string;
      const slot = { slot: 1, filamentProfileId: seeded.profiles.pla, grams: 5 };
      const made = await plates.addVersion(seeded.plates.clips, {
        yields: { [kept]: 6, [gone]: 6 },
        slots: [{ ...slot, slot: 0 }, slot],
        roles: [
          { partId: kept, roleId: seeded.roles.clipA, slot: 0 },
          { partId: gone, roleId: seeded.roles.clipB, slot: 1 },
        ],
      });
      // Without files it never prints again, so it stands in nobody's way.
      expect((await merges.preview(kept, [{ partId: gone }])).obstacles).toEqual([]);
      await sql`insert into plate_version_files (version_id, role, sha256)
        select ${made.id}, role, sha256 from plate_version_files
        where version_id = ${versionId} and role = 'marked'`.execute(db);
      expect(await obstaclesOf(merge())).toEqual([
        {
          kind: 'plate',
          partId: gone,
          plateId: seeded.plates.clips,
          name: 'Feather clips',
          version: made.number,
        },
      ]);
    });
  });

  describe('prints', () => {
    it('adds up yields, rejects and the lines of one order, also of a print that runs', async () => {
      const order = await wands('Wands', 10);
      const line = (partId: string, orderId: string | null, count: number) => ({
        partId,
        orderId,
        count,
      });
      const allocation = [
        line(gone, order, 4),
        line(kept, order, 5),
        line(kept, null, 1),
        line(gone, null, 2),
      ];
      const { id } = await runs.create(run({ allocation }));
      const { effect } = await merge();
      expect(effect).toMatchObject({ prints: 1, running: 1 });
      expect(await runs.get(id)).toMatchObject({
        yields: { [kept]: 12 },
        rejects: {},
        allocation: [line(kept, order, 9), line(kept, null, 3)],
      });
    });
  });

  describe('pauses', () => {
    const later = new Date('2026-12-30T10:00:00Z');
    const sooner = new Date('2026-12-29T10:00:00Z');
    const pause = (targetId: string, until: Date | null) =>
      pauses.pause({ kind: 'part', targetId, until, byId: null, by: 'mittens', at: clock.now() });

    it.each([
      ['the one of the merged part', undefined, sooner, sooner],
      ['the one that ends later', sooner, later, later],
      ['the one of the part that stays when it ends later', later, sooner, later],
      ['the one without an end', sooner, null, null],
    ])('holds %s', async (_, mine, theirs, left) => {
      if (mine !== undefined) await pause(kept, mine);
      await pause(gone, theirs);
      const { effect } = await merge();
      expect(await pauses.list()).toMatchObject([{ targetId: kept, until: left }]);
      expect(effect.pauses).toBe(mine === undefined);
    });
  });

  describe('colours', () => {
    let mouse: string;

    beforeEach(async () => {
      let part = await parts.create('Laser mouse, small');
      part = await parts.renameRole(part.id, part.roles[0]?.id as string, 'Ears');
      part = await parts.addRole(part.id, 'nose');
      mouse = part.id;
    });

    const roleIds = async (id: string) => (await parts.get(id))?.roles.map((role) => role.id) ?? [];

    async function mouseOrder(rules: ColourRule[]): Promise<string> {
      const created = await orders.create(
        {
          name: 'Small mice',
          deadline: null,
          target: { kind: 'part', partId: mouse, count: 2 },
          parts: [{ partId: mouse, margin: null, rules }],
        },
        null,
      );
      return created.id;
    }

    it('pairs by name first and the rest in order, or as the person says', async () => {
      const [ears, nose] = (await roleIds(mouse)) as [string, string];
      const order = await mouseOrder([
        rule(ears, seeded.colours.pink),
        rule(nose, seeded.colours.black),
      ]);
      const { body } = seeded.roles;
      const colours = { [ears]: body, [nose]: seeded.roles.ears };
      expect(await codeOf(merge(mouse, seeded.parts.mouse, { [ears]: body }))).toBe(
        'role_mismatch',
      );
      expect(await codeOf(merge(mouse, seeded.parts.mouse, { [ears]: body, [nose]: body }))).toBe(
        'role_mismatch',
      );
      expect(
        (await merges.preview(seeded.parts.mouse, [{ partId: mouse, colours }])).orders,
      ).toEqual([{ id: order, name: 'Small mice', completes: false }]);
      await merge(mouse, seeded.parts.mouse);
      const rules = (await orderOf(order)).parts[0]?.rules ?? [];
      expect(Object.fromEntries(rules.map(({ roleId, values }) => [roleId, values[0]]))).toEqual({
        [seeded.roles.ears]: seeded.colours.pink,
        [body]: seeded.colours.black,
      });
    });

    it('does not merge parts with a different number of colours', async () => {
      expect(await obstaclesOf(merge(mouse, kept))).toEqual([
        { kind: 'colour_count', partId: mouse },
      ]);
    });
  });

  it('finds the part that stayed by the old name', async () => {
    await parts.rename(gone, 'Whisker hook');
    await merge();
    const { hits } = await new SearchRepository(test.db).find('part', 'hook');
    expect(hits).toMatchObject([{ id: kept, name: 'Feather clip A', aside: 'Whisker hook' }]);
  });
});
