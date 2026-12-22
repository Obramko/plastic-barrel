import { describe, expect, it } from 'vitest';
import { candidatesOf, type RowLeft } from './candidates.ts';
import { at, CLIP, H, input, printer, queue, row } from './fixtures.ts';
import type { DecidePrinter } from './model.ts';

const none: RowLeft = new Map();

describe('the candidates of a ready printer (rethink spec 7.2, 6.5)', () => {
  it('Whiskers looks in its own Manual, then the location’s Manual, then its own queues, then the location’s', () => {
    const whiskers = printer('Whiskers', {
      queueIds: ['Whiskers Manual', 'Manual', 'Whiskers long', 'Day'],
    });
    const queues = [
      queue('Whiskers Manual', []),
      queue('Manual', []),
      queue('Whiskers long', [row('Whiskers long', ['Post base'], 1)]),
      queue('Day', [row('Day', ['Feather clips x24'], 24)]),
    ];
    const set = candidatesOf(whiskers, input(at('10:00'), [whiskers], queues), none);
    expect(set.queueId).toBe('Whiskers long');
    expect(set.candidates.map((c) => c.plateId)).toEqual(['Post base']);
    expect(set.passedOver).toEqual([
      { queueId: 'Whiskers Manual', why: 'empty' },
      { queueId: 'Manual', why: 'empty' },
    ]);
  });

  it('only its own queues: the walk order without the location’s queues leaves Mittens with nothing', () => {
    const mittens = printer('Mittens', { queueIds: ['Mittens Manual'] });
    const queues = [
      queue('Mittens Manual', []),
      queue('Day', [row('Day', ['Feather clips x24'], 24)]),
    ];
    const set = candidatesOf(mittens, input(at('10:00'), [mittens], queues), none);
    expect(set.candidates).toEqual([]);
    expect(set.why).toBe('empty');
  });

  it('a group with no fitting variant passes to the next group; a later queue only when every group failed', () => {
    const tom = printer('Tom', { queueIds: ['Day', 'The rest'] });
    const queues = [
      queue('Day', [
        row('Day', ['Wand handles x8 (Kitten)'], 20, { group: 1 }),
        row('Day', ['Feather clips x24'], 24, { group: 2 }),
      ]),
      queue('The rest', [row('The rest', ['Wand handles x10'], 10)]),
    ];
    const set = candidatesOf(tom, input(at('10:00'), [tom], queues), none);
    expect(set.queueId).toBe('Day');
    expect(set.group).toBe(2);
    expect(set.candidates.map((c) => c.plateId)).toEqual(['Feather clips x24']);
  });

  it('Day passes a 2.5 h plate at 10:00 and nothing at 17:30; Night then takes the 14 h plate (spec 4.6)', () => {
    const whiskers = printer('Whiskers', { queueIds: ['Day', 'Night'] });
    const queues = [
      queue('Day', [row('Day', ['Wand handles x6'], 12)], { ends: 'here' }),
      queue('Night', [row('Night', ['Post base'], 2)], { ends: 'away' }),
    ];
    const morning = candidatesOf(whiskers, input(at('10:00'), [whiskers], queues), none);
    expect(morning.queueId).toBe('Day');
    const evening = candidatesOf(
      whiskers,
      input(at('17:30'), [whiskers], queues, { location: { presenceEnd: at('18:00') } }),
      none,
    );
    expect(evening.queueId).toBe('Night');
    expect(evening.candidates[0]?.endsAt).toEqual(at('07:30', 1));
    expect(evening.passedOver).toMatchObject([{ queueId: 'Day', why: 'conditions' }]);
  });

  it('a row whose parts the printers decided before took is not a candidate', () => {
    const luna = printer('Luna', { queueIds: ['Day'] });
    const clips = row('Day', ['Feather clips x24'], 24);
    const handles = row('Day', ['Wand handles x10'], 10, { group: 2 });
    const left: RowLeft = new Map([[clips.id, { [CLIP]: 0 }]]);
    const set = candidatesOf(
      luna,
      input(at('10:00'), [luna], [queue('Day', [clips, handles])]),
      left,
    );
    expect(set.candidates.map((c) => c.rowId)).toEqual([handles.id]);
  });

  it('every row taken by printers decided before: nothing, because of them', () => {
    const luna = printer('Luna', { queueIds: ['Day'] });
    const clips = row('Day', ['Feather clips x24'], 24);
    const left: RowLeft = new Map([[clips.id, { [CLIP]: 0 }]]);
    const set = candidatesOf(luna, input(at('10:00'), [luna], [queue('Day', [clips])]), left);
    expect(set.why).toBe('taken');
  });

  it('a paused order’s rows are skipped', () => {
    const tom = printer('Tom', { queueIds: ['Day'] });
    const queues = [
      queue('Day', [
        row('Day', ['Feather clips x24'], 24, { orderId: 'shelter' }),
        row('Day', ['Wand handles x10'], 10),
      ]),
    ];
    const set = candidatesOf(
      tom,
      input(at('10:00'), [tom], queues, { orders: { shelter: 'paused' } }),
      none,
    );
    expect(set.candidates.map((c) => c.plateId)).toEqual(['Wand handles x10']);
  });

  it('“spool lasts until people come” passes a runout while someone is there and turns down one while nobody is (spec 6.1)', () => {
    const queues = [queue('Day', [row('Day', ['Wand handles x10'], 20)], { spoolLasts: true })];
    const runningOut = (from: string, to: string, day = 0) =>
      printer('Whiskers', {
        queueIds: ['Day'],
        runouts: () => [{ from: at(from, day), to: at(to, day) }],
      });
    const decide = (whiskers: DecidePrinter, now: Date) =>
      candidatesOf(whiskers, input(now, [whiskers], queues), none);

    // Started at 10:00, the spool runs out around noon: someone changes it.
    expect(decide(runningOut('12:00', '12:30'), at('10:00')).queueId).toBe('Day');
    // It may run out just after people leave at 18:00: the printer would wait all night.
    const late = decide(runningOut('17:45', '18:15'), at('14:00'));
    expect(late.queueId).toBeNull();
    expect(late.passedOver).toMatchObject([{ queueId: 'Day', why: 'conditions' }]);
    // Started at night, it runs out after people come in the morning.
    expect(decide(runningOut('09:00', '09:30', 1), at('05:00', 1)).queueId).toBe('Day');
    // With several heads every one of them must run out while people are here.
    const twoHeads = (second: [string, string]) =>
      printer('Luna', {
        queueIds: ['Day'],
        runouts: () => [
          { from: at('15:00'), to: at('15:30') },
          { from: at(second[0]), to: at(second[1]) },
        ],
      });
    expect(decide(twoHeads(['16:00', '16:30']), at('10:00')).queueId).toBe('Day');
    expect(decide(twoHeads(['22:00', '22:30']), at('10:00')).queueId).toBeNull();
    // A spool that lasts passes whoever is there.
    const lasting = printer('Whiskers', { queueIds: ['Day'], runouts: () => [] });
    expect(decide(lasting, at('17:00')).queueId).toBe('Day');
  });

  it('Mittens with white PLA gets nothing because of its spool when every row asks for black', () => {
    const mittens = printer('Mittens', { queueIds: ['Day'], takes: () => false });
    const queues = [queue('Day', [row('Day', ['Wand handles x10'], 10)])];
    const set = candidatesOf(mittens, input(at('10:00'), [mittens], queues), none);
    expect(set.candidates).toEqual([]);
    expect(set.why).toBe('colour');
    expect(set.passedOver).toEqual([{ queueId: 'Day', why: 'colour' }]);
  });

  it('a plate its print blocks do not allow is no candidate', () => {
    const tom = printer('Tom', {
      queueIds: ['Day'],
      fits: (_from, to) => to <= at('12:00'),
    });
    const queues = [queue('Day', [row('Day', ['Wand handles x10', 'Feather clips x24'], 10)])];
    const set = candidatesOf(tom, input(at('10:00'), [tom], queues), none);
    expect(set.candidates.map((c) => c.plateId)).toEqual(['Feather clips x24']);
  });

  it('the candidates are every fitting, passing variant of the first group, in row then variant order', () => {
    const whiskers = printer('Whiskers', { queueIds: ['Day'], startS: 0.25 * H, coolingS: 600 });
    const handles = row(
      'Day',
      ['Wand handles x10', 'Wand handles x8 (Kitten)', 'Wand handles x6'],
      20,
      {
        position: 1,
      },
    );
    const clips = row('Day', ['Feather clips x24'], 24, { position: 2 });
    const later = row('Day', ['Laser mouse x4'], 4, { group: 2 });
    const set = candidatesOf(
      whiskers,
      input(at('10:00'), [whiskers], [queue('Day', [clips, later, handles])]),
      none,
    );
    expect(
      set.candidates.map((c) => [c.plateId, c.rowIndex, c.variantIndex, c.endsAt, c.readyAt]),
    ).toEqual([
      ['Wand handles x10', 0, 0, at('14:15'), at('14:25')],
      ['Wand handles x6', 0, 2, at('12:45'), at('12:55')],
      ['Feather clips x24', 1, 0, at('12:00'), at('12:10')],
    ]);
    expect(set.candidates.every((c) => c.queueId === 'Day' && c.group === 1)).toBe(true);
  });

  it('a printer under a block heats at its pre-heat lead and prints when the block ends', () => {
    const luna = printer('Luna', {
      queueIds: ['Day'],
      block: { endsAt: at('07:00'), preheatS: 1200, autoStart: true, measurementsAllowed: false },
    });
    const queues = [queue('Day', [row('Day', ['Feather clips x24'], 24)])];
    const set = candidatesOf(luna, input(at('06:45'), [luna], queues), none);
    expect(set.candidates[0]?.printAt).toEqual(at('07:00'));
    expect(set.candidates[0]?.endsAt).toEqual(at('08:45'));
  });

  it('Barsik’s evening gives no plate while Murka is here at 20:30, and one when Barsik is alone (who is on shift)', () => {
    const tom = printer('Tom', { queueIds: ['Barsik’s evening', 'Day'] });
    const queues = [
      queue('Barsik’s evening', [row('Barsik’s evening', ['Feather clips x24'], 24)], {
        shift: { only: ['barsik'], notOnly: [], someOf: [], noneOf: [] },
      }),
      queue('Day', [row('Day', ['Feather clips x24'], 24)]),
    ];
    const evening = (murkaLeaves: string) => ({
      location: {
        people: [
          { userId: 'barsik', from: at('16:00'), to: at('22:00') },
          { userId: 'murka', from: at('08:00'), to: at(murkaLeaves) },
        ],
      },
    });
    const late = candidatesOf(tom, input(at('18:45'), [tom], queues, evening('21:00')), none);
    expect(late.queueId).toBe('Day');
    expect(late.passedOver).toEqual([
      {
        queueId: 'Barsik’s evening',
        why: 'conditions',
        tried: {
          printAt: at('18:45'),
          endsAt: at('20:30'),
          readyAt: at('20:30'),
          result: {
            pass: false,
            children: [
              {
                pass: false,
                here: { at: at('20:30'), userIds: ['barsik', 'murka'], unnamed: false },
              },
            ],
          },
        },
      },
    ]);
    const alone = candidatesOf(tom, input(at('18:45'), [tom], queues, evening('20:00')), none);
    expect(alone.queueId).toBe('Barsik’s evening');
  });
});
