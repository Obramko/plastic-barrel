import { describe, expect, it } from 'vitest';
import type { RowLeft } from './candidates.ts';
import { at, H, input, printer, queue, row } from './fixtures.ts';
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
