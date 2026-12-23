import { playerFixtures as cats } from '@plastic-barrel/core/testing';
import { Value } from 'typebox/value';
import { describe, expect, it } from 'vitest';
import type { PlayerSnapshot } from './player-input.ts';
import { RequestInputSchema, requestInputOut } from './scheduler-request-input.ts';

const posts = cats.row('Night', ['Post base'], 1);
const mice = cats.row('Night', ['Laser mouse x4'], 8, { orderId: 'order-cat-cafe' });
const night = cats.queue('Night', [posts, mice], {
  ends: 'here',
  schedulerId: 'longest-plate-first',
});
const whiskers = cats.printer('Whiskers', {
  queueIds: ['Night'],
  walked: [{ queueId: 'Manual', why: 'empty' }],
  coolingS: 600,
  fits: (_from, to) => to <= cats.at('23:00'),
});
const mittens = cats.printer('Mittens');

function snapshot(): Pick<PlayerSnapshot, 'waiting' | 'facts' | 'auto'> {
  return {
    auto: [whiskers, mittens],
    waiting: new Map([['mittens', cats.at('12:30')]]),
    facts: {
      printers: new Map([
        [
          'whiskers',
          {
            placeId: 'shelf-top',
            blocks: [{ from: cats.at('23:00'), to: null }],
            spool: {
              spoolId: 'spool-7',
              filamentId: 'white-pla',
              material: 'PLA',
              colour: 'FFFFFF',
              remainingG: 420,
              spoolmanG: 455,
              correction: { printerId: 'whiskers', printerName: 'Whiskers', share: 0.035 },
            },
          },
        ],
      ]),
      takesSpool: new Map(),
      plateGrams: new Map([
        ['Post base', 310],
        ['Laser mouse x4', 95],
      ]),
    },
  };
}

describe('a decision request’s input as data (rethink spec 11.6e)', () => {
  const input = cats.input(cats.at('10:00'), [whiskers], [night], {
    orders: { 'order-cat-cafe': 'active' },
  });

  it('is plain data with every id a scheduler needs to read more', async () => {
    const out = await requestInputOut(input, snapshot());
    expect(JSON.parse(JSON.stringify(out))).toEqual(out);
    const [printer] = out.printers;
    expect(printer).toMatchObject({
      id: 'whiskers',
      locationId: cats.LOCATION,
      placeId: 'shelf-top',
      profileId: cats.TABBY,
      queueIds: ['Night'],
      walked: [{ queue: { id: 'Manual' }, why: 'empty' }],
      blocks: [{ from: cats.at('23:00').toISOString(), to: null }],
      spool: { spoolId: 'spool-7', filamentId: 'white-pla', remainingG: 420 },
      takesRowIds: [posts.id, mice.id],
    });
    expect(out.queues.map((queue) => [queue.id, queue.schedulerId])).toEqual([
      ['Night', 'longest-plate-first'],
    ]);
    expect(out.plates.find((plate) => plate.id === 'Post base')?.filamentG).toBe(310);
    expect(out.orders).toEqual([{ id: 'order-cat-cafe', state: 'active' }]);
    expect(out.locations[0]?.waiting).toEqual([
      { printerId: 'mittens', readyAt: cats.at('12:30').toISOString() },
    ]);
  });

  it('says which plates may start now and why the others may not', async () => {
    const out = await requestInputOut(input, snapshot(), {
      startRefusal: async (_printer, versionId) =>
        versionId === 'Laser mouse x4-v1' ? null : 'no_file',
    });
    expect(
      out.printers[0]?.candidates.map((one) => [one.plateId, one.refusal, one.endsAt]),
    ).toEqual([
      // 14 hours from 10:00 runs into the block at 23:00, and ends after people leave anyway.
      ['Post base', 'print_blocked', null],
      ['Laser mouse x4', null, cats.at('17:00').toISOString()],
    ]);
  });

  it('writes the people of a team in its place', async () => {
    const conditions = {
      type: 'group' as const,
      op: 'and' as const,
      not: false,
      children: [{ type: 'only' as const, not: false, userIds: ['luna'], teamIds: ['evening'] }],
    };
    const teams = [{ id: 'evening', name: 'Evening', userIds: ['barsik', 'luna'] }];
    const queues = new Map([[night.id, { ...night, conditions, teams }]]);
    const out = await requestInputOut({ ...input, queues }, snapshot());
    expect(out.queues[0]?.conditions).toEqual({
      ...conditions,
      children: [{ type: 'only', not: false, userIds: ['luna', 'barsik'] }],
    });
  });

  it('says which plates repeat themselves and how often', async () => {
    const plates = new Map(input.plates);
    const base = plates.get('Post base');
    const mouse = plates.get('Laser mouse x4');
    if (base === undefined || mouse === undefined) throw new Error('No plates');
    const loop = { from: 0.1, to: 0.9, filamentMm: null, inner: [] };
    plates.set('Post base', { ...base, repeat: { ...loop, passes: null } });
    plates.set('Laser mouse x4', { ...mouse, repeat: { ...loop, passes: 3 } });
    const out = await requestInputOut({ ...input, plates }, snapshot());
    expect(Object.fromEntries(out.plates.map((one) => [one.id, one.repeats]))).toMatchObject({
      'Post base': { passes: null },
      'Laser mouse x4': { passes: 3 },
    });
    const plain = await requestInputOut(input, snapshot());
    expect(plain.plates.map((one) => one.repeats)).toEqual(plain.plates.map(() => null));
    expect([...Value.Errors(RequestInputSchema, out)]).toEqual([]);
  });

  it('gives a plate’s print time in whole seconds, as its schema says', async () => {
    // A slicer estimate or a history median is rarely a whole number of seconds.
    const plates = new Map(input.plates);
    const base = plates.get('Post base');
    if (base === undefined) throw new Error('No Post base');
    plates.set('Post base', { ...base, printS: 3723.48 });
    const out = await requestInputOut({ ...input, plates }, snapshot());
    expect(out.plates.find((plate) => plate.id === 'Post base')?.printS).toBe(3723);
    expect([...Value.Errors(RequestInputSchema, out)]).toEqual([]);
  });

  it('leaves out the dates of an order, which only the player reads (order dates spec)', async () => {
    const dates = [
      { deadline: cats.at('21:59', 4), needed: 10 },
      { deadline: null, needed: 40 },
    ];
    const dated = cats.datedRow('Night', ['Post base'], 'order-cat-cafe', { made: 0, dates });
    const farm = cats.input(cats.at('10:00'), [whiskers], [{ ...night, rows: [dated] }], {
      orders: { 'order-cat-cafe': 'active' },
    });
    const out = await requestInputOut(farm, snapshot());
    expect(out.queues[0]?.rows[0]?.progress[cats.BASE]?.order).toEqual({
      needed: 40,
      made: 0,
      printing: 0,
      left: 40,
    });
  });
});
