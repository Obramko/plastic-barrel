import { describe, expect, it } from 'vitest';
import { type RejectRun, rejectStats } from './reject-reasons.ts';

const run = (fields: Partial<RejectRun>): RejectRun => ({
  printerId: 'ginger',
  plateId: 'wand',
  filamentIds: ['pink'],
  made: 4,
  rejected: 0,
  reasonId: null,
  ...fields,
});

describe('rejectStats', () => {
  it('counts nothing for no prints', () => {
    expect(rejectStats([])).toEqual({
      prints: 0,
      rejectedPrints: 0,
      parts: 0,
      rejected: 0,
      reasons: [],
      printers: [],
      plates: [],
      filaments: [],
    });
  });

  it('gives the totals and the share of each printer over all its prints', () => {
    const stats = rejectStats([run({}), run({ rejected: 4 }), run({ printerId: 'tiger' })]);
    expect(stats).toMatchObject({ prints: 3, rejectedPrints: 1, parts: 12, rejected: 4 });
    expect(stats.printers).toEqual([
      {
        id: 'ginger',
        prints: 2,
        rejectedPrints: 1,
        parts: 8,
        rejected: 4,
        reasons: [{ reasonId: null, prints: 1, rejected: 4 }],
      },
    ]);
  });

  it('puts the most frequent reason first and no reason last', () => {
    const stats = rejectStats([
      run({ rejected: 1 }),
      run({ rejected: 1 }),
      run({ rejected: 1 }),
      run({ rejected: 4, reasonId: 'shift' }),
      run({ rejected: 1, reasonId: 'bed' }),
      run({ rejected: 1, reasonId: 'bed' }),
    ]);
    expect(stats.reasons).toEqual([
      { reasonId: 'bed', prints: 2, rejected: 2 },
      { reasonId: 'shift', prints: 1, rejected: 4 },
      { reasonId: null, prints: 3, rejected: 3 },
    ]);
  });

  it('orders groups by rejected parts, then by share', () => {
    const stats = rejectStats([
      run({ plateId: 'mouse', made: 10, rejected: 2 }),
      run({ plateId: 'post', made: 4, rejected: 2 }),
      run({ plateId: 'wand', made: 40, rejected: 3 }),
    ]);
    expect(stats.plates.map(({ id }) => id)).toEqual(['wand', 'post', 'mouse']);
  });

  it('counts a print of two filaments for each and once in all', () => {
    const stats = rejectStats([run({ filamentIds: ['pink', 'grey', 'pink'], rejected: 2 })]);
    expect(stats.rejected).toBe(2);
    expect(stats.filaments.map(({ id, prints, rejected }) => [id, prints, rejected])).toEqual([
      ['grey', 1, 2],
      ['pink', 1, 2],
    ]);
  });

  it('leaves a print without a plate, printer or filament out of that grouping only', () => {
    const stats = rejectStats([
      run({ printerId: null, plateId: null, filamentIds: [], rejected: 1 }),
    ]);
    expect(stats).toMatchObject({ rejected: 1, printers: [], plates: [], filaments: [] });
  });
});
