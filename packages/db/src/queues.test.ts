import {
  type ColourRule,
  type ConditionGroup,
  type GroupChoice,
  type Queue,
  QueueRuleError,
} from '@plastic-barrel/core';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { EffectRepository } from './effects.ts';
import { LocationRepository } from './locations.ts';
import { PlateRepository } from './plates.ts';
import { QueueRepository, type RowInput } from './queues.ts';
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
let queues: QueueRepository;
let seeded: SeededCatalog;

beforeAll(async () => {
  test = await createTestDatabase();
  storage = await createTestFiles(test.db);
  queues = new QueueRepository(test.db);
  seeded = await seedCatalog(test.db, storage.files);
});

afterAll(async () => {
  await storage?.remove();
  await test?.drop();
});

beforeEach(async () => {
  await sql`delete from queue_rows`.execute(test.db);
  await sql`delete from print_runs`.execute(test.db);
  await sql`delete from queues where preset is null`.execute(test.db);
  await sql`delete from printers`.execute(test.db);
  await sql`delete from locations where not is_default`.execute(test.db);
});

async function catRoom(): Promise<string> {
  return (await new LocationRepository(test.db).default()).id;
}

async function addPrinter(name: string): Promise<string> {
  const row = await test.db
    .insertInto('printers')
    .values({ name, adapter: 'moonraker', base_url: 'http://cat.local', api_key_encrypted: '' })
    .returning('id')
    .executeTakeFirstOrThrow();
  await test.db
    .insertInto('queues')
    .values({ printer_id: row.id, preset: 'manual', position: 0, colour: 'series-3' })
    .execute();
  return row.id;
}

async function codeOf(work: Promise<unknown>): Promise<string | undefined> {
  try {
    await work;
  } catch (error) {
    if (error instanceof QueueRuleError) return error.code;
    throw error;
  }
  return undefined;
}

async function day(): Promise<string> {
  const found = (await queues.list({ kind: 'location', id: await catRoom() })).find(
    (queue) => queue.preset === 'day',
  );
  if (found === undefined) throw new Error('no Day');
  return found.id;
}

const handles = (count = 66): RowInput => ({
  plateIds: [seeded.plates.handles],
  targets: { [seeded.parts.handle]: count },
  rules: {},
});

const clips = (count = 24): RowInput => ({
  plateIds: [seeded.plates.clips],
  targets: { [seeded.parts.clipA]: count, [seeded.parts.clipB]: count },
  rules: {},
});

const mice = (): RowInput => ({
  plateIds: [seeded.plates.mice],
  targets: { [seeded.parts.mouse]: 20 },
  rules: {},
});

/** The rows of a queue as "group:plate", in the order they stand. */
async function layout(queueId: string): Promise<string[]> {
  const names: Record<string, string> = {
    [seeded.plates.handles]: 'handles',
    [seeded.plates.clips]: 'clips',
    [seeded.plates.mice]: 'mice',
  };
  return (await queues.get(queueId)).rows.map(
    (row) => `${row.group}:${row.plateIds.map((id) => names[id]).join('+')}`,
  );
}

