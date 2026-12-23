import { describe, expect, it } from 'vitest';
import type { QueueRow } from '../queues.ts';
import { at, datedRow, input, MIN, PLATES, plate, printer, queue, row } from './fixtures.ts';
import type { DecideInput, DecidePlate, DecidePrinter, StartDecision } from './model.ts';
import { decide } from './player.ts';
import { waitsTogether } from './together.ts';

/** 100 wands of 1000 are due on 28 December, the rest has no deadline. */
const MONDAY = new Date('2026-12-28T21:59:00Z');
const DATES = [
  { deadline: MONDAY, needed: 100 },
  { deadline: null, needed: 1000 },
];

const handles = (made: number, change: Partial<QueueRow> = {}) =>
  datedRow('Day', ['Wand handles x10'], 'wands', { made, dates: DATES }, change);
const clips = (made: number, printing = 0, change: Partial<QueueRow> = {}) =>
  datedRow('Day', ['Feather clips x24'], 'wands', { made, printing, dates: DATES }, change);

/** Monday lacks one plate of clips, and the queue may make no more than that. */
function cappedClips(): QueueRow {
  const base = clips(76);
  const progress = Object.fromEntries(
    Object.entries(base.progress).map(([id, part]) => [id, { ...part, target: 24, left: 24 }]),
  );
  return { ...base, progress };
}

/** At 10:00 handles are ready at 14:00, in a planned visit, and clips at 11:45, in none. */
const visit = { at: at('14:15'), opensAt: at('14:00'), latestAt: at('14:30'), printerIds: ['tom'] };

function run(
  rows: QueueRow[],
  change: {
    printers?: DecidePrinter[];
    visits?: Array<typeof visit>;
    toleranceS?: number;
    plates?: DecidePlate[];
    groupPick?: DecideInput['groupPick'];
  } = {},
): StartDecision[] {
  const { printers = [printer('Mittens')], visits = [visit], toleranceS = 30 * MIN } = change;
  const farm = input(at('10:00'), printers, [queue('Day', rows)], {
    location: { visits, toleranceS },
    orders: { wands: 'active', mice: 'active' },
    ...(change.plates === undefined ? {} : { plates: change.plates }),
  });
  const decisions = decide(
    change.groupPick === undefined ? farm : { ...farm, groupPick: change.groupPick },
  );
  return decisions.filter((one) => one.kind === 'start');
}

const plates = (starts: StartDecision[]) => starts.map((start) => start.plateId);

