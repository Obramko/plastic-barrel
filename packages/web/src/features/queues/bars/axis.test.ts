import { describe, expect, it } from 'vitest';
import { dayStarts, midnightOf } from './axis.ts';

describe('the days of the time bars', () => {
  it('a day line falls on local midnight across a change of clocks', () => {
    // The clocks in Berlin go back on Sunday 25 October 2026: that day has 25 hours.
    const days = dayStarts(
      new Date('2026-10-23T22:00:00Z'),
      new Date('2026-10-27T23:00:00Z'),
      'Europe/Berlin',
    );
    expect(days.map((day) => day.toISOString())).toEqual([
      '2026-10-23T22:00:00.000Z',
      '2026-10-24T22:00:00.000Z',
      '2026-10-25T23:00:00.000Z',
      '2026-10-26T23:00:00.000Z',
    ]);
  });

  it('finds the midnight a day began at, also on the day the clocks change', () => {
    const midnight = (at: string) => midnightOf(new Date(at), 'Europe/Berlin').toISOString();
    expect(midnight('2026-10-24T09:30:15.250Z')).toBe('2026-10-23T22:00:00.000Z');
    expect(midnight('2026-10-25T18:00:00Z')).toBe('2026-10-24T22:00:00.000Z');
    expect(midnight('2026-03-29T18:00:00Z')).toBe('2026-03-28T23:00:00.000Z');
    expect(midnight('2026-10-23T22:00:00Z')).toBe('2026-10-23T22:00:00.000Z');
  });
});