describe('queues', () => {
  it('a new location gets Manual, Day, Night and The rest', async () => {
    const garage = await new LocationRepository(test.db).create({ name: 'Garage', timeZone: null });
    const list = await queues.list({ kind: 'location', id: garage.id });
    const kinds = (queue: Queue) =>
      queue.conditions.children.map((child) => child.type).join(' and ');
    expect(list.map((queue) => [queue.preset, kinds(queue), queue.colour])).toEqual([
      ['manual', '', 'series-3'],
      ['day', 'here', 'series-1'],
      ['night', 'away and spoolLasts', 'series-4'],
      ['rest', '', 'series-5'],
    ]);
  });

  it('a new queue takes a colour its neighbours lack, and a person changes it', async () => {
    const owner = { kind: 'location' as const, id: await catRoom() };
    const gifts = await queues.create(owner, { name: 'Gift sets' });
    expect(gifts.colour).toBe('series-2');
    const trials = await queues.create(owner, { name: 'Trial colours', colour: '#1a2b3c' });
    expect(trials.colour).toBe('#1a2b3c');
    expect((await queues.update(gifts.id, { colour: 'series-7' })).colour).toBe('series-7');
    expect((await queues.update(gifts.id, { name: 'Gifts' })).colour).toBe('series-7');
    expect(await codeOf(queues.update(gifts.id, { colour: 'teal' }))).toBe('bad_colour');
    expect(await codeOf(queues.create(owner, { name: 'Odd', colour: '#FFF' }))).toBe('bad_colour');
  });

  it('every queue starts on the player and a person moves it to another scheduler', async () => {
    const owner = { kind: 'location' as const, id: await catRoom() };
    const [manual, , night] = await queues.list(owner);
    if (manual === undefined || night === undefined) throw new Error('no queues');
    expect(manual.schedulerId).toBe('player');
    expect((await queues.setScheduler(night.id, 'longest-plate-first')).schedulerId).toBe(
      'longest-plate-first',
    );
    // Manual takes no other change, but its scheduler is a person's choice like any queue's.
    expect((await queues.setScheduler(manual.id, 'longest-plate-first')).schedulerId).toBe(
      'longest-plate-first',
    );
    expect((await queues.moveScheduler('longest-plate-first', 'player')).sort()).toEqual(
      [manual.id, night.id].sort(),
    );
    expect((await queues.get(night.id)).schedulerId).toBe('player');
  });

  it('keeps a tree of conditions whole and refuses one it cannot save (queue condition groups spec)', async () => {
    const owner = { kind: 'location' as const, id: await catRoom() };
    const barsik = '00000000-0000-4000-8000-0000000000b1';
    const murka = '00000000-0000-4000-8000-0000000000b2';
    const from = new Date('2026-12-01T08:00:00Z');
    const to = new Date('2026-12-05T20:00:00Z');
    const weekend: ConditionGroup = {
      type: 'group',
      op: 'or',
      not: false,
      children: [
        {
          type: 'group',
          op: 'and',
          not: false,
          children: [
            { type: 'days', not: false, days: [6, 7] },
            { type: 'here', not: false },
          ],
        },
        {
          type: 'group',
          op: 'and',
          not: true,
          children: [
            { type: 'window', not: false, from, to },
            { type: 'only', not: true, userIds: [murka, barsik] },
          ],
        },
      ],
    };
    const created = await queues.create(owner, { name: 'Weekend', conditions: weekend });
    expect(created.conditions).toEqual(weekend);
    expect((await queues.create(owner, { name: 'Laser mice' })).conditions).toEqual({
      type: 'group',
      op: 'and',
      not: false,
      children: [],
    });
    const plain: ConditionGroup = { ...weekend, op: 'and', children: [] };
    expect((await queues.update(created.id, { conditions: plain })).conditions).toEqual(plain);
    const window = (a: Date, b: Date): ConditionGroup => ({
      ...plain,
      children: [{ type: 'window', not: false, from: a, to: b }],
    });
    expect(await codeOf(queues.update(created.id, { conditions: window(to, from) }))).toBe(
      'bad_window',
    );
    const nobody: ConditionGroup = {
      ...plain,
      children: [{ type: 'someOf', not: false, userIds: [] }],
    };
    expect(await codeOf(queues.update(created.id, { conditions: nobody }))).toBe('bad_condition');
    const many: ConditionGroup = {
      ...plain,
      children: Array.from({ length: 50 }, () => ({ type: 'here' as const, not: false })),
    };
    expect(await codeOf(queues.create(owner, { name: 'Huge', conditions: many }))).toBe('too_many');
  });

  it('Manual cannot be renamed, given conditions, moved or deleted', async () => {
    const [manual, ...others] = await queues.list({ kind: 'location', id: await catRoom() });
    if (manual === undefined) throw new Error('no Manual');
    expect(await codeOf(queues.update(manual.id, { name: 'Mine' }))).toBe('manual_fixed');
    expect(
      await codeOf(
        queues.update(manual.id, {
          conditions: {
            type: 'group',
            op: 'and',
            not: false,
            children: [{ type: 'away', not: false }],
          },
        }),
      ),
    ).toBe('manual_fixed');
    expect(await codeOf(queues.remove(manual.id))).toBe('manual_fixed');
    const ids = others.map((queue) => queue.id);
    expect(
      await codeOf(queues.reorder({ kind: 'location', id: await catRoom() }, [manual.id, ...ids])),
    ).toBe('order_mismatch');
    const reordered = await queues.reorder(
      { kind: 'location', id: await catRoom() },
      [...ids].reverse(),
    );
    expect(reordered.map((queue) => queue.preset)).toEqual(['manual', 'rest', 'night', 'day']);
    await queues.reorder({ kind: 'location', id: await catRoom() }, ids);
  });

  it('a printer gets queues of its own and the tick "only its own queues"', async () => {
    const mittens = await addPrinter('Mittens');
    const long = await queues.create(
      { kind: 'printer', id: mittens },
      {
        name: 'Long prints',
        conditions: {
          type: 'group',
          op: 'and',
          not: false,
          children: [{ type: 'away', not: false }],
        },
      },
    );
    expect(long.position).toBe(1);
    await queues.setOwnOnly(mittens, true);
    const walk = await queues.forPrinter(mittens);
    expect(walk.ownOnly).toBe(true);
    expect(walk.locationId).toBe(await catRoom());
    expect(walk.own.map((queue) => queue.preset ?? queue.name)).toEqual(['manual', 'Long prints']);
    expect(walk.location.map((queue) => queue.preset)).toEqual(['manual', 'day', 'night', 'rest']);
  });

  it('deleting a printer takes its queues and rows with it', async () => {
    const tom = await addPrinter('Tom');
    const [manual] = await queues.list({ kind: 'printer', id: tom });
    if (manual === undefined) throw new Error('no Manual');
    await queues.addRow(manual.id, handles(), { newAt: 1 });
    await sql`delete from printers where id = ${tom}`.execute(test.db);
    const left = await sql<{ n: number }>`select count(*)::int as n from queue_rows`.execute(
      test.db,
    );
    expect(left.rows[0]?.n).toBe(0);
  });
});

