import { describe, expect, it } from 'vitest';
import { runoutAdvice, runoutAt, runoutPeriod, spoolAfter } from './spools.ts';

const HOUR = 3600;
const at = (hhmm: string, day = 5) => new Date(`2026-11-0${day}T${hhmm}:00Z`);
const plate = { durationS: 4 * HOUR, filamentG: 200 };

describe('runoutAt', () => {
  it("a spool below the plate's need runs out at the matching share", () => {
    expect(runoutAt(at('20:00'), plate, 50)).toEqual(at('21:00'));
  });

  it('unknown remaining counts as enough', () => {
    expect(runoutAt(at('20:00'), plate, null)).toBeNull();
    expect(runoutAt(at('20:00'), plate, 200)).toBeNull();
  });
});

describe('runoutPeriod', () => {
  const print = { printAt: at('20:00'), endsAt: at('00:00', 6), plateG: 200 };

  it('a spool short of the plate runs out within 5 % of the whole spool either side of its weight', () => {
    expect(runoutPeriod({ ...print, remainingG: 100, wholeG: 1000 })).toEqual({
      from: at('21:00'),
      to: at('23:00'),
    });
  });

  it('the width is at least 10 g, as Spoolman counts in whole grams', () => {
    expect(runoutPeriod({ ...print, remainingG: 100, wholeG: 100 })).toEqual({
      from: at('21:48'),
      to: at('22:12'),
    });
  });

  it('the period stops at the print start and at its end', () => {
    expect(runoutPeriod({ ...print, remainingG: 190, wholeG: 1000 })?.to).toEqual(at('00:00', 6));
    expect(runoutPeriod({ ...print, remainingG: 20, wholeG: 1000 })?.from).toEqual(at('20:00'));
  });

  it('none for a spool that covers the plate or whose weight is unknown', () => {
    expect(runoutPeriod({ ...print, remainingG: 200, wholeG: 1000 })).toBeNull();
    expect(runoutPeriod({ ...print, remainingG: null, wholeG: 1000 })).toBeNull();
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
  const advice = (runout: Date | null, swapAt: Date | null) =>
    runoutAdvice({ runoutAt: runout, swapAt, now: at('20:00'), maxIdleS });

  it('runs out at 23:30 with the person leaving at 23:00 and back at 08:00: change it now', () => {
    expect(advice(at('23:30'), at('08:00', 6))).toEqual({
      advice: 'change_now',
      idleS: 8.5 * HOUR,
      runoutAt: at('23:30'),
    });
  });

  it('runs out at 04:00 with someone at 08:00 and a 5-hour maximum: leave it', () => {
    expect(advice(at('04:00', 6), at('08:00', 6))).toEqual({
      advice: 'leave_it',
      idleS: 4 * HOUR,
      runoutAt: at('04:00', 6),
    });
  });

  it('a swap at the maximum still says leave it', () => {
    expect(advice(at('03:00', 6), at('08:00', 6)).advice).toBe('leave_it');
  });

  it('a runout while someone is there costs only the swap', () => {
    expect(advice(at('22:30'), at('22:35'))).toEqual({
      advice: 'leave_it',
      idleS: 300,
      runoutAt: at('22:30'),
    });
  });

  it('a runout already past while the spool still feeds: change it now, the wait counted from now', () => {
    // The estimate said 19:40; at 20:00 the print still runs, so the spool runs out any moment.
    expect(advice(at('19:40'), at('20:25'))).toEqual({
      advice: 'change_now',
      idleS: 25 * 60,
      runoutAt: at('19:40'),
    });
  });

  it('no swap before the horizon has no end to the idle time', () => {
    expect(advice(at('23:30'), null)).toEqual({
      advice: 'change_now',
      idleS: Number.POSITIVE_INFINITY,
      runoutAt: at('23:30'),
    });
  });

  it('says nothing without a runout', () => {
    expect(advice(null, null)).toEqual({ advice: 'none', idleS: 0, runoutAt: null });
  });
});
