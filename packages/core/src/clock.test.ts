import { describe, expect, it } from 'vitest';
import { FakeClock, systemClock } from './clock.ts';

describe('FakeClock', () => {
  it('returns the start time until advanced', () => {
    const clock = new FakeClock(new Date('2026-10-25T20:00:00Z'));
    expect(clock.now().toISOString()).toBe('2026-10-25T20:00:00.000Z');
  });

  it('advances by milliseconds', () => {
    const clock = new FakeClock(new Date('2026-10-25T20:00:00Z'));
    clock.advance(2 * 60 * 60 * 1000);
    expect(clock.now().toISOString()).toBe('2026-10-25T22:00:00.000Z');
  });

  it('can be set to an exact moment', () => {
    const clock = new FakeClock(new Date('2026-10-25T20:00:00Z'));
    clock.set(new Date('2026-10-26T08:00:00Z'));
    expect(clock.now().toISOString()).toBe('2026-10-26T08:00:00.000Z');
  });

  it('returns a copy, so callers cannot move the clock', () => {
    const clock = new FakeClock(new Date('2026-10-25T20:00:00Z'));
    clock.now().setUTCHours(0);
    expect(clock.now().toISOString()).toBe('2026-10-25T20:00:00.000Z');
  });

  it('rejects moving backwards', () => {
    const clock = new FakeClock(new Date('2026-10-25T20:00:00Z'));
    expect(() => clock.advance(-1)).toThrow(RangeError);
  });
});

describe('systemClock', () => {
  it('returns the current time', () => {
    const before = Date.now();
    const now = systemClock.now().getTime();
    expect(now).toBeGreaterThanOrEqual(before);
  });
});