describe('rows', () => {
  it('a new group between 1 and 2 pushes the old group 2 down', async () => {
    const queueId = await day();
    await queues.addRow(queueId, handles(), { newAt: 1 });
    await queues.addRow(queueId, clips(), { join: 1 });
    await queues.addRow(queueId, mice(), { newAt: 2 });
    expect(await layout(queueId)).toEqual(['1:handles', '1:clips', '2:mice']);

    await queues.placeRow((await queues.get(queueId)).rows[1]?.id ?? '', { group: { newAt: 2 } });
    expect(await layout(queueId)).toEqual(['1:handles', '2:clips', '3:mice']);
  });

  it('a row keeps the effects of its rules when a change leaves them out', async () => {
    const effects = await new EffectRepository(test.db).list();
    const matte = effects.find((effect) => effect.builtin === 'matte')?.id ?? '';
    const pink = {
      roleId: seeded.roles.handle,
      materials: ['PLA'],
      mode: 'named' as const,
      values: [seeded.colours.pink],
    };
    const rules = (rule: Omit<ColourRule, 'effects'> & { effects?: string[] | null }) => ({
      [seeded.parts.handle]: [rule],
    });
    const row = await queues.addRow(
      await day(),
      { ...handles(), rules: rules({ ...pink, effects: [matte] }) },
      { newAt: 1 },
    );
    expect(row.rules).toEqual(rules({ ...pink, effects: [matte] }));
    const grey = { ...pink, values: [seeded.colours.grey] };
    expect((await queues.updateRow(row.id, { rules: rules(grey) })).rules).toEqual(
      rules({ ...grey, effects: [matte] }),
    );
    expect(
      (await queues.updateRow(row.id, { rules: rules({ ...grey, effects: null }) })).rules,
    ).toEqual(rules({ ...grey, effects: null }));
    expect((await queues.updateRow(row.id, { rules: rules(grey) })).rules).toEqual(
      rules({ ...grey, effects: null }),
    );
    expect(
      await codeOf(queues.updateRow(row.id, { rules: rules({ ...grey, effects: ['x'] }) })),
    ).toBe('unknown_effect');
  });

  it('a row alone in its group joins a later group by its number as it stands', async () => {
    const queueId = await day();
    const first = await queues.addRow(queueId, handles(), { newAt: 1 });
    await queues.addRow(queueId, clips(), { newAt: 2 });
    await queues.addRow(queueId, mice(), { newAt: 3 });
    await queues.placeRow(first.id, { group: { join: 3 }, index: 0 });
    expect(await layout(queueId)).toEqual(['1:clips', '2:handles', '2:mice']);
  });

  it('keeps groups 1 to n when a group empties', async () => {
    const queueId = await day();
    const first = await queues.addRow(queueId, handles(), { newAt: 1 });
    await queues.addRow(queueId, clips(), { newAt: 2 });
    await queues.addRow(queueId, mice(), { newAt: 3 });
    await queues.removeRow(first.id);
    expect(await layout(queueId)).toEqual(['1:clips', '2:mice']);
  });

  it('stays gapless when two people regroup the same queue at once', async () => {
    const queueId = await day();
    const a = await queues.addRow(queueId, handles(), { newAt: 1 });
    const b = await queues.addRow(queueId, clips(), { newAt: 2 });
    await queues.addRow(queueId, mice(), { newAt: 3 });
    const choices: GroupChoice[] = [{ join: 3 }, { newAt: 1 }];
    await Promise.all([
      queues.placeRow(a.id, { group: choices[0] ?? { newAt: 1 } }),
      queues.placeRow(b.id, { group: choices[1] ?? { newAt: 1 } }),
    ]);
    const groups = [...new Set((await queues.get(queueId)).rows.map((row) => row.group))].sort();
    expect(groups).toEqual(groups.map((_, index) => index + 1));
  });

  it('moves a row to another queue', async () => {
    const queueId = await day();
    const row = await queues.addRow(queueId, handles(), { newAt: 1 });
    const night = (await queues.list({ kind: 'location', id: await catRoom() })).find(
      (queue) => queue.preset === 'night',
    );
    if (night === undefined) throw new Error('no Night');
    await queues.placeRow(row.id, { queueId: night.id, group: { newAt: 1 } });
    expect(await layout(queueId)).toEqual([]);
    expect(await layout(night.id)).toEqual(['1:handles']);
  });

  it('splits 20 of 100 handles into Manual and 30 into The rest; each piece keeps the order (11.7d)', async () => {
    const queueId = await day();
    const all = await queues.list({ kind: 'location', id: await catRoom() });
    const manual = all.find((queue) => queue.preset === 'manual');
    const rest = all.find((queue) => queue.preset === 'rest');
    if (manual === undefined || rest === undefined) throw new Error('no queues');
    const row = await queues.addRow(queueId, handles(100), { newAt: 1 });
    const handle = seeded.parts.handle;
    const now = await queues.splitRow(row.id, { [handle]: 20 }, manual.id);
    expect(now.row.targets).toEqual({ [handle]: 80 });
    expect(now.split).toMatchObject({ queueId: manual.id, targets: { [handle]: 20 } });
    const later = await queues.splitRow(row.id, { [handle]: 30 }, rest.id);
    expect(later.row.targets).toEqual({ [handle]: 50 });
    expect(later.split.plateIds).toEqual(row.plateIds);
    expect(await codeOf(queues.splitRow(row.id, { [handle]: 50 }, rest.id))).toBe('too_many');
    expect(await codeOf(queues.splitRow(row.id, { [handle]: 0 }, rest.id))).toBe('no_target');
  });

  it('refuses a row without plates, without a target or with plates of other parts', async () => {
    const queueId = await day();
    expect(await codeOf(queues.addRow(queueId, { ...handles(), plateIds: [] }, { newAt: 1 }))).toBe(
      'no_variant',
    );
    expect(await codeOf(queues.addRow(queueId, { ...handles(), targets: {} }, { newAt: 1 }))).toBe(
      'no_target',
    );
    expect(
      await codeOf(
        queues.addRow(
          queueId,
          { ...handles(), plateIds: [seeded.plates.handles, seeded.plates.mice] },
          { newAt: 1 },
        ),
      ),
    ).toBe('mixed_parts');
  });

  it('checks a row against the current version of a plate, not a newer or a deleted one', async () => {
    const queueId = await day();
    const plates = new PlateRepository(test.db);
    const plate = await plates.create({
      name: 'Wand set',
      printerProfileId: (await plates.get(seeded.plates.handles))?.printerProfileId ?? '',
      requiredTags: [],
    });
    const slots = [{ slot: 0, filamentProfileId: seeded.profiles.pla, grams: 40 }];
    const handleOnly = await plates.addVersion(plate.id, {
      yields: { [seeded.parts.handle]: 4 },
      slots,
    });
    const withClip = await plates.addVersion(plate.id, {
      yields: { [seeded.parts.handle]: 4, [seeded.parts.clipA]: 2 },
      slots,
    });
    const row = { plateIds: [plate.id], targets: { [seeded.parts.handle]: 8 }, rules: {} };
    expect(await codeOf(queues.addRow(queueId, row, { newAt: 1 }))).toBe('mixed_parts');
    await plates.choose(plate.id, handleOnly.id);
    expect(await codeOf(queues.addRow(queueId, row, { newAt: 1 }))).toBeUndefined();
    await sql`update plates set chosen_version_id = null where id = ${plate.id}`.execute(test.db);
    await plates.markDeleted(withClip.id, new Date('2026-12-16T10:00:00Z'));
    expect(await codeOf(queues.addRow(queueId, row, { newAt: 1 }))).toBeUndefined();
  });

  it('counts made and printing from the runs of the row', async () => {
    const queueId = await day();
    const row = await queues.addRow(queueId, handles(66), { newAt: 1 });
    const run = async (state: string, outcome: string | null, count: number, rejects = {}) => {
      const made = await sql<{ id: string }>`insert into print_runs
          (printer_name, source, state, outcome, yields, rejects, created_at, row_id)
        values ('Mittens', 'manager', ${state}, ${outcome}, '{}', ${JSON.stringify(rejects)},
          now(), ${row.id}) returning id`.execute(test.db);
      const id = made.rows[0]?.id ?? '';
      await sql`insert into print_run_allocations (run_id, position, order_id, part_id, count)
        values (${id}, 0, null, ${seeded.parts.handle}, ${count})`.execute(test.db);
    };
    await run('ended', 'complete', 10, { [seeded.parts.handle]: 2 });
    await run('printing', null, 10);
    await run('ended', 'cancelled', 10);
    const counted = await queues.row(row.id);
    expect(counted.progress[seeded.parts.handle]).toEqual({
      target: 66,
      made: 8,
      printing: 10,
      left: 48,
    });
    expect(counted.done).toBe(false);
  });

  it('the counter of an order with several dates says what each needs, one date says nothing', async () => {
    const order = await sql<{ id: string }>`insert into orders (name, part_id, quantity, state)
      values ('Cat wands', ${seeded.parts.handle}, 40, 'active') returning id`.execute(test.db);
    const orderId = order.rows[0]?.id ?? '';
    const queueId = await day();
    const row = await queues.addRow(queueId, { ...handles(40), orderId }, { newAt: 1 });
    const counter = async () => (await queues.row(row.id)).progress[seeded.parts.handle]?.order;
    expect(await counter()).toEqual({ needed: 40, made: 0, printing: 0, left: 40 });
    const deadline = new Date('2026-12-28T21:59:00Z');
    await sql`insert into order_dates (order_id, deadline, quantity)
      values (${orderId}, ${deadline}, 10)`.execute(test.db);
    expect(await counter()).toEqual({
      needed: 40,
      made: 0,
      printing: 0,
      left: 40,
      dates: [
        { deadline, needed: 10 },
        { deadline: null, needed: 40 },
      ],
    });
  });

  it('rows of one order in Day and Night read the same order counter, each its own share', async () => {
    const order = await sql<{ id: string }>`insert into orders (name, part_id, quantity, state)
      values ('Cat wands', ${seeded.parts.handle}, 40, 'active') returning id`.execute(test.db);
    const orderId = order.rows[0]?.id ?? '';
    await sql`insert into order_made_parts (order_id, part_id, count)
      values (${orderId}, ${seeded.parts.handle}, 22)`.execute(test.db);
    const queueId = await day();
    const uncapped = await queues.addRow(queueId, { ...handles(40), orderId }, { newAt: 1 });
    const capped = await queues.addRow(queueId, { ...handles(10), orderId }, { newAt: 2 });
    await sql`update queue_row_targets set count = null where row_id = ${uncapped.id}`.execute(
      test.db,
    );
    const counter = { needed: 40, made: 22, printing: 0, left: 18 };
    expect((await queues.row(uncapped.id)).progress[seeded.parts.handle]).toEqual({
      target: null,
      made: 0,
      printing: 0,
      left: 18,
      order: counter,
    });
    expect((await queues.row(capped.id)).progress[seeded.parts.handle]).toEqual({
      target: 10,
      made: 0,
      printing: 0,
      left: 10,
      order: counter,
    });
  });

  it('a row from an order may have no cap; a row outside orders needs its count', async () => {
    const order = await sql<{ id: string }>`insert into orders (name, part_id, quantity, state)
      values ('Cat wands', ${seeded.parts.handle}, 40, 'active') returning id`.execute(test.db);
    const orderId = order.rows[0]?.id ?? '';
    const queueId = await day();
    const uncapped = { ...handles(), targets: { [seeded.parts.handle]: null }, orderId };
    const row = await queues.addRow(queueId, uncapped, { newAt: 1 });
    expect(row.targets).toEqual({ [seeded.parts.handle]: null });
    expect(row.progress[seeded.parts.handle]?.left).toBe(40);
    const outside = { ...handles(), targets: { [seeded.parts.handle]: null } };
    expect(await codeOf(queues.addRow(queueId, outside, { newAt: 1 }))).toBe('no_target');
  });

  it('Change gives a row outside orders to an order and takes it out again (6.1d)', async () => {
    const order = await sql<{ id: string }>`insert into orders (name, part_id, quantity, state)
      values ('Cat wands', ${seeded.parts.handle}, 40, 'active') returning id`.execute(test.db);
    const orderId = order.rows[0]?.id ?? '';
    const queueId = await day();
    const row = await queues.addRow(queueId, handles(12), { newAt: 1 });
    const given = await queues.updateRow(row.id, {
      orderId,
      targets: { [seeded.parts.handle]: null },
    });
    expect(given.orderId).toBe(orderId);
    expect(given.progress[seeded.parts.handle]?.left).toBe(40);
    expect(await codeOf(queues.updateRow(row.id, { orderId: null }))).toBe('no_target');
    const taken = await queues.updateRow(row.id, {
      orderId: null,
      targets: { [seeded.parts.handle]: 6 },
    });
    expect(taken.orderId).toBeNull();
    expect(taken.progress[seeded.parts.handle]).toMatchObject({ target: 6, left: 6 });
  });

  it('removes the rows of a cancelled order and closes the gaps', async () => {
    const queueId = await day();
    const order = await sql<{ id: string }>`insert into orders (name, part_id, quantity, state)
      values ('Cat wands for the shelter', ${seeded.parts.handle}, 40, 'active') returning id`.execute(
      test.db,
    );
    const orderId = order.rows[0]?.id ?? '';
    await queues.addRow(queueId, { ...handles(), orderId }, { newAt: 1 });
    await queues.addRow(queueId, mice(), { newAt: 2 });
    expect(await queues.removeOrderRows(orderId)).toEqual([queueId]);
    expect(await layout(queueId)).toEqual(['1:mice']);
    const places = await queues.orderRows([orderId]);
    expect(places.get(orderId)).toBeUndefined();
  });
});