describe('the part an order lacks for its nearest date goes first (order dates spec)', () => {
  it('starts clips for Monday although handles land in a planned visit', () => {
    const [start] = run([handles(200), clips(0)]);
    expect(start).toMatchObject({ plateId: 'Feather clips x24', lackingBy: MONDAY });
    expect(start?.others).toEqual([
      expect.objectContaining({ plateId: 'Wand handles x10', why: 'not_for_date' }),
    ]);
    expect(start?.sentence).toBe(
      'Mittens takes Feather clips x24 from Day: the order lacks its parts for 28 December; it ends at 11:45, nearest the visit at 14:15.',
    );
  });

  it('starts what stands idle least in a queue that says so', () => {
    const [start] = run([handles(200), clips(0)], { groupPick: new Map([['Day', 'least_idle']]) });
    expect(start).toMatchObject({
      plateId: 'Wand handles x10',
      rule: 'planned_visit',
      lackingBy: null,
    });
    expect(start?.sentence).not.toContain('lacks');
  });

  it('keeps today’s choice in a queue of an outside scheduler', () => {
    const farm = input(
      at('10:00'),
      [printer('Mittens')],
      [queue('Day', [handles(200), clips(0)], { schedulerId: 'outside' })],
      { location: { visits: [visit] }, orders: { wands: 'active' } },
    );
    expect(decide(farm)).toMatchObject([{ plateId: 'Wand handles x10', lackingBy: null }]);
  });

  it('starts handles on a printer that takes nothing else', () => {
    const only = printer('Mittens', { takes: (_, plateId) => plateId.startsWith('Wand') });
    expect(run([handles(200), clips(0)], { printers: [only] })).toMatchObject([
      { plateId: 'Wand handles x10', lackingBy: null },
    ]);
  });

  it('counts what prints: with Monday’s last clips printing idle time decides', () => {
    expect(run([handles(200), clips(76, 24)])).toMatchObject([
      { plateId: 'Wand handles x10', rule: 'planned_visit', lackingBy: null },
    ]);
  });

  it('gives one printer Monday’s last clips and the next one handles, in planned visits', () => {
    const two = [printer('Mittens'), printer('Whiskers')];
    const starts = run([handles(200), clips(76)], { printers: two });
    expect(starts).toMatchObject([
      { plateId: 'Feather clips x24', lackingBy: MONDAY },
      { plateId: 'Wand handles x10', rule: 'planned_visit', withPrinterIds: ['tom'] },
    ]);
  });

  it('does the same when the printers end together', () => {
    const two = [printer('Mittens'), printer('Whiskers')];
    const quick = [...PLATES, plate('Wand handles x4', 2, { 'wand-handle': 4 })];
    const starts = run(
      [datedRow('Day', ['Wand handles x4'], 'wands', { made: 100, dates: DATES }), clips(76)],
      { printers: two, visits: [], plates: quick },
    );
    expect(starts.map((start) => [start.plateId, start.rule])).toEqual([
      ['Feather clips x24', 'common_end'],
      ['Wand handles x4', 'common_end'],
    ]);
    expect(starts.map((start) => start.lackingBy)).toEqual([MONDAY, null]);
    expect(starts[0]?.others).toEqual([
      expect.objectContaining({ plateId: 'Wand handles x4', why: 'not_for_date' }),
    ]);
  });

  it('does the same when they choose one by one', () => {
    const two = [printer('Mittens'), printer('Whiskers')];
    const starts = run([handles(200), cappedClips()], {
      printers: two,
      visits: [],
      toleranceS: 0,
    });
    expect(starts.map((start) => [start.plateId, start.rule])).toEqual([
      ['Feather clips x24', 'order'],
      ['Wand handles x10', 'order'],
    ]);
  });

  it('lets the others end together once one printer took Monday’s last clips', () => {
    const three = [
      printer('Luna'),
      printer('Mittens'),
      printer('Whiskers', { takes: (_, plateId) => plateId !== 'Wand handles x10' }),
    ];
    const six = datedRow('Day', ['Wand handles x6'], 'wands', { made: 200, dates: DATES });
    const starts = run([handles(200), six, cappedClips()], { printers: three, visits: [] });
    expect(starts.map((start) => [start.printerId, start.plateId, start.rule])).toEqual([
      ['luna', 'Feather clips x24', 'order'],
      ['mittens', 'Wand handles x6', 'common_end'],
      ['whiskers', 'Wand handles x6', 'common_end'],
    ]);
  });

  it('compares rows of other orders and of none as before', () => {
    const mice = datedRow('Day', ['Laser mouse x2'], 'mice', {
      made: 0,
      dates: [{ deadline: null, needed: 50 }],
    });
    const byHand = row('Day', ['Laser mouse x2'], 8);
    for (const other of [mice, byHand]) {
      const [start] = run([handles(200), clips(0), other]);
      expect(start).toMatchObject({ rowId: other.id, lackingBy: null });
      expect(start?.others.map((one) => [one.plateId, one.why])).toEqual([
        ['Feather clips x24', 'misses_visit'],
        ['Wand handles x10', 'not_for_date'],
      ]);
    }
  });

  it('never reaches a lower group for a date', () => {
    expect(plates(run([handles(200), clips(0, 0, { group: 2 })]))).toEqual(['Wand handles x10']);
  });

  it('looks at the next dates when nothing here makes the part the nearest one lacks', () => {
    const january = new Date('2027-01-05T21:59:00Z');
    const dates = [
      { deadline: MONDAY, needed: 100 },
      { deadline: january, needed: 300 },
      { deadline: null, needed: 1000 },
    ];
    const ready = datedRow('Day', ['Wand handles x10'], 'wands', { made: 300, dates });
    const base = datedRow('Day', ['Post base'], 'wands', { made: 100, dates });
    expect(run([ready, base])).toMatchObject([{ plateId: 'Post base', lackingBy: january }]);
  });

  it('drops nothing from an order with one date', () => {
    const one = (r: QueueRow): QueueRow => ({
      ...r,
      progress: Object.fromEntries(
        Object.entries(r.progress).map(([id, part]) => {
          const { dates: _, ...order } = part.order ?? { needed: 0, made: 0, printing: 0, left: 0 };
          return [id, { ...part, order }];
        }),
      ),
    });
    const [start] = run([one(handles(200)), one(clips(0))]);
    expect(start).toMatchObject({ plateId: 'Wand handles x10', lackingBy: null });
    expect(start?.others.map((other) => other.why)).toEqual(['misses_visit']);
  });

  it('does not call the plate that stayed the only one that fits', () => {
    const [start] = run([handles(200), clips(0)], { visits: [] });
    expect(start?.sentence).toBe(
      'Mittens takes Feather clips x24 from Day: the order lacks its parts for 28 December; it ends at 11:45.',
    );
  });
});

