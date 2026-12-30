import type { Presence } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import { comesBackToday, farewellDue, nextArrival, overnightOf, stayingOn } from './farewells.ts';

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
    onShiftAtRunout: false,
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

  it('waits while a spool will likely run out inside her shift', () => {
    expect(due({ onShiftAtRunout: true })).toBe(false);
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

  it('someone who stays on is no arrival: they are named as staying on', () => {
    const presence = [
      ann,
      stretch('bob', '26T19:00', '26T23:00'),
      stretch('carl', '27T08:00', '27T18:00'),
      stretch(null, '26T07:00', '26T23:30'),
    ];
    expect(nextArrival(presence, farm, ann)).toEqual({ userId: 'carl', at: at('27T08:00') });
    expect(stayingOn(presence, farm, ann)).toEqual(['bob']);
    expect(stayingOn([ann, stretch('bob', '26T19:00', '26T22:00')], farm, ann)).toEqual([]);
  });

  it('someone who arrives as she leaves comes next, and does not stay on', () => {
    const presence = [ann, stretch('bob', '26T22:00', '26T23:00')];
    expect(nextArrival(presence, farm, ann)).toEqual({ userId: 'bob', at: at('26T22:00') });
    expect(stayingOn(presence, farm, ann)).toEqual([]);
  });

  describe('a lunch break: Mittens works 08:00 to 17:00 with a break 12:40 to 13:40', () => {
    const morning = stretch('mittens', '26T08:00', '26T12:40');
    const afternoon = stretch('mittens', '26T13:40', '26T17:00');
    const whiskers = stretch('whiskers', '26T08:30', '26T18:30');
    const presence = [morning, afternoon, whiskers, stretch('mittens', '27T08:00', '27T12:40')];

    it('she comes back after the morning, not after the afternoon', () => {
      expect(comesBackToday(presence, morning, 'UTC')).toBe(true);
      expect(comesBackToday(presence, afternoon, 'UTC')).toBe(false);
    });

    it('the day is her local day', () => {
      // At UTC+2 the afternoon ends at 19:00 and a stretch at 22:00 UTC begins at midnight.
      const late = stretch('mittens', '26T22:00', '26T23:00');
      expect(comesBackToday([afternoon, late], afternoon, 'UTC')).toBe(true);
      expect(comesBackToday([afternoon, late], afternoon, 'Etc/GMT-2')).toBe(false);
    });

    it('someone else coming back is not her coming back', () => {
      expect(
        comesBackToday([morning, stretch('whiskers', '26T13:40', '26T17:00')], morning, 'UTC'),
      ).toBe(false);
    });

    it('Whiskers, there since 08:30, is never named as next at 12:40', () => {
      expect(nextArrival(presence, farm, morning)?.userId).not.toBe('whiskers');
      expect(nextArrival(presence, farm, afternoon)).toEqual({
        userId: 'mittens',
        at: at('27T08:00'),
      });
      expect(stayingOn(presence, farm, afternoon)).toEqual(['whiskers']);
    });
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
    const until = at('27T08:00');
    const own = { runout: false, until };
    expect(overnightOf(ready, names, until, new Map())).toEqual({
      waits: [
        { printerId: 'tiger', name: 'Tiger', readyAt: at('26T19:50'), ...own },
        { printerId: 'mittens', name: 'Mittens', readyAt: at('27T01:30'), ...own },
      ],
      printing: [{ printerId: 'luna', name: 'Luna', endsAt: at('27T09:40') }],
    });
    expect(overnightOf(ready, names, null, new Map()).waits.map((wait) => wait.until)).toEqual([
      null,
      null,
      null,
    ]);
  });
  it('names a likely runout in place of the print’s end when it comes before the next person', () => {
    const names = new Map([
      ['mittens', 'Mittens'],
      ['luna', 'Luna'],
      ['socks', 'Socks'],
    ]);
    const ready = [
      { id: 'mittens', readyAt: at('27T01:30') },
      { id: 'luna', readyAt: at('27T09:40') },
    ];
    // Socks takes its plates off itself, so it waits for nobody but for a spool.
    const runouts = new Map([
      ['mittens', at('27T08:30')],
      ['luna', at('27T00:40')],
      ['socks', at('27T03:00')],
    ]);
    const until = at('27T08:00');
    expect(overnightOf(ready, names, until, runouts)).toEqual({
      waits: [
        { printerId: 'luna', name: 'Luna', readyAt: at('27T00:40'), runout: true, until },
        { printerId: 'mittens', name: 'Mittens', readyAt: at('27T01:30'), runout: false, until },
        { printerId: 'socks', name: 'Socks', readyAt: at('27T03:00'), runout: true, until },
      ],
      printing: [],
    });
  });
});