describe('archiving a plate that rows print', () => {
  const plates = () => new PlateRepository(test.db);

  /** A new plate of wand handles on the seeded profile, so a test may archive it. */
  async function handlePlate(name: string, perPlate: number, part = seeded.parts.handle) {
    const like = await plates().get(seeded.plates.handles);
    if (like === null) throw new Error('no handles');
    const plate = await plates().create({
      name,
      printerProfileId: like.printerProfileId,
      requiredTags: [],
    });
    await plates().addVersion(plate.id, {
      yields: { [part]: perPlate },
      slots: [{ slot: 0, filamentProfileId: seeded.profiles.pla, grams: 40 }],
      durationS: 3600,
      bedTempC: 60,
    });
    return plate.id;
  }

  const row = (plateIds: string[], count = 20): RowInput => ({
    plateIds,
    targets: { [seeded.parts.handle]: count },
    rules: {},
  });

  async function night(): Promise<string> {
    const found = (await queues.list({ kind: 'location', id: await catRoom() })).find(
      (queue) => queue.preset === 'night',
    );
    if (found === undefined) throw new Error('no Night');
    return found.id;
  }

  it('lists the rows that print a plate with their queues', async () => {
    const x8 = await handlePlate('Wand handles x8', 8);
    const dayRow = await queues.addRow(await day(), row([x8, seeded.plates.handles]), {
      newAt: 1,
    });
    const mittens = await addPrinter('Mittens');
    const [own] = await queues.list({ kind: 'printer', id: mittens });
    if (own === undefined) throw new Error('no Manual of Mittens');
    const ownRow = await queues.addRow(own.id, row([x8]), { newAt: 1 });
    await queues.addRow(await day(), mice(), { newAt: 2 });
    const found = await queues.plateRows(x8);
    expect(
      found.map((entry) => [
        entry.row.id,
        entry.queue.preset,
        entry.queue.owner.kind,
        entry.ownerName,
      ]),
    ).toEqual([
      [dayRow.id, 'day', 'location', (await new LocationRepository(test.db).default()).name],
      [ownRow.id, 'manual', 'printer', 'Mittens'],
    ]);
  });

  it('removing takes the plate out of its rows, and a row left with no plate out of its queue', async () => {
    const x8 = await handlePlate('Wand handles x8', 8);
    const dayId = await day();
    const nightId = await night();
    const kept = await queues.addRow(dayId, row([x8, seeded.plates.handles]), { newAt: 1 });
    await queues.addRow(nightId, row([x8]), { newAt: 1 });
    await queues.addRow(nightId, mice(), { newAt: 2 });
    expect((await queues.archivePlate(x8, null)).sort()).toEqual([dayId, nightId].sort());
    expect((await queues.row(kept.id)).plateIds).toEqual([seeded.plates.handles]);
    expect(await layout(nightId)).toEqual(['1:mice']);
    expect((await plates().get(x8))?.archived).toBe(true);
  });

  it("replacing puts the new plate in the old one's place, and only once in a row", async () => {
    const x8 = await handlePlate('Wand handles x8', 8);
    const x12 = await handlePlate('Wand handles x12', 12);
    const dayId = await day();
    const first = await queues.addRow(dayId, row([seeded.plates.handles, x8]), { newAt: 1 });
    const both = await queues.addRow(dayId, row([x8, x12]), { newAt: 2 });
    await queues.archivePlate(x8, x12);
    expect((await queues.row(first.id)).plateIds).toEqual([seeded.plates.handles, x12]);
    expect((await queues.row(both.id)).plateIds).toEqual([x12]);
    expect((await plates().get(x8))?.archived).toBe(true);
  });

  it('refuses a replacement that makes other parts, is archived or is the plate itself', async () => {
    const x8 = await handlePlate('Wand handles x8', 8);
    const old = await handlePlate('Wand handles x2', 2);
    await plates().update(old, { archived: true });
    const kept = await queues.addRow(await day(), row([x8]), { newAt: 1 });
    expect(await codeOf(queues.archivePlate(x8, seeded.plates.mice))).toBe('mixed_parts');
    expect(await codeOf(queues.archivePlate(x8, old))).toBe('plate_archived');
    expect(await codeOf(queues.archivePlate(x8, x8))).toBe('plate_archived');
    expect((await queues.row(kept.id)).plateIds).toEqual([x8]);
    expect((await plates().get(x8))?.archived).toBe(false);
  });

  it('refuses an archived plate in a row, but leaves one a row already has', async () => {
    const x8 = await handlePlate('Wand handles x8', 8);
    const kept = await queues.addRow(await day(), row([x8]), { newAt: 1 });
    await plates().update(x8, { archived: true });
    expect(await codeOf(queues.addRow(await day(), row([x8]), { newAt: 1 }))).toBe(
      'plate_archived',
    );
    expect(
      await codeOf(queues.updateRow(kept.id, { plateIds: [seeded.plates.handles, x8] })),
    ).toBeUndefined();
    const other = await queues.addRow(await day(), row([seeded.plates.handles]), { newAt: 1 });
    expect(
      await codeOf(queues.updateRow(other.id, { plateIds: [seeded.plates.handles, x8] })),
    ).toBe('plate_archived');
  });
});
