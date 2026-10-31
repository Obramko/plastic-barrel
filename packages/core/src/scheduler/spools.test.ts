import { describe, expect, it } from 'vitest';
import type { Round } from './model.ts';
import { runoutAdvice, runoutAt, spoolAfter } from './spools.ts';

const HOUR = 3600;
const at = (hhmm: string, day = 5) => new Date(`2026-11-0${day}T${hhmm}:00Z`);
const plate = { durationS: 4 * HOUR, filamentG: 200 };

/** A round of the farm with one person; it waits until `latestAt`. */
const round = (from: Date, latestAt: Date): Round => ({
  locationId: 'farm',
  at: from,
  latestAt,
  userIds: ['whiskers'],
});

describe('runoutAt', () => {
  it("a spool below the plate's need runs out at the matching share", () => {
    expect(runoutAt(at('20:00'), plate, 50)).toEqual(at('21:00'));
  });

  it('unknown remaining counts as enough', () => {
    expect(runoutAt(at('20:00'), plate, null)).toBeNull();
    expect(runoutAt(at('20:00'), plate, 200)).toBeNull();
  });
});

describe('spoolAfter', () => {
  it('after a swap the spool is the initial weight when known', () => {
    expect(spoolAfter({ remainingG: 50, initialG: 750 }, plate, 1000)).toBe(600);
    expect(spoolAfter({ remainingG: 50, initialG: null }, plate, 1000)).toBe(850);
  });

  it('subtracts the plate from a spool that lasts, and is unknown when the weight is', () => {
    expect(spoolAfter({ remainingG: 500, initialG: 750 }, plate, 1000)).toBe(300);
    expect(spoolAfter({ remainingG: null, initialG: 750 }, plate, 1000)).toBeNull();
  });
});

describe('runoutAdvice', () => {
  const maxIdleS = 5 * HOUR;
  const rounds = [round(at('22:00'), at('23:00')), round(at('08:00', 6), at('09:00', 6))];

  it('runs out at 23:30 with the person leaving at 23:00 and back at 08:00: change it now', () => {
    expect(
      runoutAdvice({
        runoutAt: at('23:30'),
        rounds,
        now: at('20:00'),
        maxIdleS,
        avoidRunouts: false,
      }),
    ).toEqual({ advice: 'change_now', idleS: 8.5 * HOUR, runoutAt: at('23:30') });
  });

  it('runs out at 04:00 with someone at 08:00 and a 5-hour maximum: leave it', () => {
    expect(
      runoutAdvice({
        runoutAt: at('04:00', 6),
        rounds,
        now: at('20:00'),
        maxIdleS,
        avoidRunouts: false,
      }),
    ).toEqual({ advice: 'leave_it', idleS: 4 * HOUR, runoutAt: at('04:00', 6) });
  });

  it('a runout while someone is there costs no idle time', () => {
    expect(
      runoutAdvice({
        runoutAt: at('22:30'),
        rounds,
        now: at('20:00'),
        maxIdleS,
        avoidRunouts: false,
      }),
    ).toEqual({ advice: 'leave_it', idleS: 0, runoutAt: at('22:30') });
  });

  it('an avoid-runouts day says change it now', () => {
    expect(
      runoutAdvice({
        runoutAt: at('04:00', 6),
        rounds,
        now: at('20:00'),
        maxIdleS,
        avoidRunouts: true,
      }),
    ).toEqual({ advice: 'change_now', idleS: 4 * HOUR, runoutAt: at('04:00', 6) });
  });

  it('says nothing without a runout', () => {
    expect(
      runoutAdvice({ runoutAt: null, rounds, now: at('20:00'), maxIdleS, avoidRunouts: true }),
    ).toEqual({ advice: 'none', idleS: 0, runoutAt: null });
  });
});
