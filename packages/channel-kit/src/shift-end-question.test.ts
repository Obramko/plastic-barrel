import { describe, expect, it } from 'vitest';
import { typedShiftEnd } from './shift-end-question.ts';

/** Friday 6 November 2026, 15:02 at the farm, which keeps UTC. */
const NOW = new Date('2026-11-06T15:02:00.000Z');

describe('typedShiftEnd', () => {
  it('reads a typed time as the web app does', () => {
    for (const typed of ['18', '18:00', '18.00', '18-00', '18 00', '1800', ' 18 ']) {
      expect(typedShiftEnd(typed, 'UTC', NOW)).toBe('2026-11-06T18:00:00.000Z');
    }
    expect(typedShiftEnd('18 30', 'UTC', NOW)).toBe('2026-11-06T18:30:00.000Z');
  });

  it('takes a time that has passed today as that time tomorrow', () => {
    expect(typedShiftEnd('9', 'UTC', NOW)).toBe('2026-11-07T09:00:00.000Z');
  });

  it('refuses what is no time of day', () => {
    for (const typed of ['soon', '25', '18:75', '']) {
      expect(typedShiftEnd(typed, 'UTC', NOW)).toBeNull();
    }
  });
});
