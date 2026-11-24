import { describe, expect, it } from 'vitest';
import { dayStarts } from './axis.ts';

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
});
