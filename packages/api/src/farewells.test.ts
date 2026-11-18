import type { Presence } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import { farewellDue, nextArrival, overnightOf } from './farewells.ts';

const at = (iso: string) => new Date(`2026-10-${iso}:00Z`);
const farm = 'farm';
const stretch = (userId: string | null, from: string, to: string): Presence => ({
  locationId: farm,
  userId,
  from: at(from),
  to: at(to),
});

/** Ann works Monday 08:00 to 22:00. */
const ann = stretch('ann', '26T08:00', '26T22:00');
const due = (overrides: Partial<Parameters<typeof farewellDue>[0]>) =>
  farewellDue({
    stretch: ann,
    workAt: at('26T20:05'),
    delayS: 15 * 60,
    now: at('26T20:20'),
    visitAt: at('27T01:30'),
    onShiftAtVisit: false,
    callLive: false,
    ...overrides,
  });

describe('the farewell (notifications design 5.8)', () => {
  it('comes the delay after her last work when the next visit is after her shift', () => {
    expect(due({})).toBe(true);
    expect(due({ now: at('26T20:19') })).toBe(false);
    expect(due({ visitAt: null })).toBe(true);
  });

  it('a visit inside her shift brings the planned visit instead', () => {
    expect(due({ visitAt: at('26T21:30'), onShiftAtVisit: true })).toBe(false);
  });

  it('waits for work in her own stretch, a call that ends, and a delay that is on', () => {
    expect(due({ workAt: null })).toBe(false);
    expect(due({ workAt: at('26T07:30') })).toBe(false);
    expect(due({ callLive: true })).toBe(false);
    expect(due({ delayS: 0 })).toBe(false);
  });

  it('the next person is whoever comes after she leaves, staffed hours aside', () => {
    const presence = [
      ann,
      stretch(null, '27T06:00', '27T20:00'),
      stretch('bob', '27T08:00', '27T18:00'),
      stretch('ann', '27T09:00', '27T22:00'),
    ];
    expect(nextArrival(presence, farm, ann)).toEqual({ userId: 'bob', at: at('27T08:00') });
    expect(nextArrival([ann], farm, ann)).toBeNull();
  });

  it('someone who stays on comes next at once', () => {
    const presence = [ann, stretch('bob', '26T19:00', '26T23:00')];
    expect(nextArrival(presence, farm, ann)).toEqual({ userId: 'bob', at: at('26T22:00') });
  });

  it('names what waits until the next person and what prints on', () => {
    const names = new Map([
      ['mittens', 'Mittens'],
      ['luna', 'Luna'],
      ['tiger', 'Tiger'],
    ]);
    const ready = [
      { id: 'tiger', readyAt: at('26T19:50') },
      { id: 'mittens', readyAt: at('27T01:30') },
      { id: 'luna', readyAt: at('27T09:40') },
    ];
    expect(overnightOf(ready, names, at('27T08:00'))).toEqual({
      waits: [
        { printerId: 'tiger', name: 'Tiger', readyAt: at('26T19:50'), until: at('27T08:00') },
        { printerId: 'mittens', name: 'Mittens', readyAt: at('27T01:30'), until: at('27T08:00') },
      ],
      printing: [{ printerId: 'luna', name: 'Luna', endsAt: at('27T09:40') }],
    });
    expect(overnightOf(ready, names, null).waits.map((wait) => wait.until)).toEqual([
      null,
      null,
      null,
    ]);
  });
});