describe('a tie between plates of one order (order dates spec)', () => {
  const same = [
    plate('Handles', 2, { 'wand-handle': 10 }),
    plate('Clips', 2, { 'feather-clip': 10 }),
  ];
  const part = (id: string, partId: string, made: number): QueueRow => {
    const order = { needed: 1000, made, printing: 0, left: 1000 - made };
    return {
      ...row('Day', [id], 1, { orderId: 'wands' }),
      targets: { [partId]: null },
      progress: { [partId]: { target: null, made: 0, printing: 0, left: 1000 - made, order } },
    };
  };

  it('goes to the part with fewer kits, before the order of rows', () => {
    for (const groupPick of [undefined, new Map([['Day', 'least_idle' as const]])]) {
      const [start] = run(
        [part('Handles', 'wand-handle', 200), part('Clips', 'feather-clip', 40)],
        {
          plates: same,
          visits: [],
          groupPick,
        },
      );
      expect(start).toMatchObject({ plateId: 'Clips', rule: 'order' });
      expect(start?.others.map((other) => other.why)).toEqual(['more_kits_made']);
      expect(start?.sentence).toBe(
        'Mittens takes Clips from Day: it ends at 12:00, the part its order has the fewest kits of.',
      );
    }
  });

  it('counts the plates this run gave out', () => {
    const starts = run([part('Handles', 'wand-handle', 45), part('Clips', 'feather-clip', 40)], {
      plates: same,
      visits: [],
      printers: [printer('Mittens'), printer('Whiskers')],
    });
    expect(plates(starts)).toEqual(['Clips', 'Handles']);
  });
});

describe('the bed while a printer waits for the others', () => {
  it('stays at the coolest plate, since another printer may take the date’s last one', () => {
    const cleared = printer('Mittens', { clearedAt: at('10:00') });
    const warm = PLATES.map((one) =>
      one.id.startsWith('Wand handles') ? { ...one, bedTempC: 55 } : { ...one, bedTempC: 70 },
    );
    const quick = plate('Feather clips x12', 1, { 'feather-clip': 12 }, { bedTempC: 70 });
    const few = clips(0, 0, { plateIds: ['Feather clips x12'] });
    const farm = input(at('10:00'), [cleared], [queue('Day', [handles(200), clips(0), few])], {
      location: { togetherS: 10 * MIN },
      orders: { wands: 'active' },
      plates: [...warm, quick],
      clearing: [printer('Whiskers')],
    });
    expect(waitsTogether(farm)).toMatchObject([{ together: { bedTempC: 55 } }]);
  });
});

describe('the date in the sentence', () => {
  it('is the day in the location’s time zone', () => {
    const farm = input(
      at('10:00'),
      [printer('Mittens')],
      [queue('Day', [handles(200), clips(0)])],
      {
        location: { zone: 'Pacific/Auckland' },
        orders: { wands: 'active' },
      },
    );
    expect(decide(farm)[0]?.sentence).toContain('for 29 December;');
  });
});
