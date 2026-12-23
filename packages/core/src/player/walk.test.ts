import { describe, expect, it } from 'vitest';
import type { RowLeft } from './candidates.ts';
import { at, H, input, PLATES, printer, queue, row } from './fixtures.ts';
import { queueCandidates, walkFrom } from './walk.ts';

const none: RowLeft = new Map();

describe('the farm walks a printer’s queues (rethink spec 11.6b)', () => {
  const queues = () => [
    queue('Manual', []),
    // Day keeps to plates that end while someone is here: presence ends at 18:00.
    queue('Day', [row('Day', ['Post base'], 1)], { ends: 'here' }),
    queue('Night', [row('Night', ['Laser mouse x4'], 8), row('Night', ['Post base'], 1)]),
    queue('The rest', [row('The rest', ['Feather clips x24'], 24)]),
  ];

  it('Whiskers passes Manual and a closed Day and reaches Night', () => {
    const whiskers = printer('Whiskers');
    const walk = walkFrom(whiskers, input(at('10:00'), [whiskers], queues()), none);
    expect(walk).toMatchObject({
      queueId: 'Night',
      passedOver: [
        { queueId: 'Manual', why: 'empty' },
        { queueId: 'Day', why: 'conditions' },
      ],
    });
  });

  it('walks past the queues whose scheduler gave the printer nothing', () => {
    const whiskers = printer('Whiskers');
    const walk = walkFrom(
      whiskers,
      input(at('10:00'), [whiskers], queues()),
      none,
      new Set(['Night']),
    );
    expect(walk).toMatchObject({
      queueId: 'The rest',
      passedOver: [
        { queueId: 'Manual', why: 'empty' },
        { queueId: 'Day', why: 'conditions' },
        { queueId: 'Night', why: 'declined' },
      ],
    });
  });

  it('a printer whose rows the others took gets nothing, with why', () => {
    const mittens = printer('Mittens', { queueIds: ['Night'] });
    const all = queues();
    const night = all.find((one) => one.id === 'Night');
    if (night === undefined) throw new Error('no Night');
    const taken: RowLeft = new Map(
      night.rows.map((one) => [one.id, { [Object.keys(one.targets)[0] ?? '']: 0 }]),
    );
    const walk = walkFrom(mittens, input(at('10:00'), [mittens], all), taken);
    expect(walk).toEqual({
      queueId: null,
      passedOver: [{ queueId: 'Night', why: 'taken' }],
      why: 'taken',
    });
  });

  it('gives the candidates of every group of the queue, with their group', () => {
    const whiskers = printer('Whiskers');
    const night = queue('Night', [
      row('Night', ['Laser mouse x4'], 8),
      row('Night', ['Post base'], 1, { group: 2 }),
    ]);
    const candidates = queueCandidates(
      night,
      whiskers,
      input(at('10:00'), [whiskers], [night]),
      none,
    );
    expect(candidates.map((one) => [one.plateId, one.group, one.endsAt])).toEqual([
      ['Laser mouse x4', 1, new Date(at('10:00').getTime() + 7 * H * 1000)],
      ['Post base', 2, new Date(at('10:00').getTime() + 14 * H * 1000)],
    ]);
  });
});

describe('a queue whose conditions are a tree of AND, OR and NOT (queue condition groups spec)', () => {
  // (Sat, Sun and while someone is here) or (Mon–Fri and only Murka). 24 November 2026 is a Tuesday.
  const weekend = () =>
    queue('Weekend', [row('Weekend', ['Feather clips x24'], 24)], {
      conditions: {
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
            not: false,
            children: [
              { type: 'days', not: false, days: [1, 2, 3, 4, 5] },
              { type: 'only', not: false, userIds: ['murka'] },
            ],
          },
        ],
      },
    });
  const tom = printer('Tom', { queueIds: ['Weekend', 'Day'] });
  const queues = () => [weekend(), queue('Day', [row('Day', ['Feather clips x24'], 24)])];

  it('passes Weekend over on a Tuesday evening with Barsik there, with the result of every node', () => {
    const people = [
      { userId: 'barsik', from: at('16:00'), to: at('22:00') },
      { userId: 'murka', from: at('08:00'), to: at('21:00') },
    ];
    const walk = walkFrom(tom, input(at('18:45'), [tom], queues(), { location: { people } }), none);
    expect(walk.queueId).toBe('Day');
    expect(walk.passedOver).toEqual([
      {
        queueId: 'Weekend',
        why: 'conditions',
        tried: {
          printAt: at('18:45'),
          endsAt: at('20:30'),
          readyAt: at('20:30'),
          result: {
            pass: false,
            children: [
              { pass: false, children: [{ pass: false }, { pass: false }] },
              {
                pass: false,
                children: [
                  { pass: true },
                  {
                    pass: false,
                    here: { at: at('20:30'), userIds: ['barsik', 'murka'], unnamed: false },
                  },
                ],
              },
            ],
          },
        },
      },
    ]);
  });

  it('takes Weekend on a Tuesday evening with only Murka there', () => {
    const people = [{ userId: 'murka', from: at('16:00'), to: at('22:00') }];
    const walk = walkFrom(tom, input(at('18:45'), [tom], queues(), { location: { people } }), none);
    expect(walk.queueId).toBe('Weekend');
  });

  it('takes Weekend on a Saturday morning while someone is here', () => {
    const location = {
      presence: [{ from: at('08:00', 4), to: at('18:00', 4) }],
      presenceEnd: at('18:00', 4),
      people: [{ userId: 'barsik', from: at('08:00', 4), to: at('18:00', 4) }],
    };
    const walk = walkFrom(tom, input(at('10:00', 4), [tom], queues(), { location }), none);
    expect(walk.queueId).toBe('Weekend');
  });
});

describe('the heads that do not take a plate (untracked filament per head 10.4)', () => {
  const heads = [
    { tool: 0, empty: false, spool: { material: 'PLA', colour: 'white' } },
    { tool: 1, empty: false, spool: { material: 'PLA', colour: 'orange' } },
  ];

  it('a queue passed over names every head that kept a fitting plate away', () => {
    const luna = printer('Luna', {
      queueIds: ['Day', 'Night'],
      heads,
      takes: () => false,
      misfits: (_row, plateId) => (plateId === 'Post base' ? [1] : [1, 0]),
    });
    const queues = [
      queue('Day', [
        row('Day', ['Post base'], 1),
        // Another printer's profile: its heads are not asked.
        row('Day', ['Wand handles x8 (Kitten)'], 8),
      ]),
      queue('Night', [row('Night', ['Laser mouse x4'], 8), row('Night', ['Post base'], 1)]),
    ];
    const walk = walkFrom(luna, input(at('10:00'), [luna], queues), none);
    expect(walk).toEqual({
      queueId: null,
      passedOver: [
        { queueId: 'Day', why: 'colour', misfits: [1] },
        { queueId: 'Night', why: 'colour', misfits: [0, 1] },
      ],
      why: 'colour',
    });
  });

  it('a queue closed by its conditions still names the head another plate waits for', () => {
    const luna = printer('Luna', {
      queueIds: ['Day'],
      heads,
      takes: (_row, plateId) => plateId === 'Post base',
      misfits: (_row, plateId) => (plateId === 'Post base' ? [] : [1]),
    });
    const day = queue('Day', [row('Day', ['Post base'], 1), row('Day', ['Laser mouse x4'], 8)], {
      ends: 'here',
    });
    const walk = walkFrom(luna, input(at('10:00'), [luna], [day]), none);
    expect(walk.passedOver).toMatchObject([{ queueId: 'Day', why: 'conditions', misfits: [1] }]);
  });

  it('a printer with one head has no such list', () => {
    const tom = printer('Tom', { queueIds: ['Day'], takes: () => false });
    const day = queue('Day', [row('Day', ['Post base'], 1)]);
    const walk = walkFrom(tom, input(at('10:00'), [tom], [day]), none);
    expect(walk.passedOver).toEqual([{ queueId: 'Day', why: 'colour' }]);
  });
});

describe('a printer whose file could print its plate again (repeated G-code design 5.4)', () => {
  const now = at('10:00');
  const loop = { versionId: 'Wand handles x10-v1', freeAt: at('10:02') };
  const change = { queueIds: ['Day'], startS: 600, coolingS: 1200, loop };
  const day = queue('Day', [row('Day', ['Wand handles x10', 'Wand handles x6'], 10)]);

  it('begins the next pass when this one ends, and another plate only after heating', () => {
    const whiskers = printer('Whiskers', change);
    const farm = input(now, [whiskers], [day]);
    const [first, second] = queueCandidates(day, whiskers, farm, new Map());
    expect(first).toMatchObject({ printAt: at('10:02'), readyAt: at('14:22') });
    expect(second).toMatchObject({ printAt: at('10:12') });
  });

  it('has no cooling for a plate that clears itself', () => {
    const plates = PLATES.map((plate) => ({ ...plate, clearsItself: true }));
    const whiskers = printer('Whiskers', change);
    const farm = input(now, [whiskers], [day], { plates });
    expect(queueCandidates(day, whiskers, farm, new Map())[0]).toMatchObject({
      endsAt: at('14:02'),
      readyAt: at('14:02'),
    });
  });
});
