import { describe, expect, it } from 'vitest';
import { addDays, expandWeekly, isoWeekday, localDate, localToInstant } from './local-time.ts';

const PARIS = 'Europe/Paris';
const at = (iso: string) => new Date(iso);
const hours = (interval: { from: Date; to: Date }) =>
  (interval.to.getTime() - interval.from.getTime()) / 3_600_000;

describe('localToInstant', () => {
  it('reads a wall time in the zone', () => {
    expect(localToInstant('2026-11-02', '08:00', PARIS)).toEqual(at('2026-11-02T07:00:00Z'));
    expect(localToInstant('2026-07-01', '08:00', PARIS)).toEqual(at('2026-07-01T06:00:00Z'));
  });

  it('a start at 02:30 on the spring changeover moves to 03:00', () => {
    expect(localToInstant('2027-03-28', '02:30', PARIS)).toEqual(at('2027-03-28T01:00:00Z'));
  });

  it('02:30 on 25 October 2026 resolves to its first occurrence', () => {
    expect(localToInstant('2026-10-25', '02:30', PARIS)).toEqual(at('2026-10-25T00:30:00Z'));
  });
});

describe('localDate', () => {
  it('gives the date in the zone, not in UTC', () => {
    expect(localDate(at('2026-10-30T23:30:00Z'), PARIS)).toBe('2026-10-31');
    expect(localDate(at('2026-10-30T21:30:00Z'), PARIS)).toBe('2026-10-30');
  });

  it('knows weekdays and adds days across months', () => {
    expect(isoWeekday('2026-10-31')).toBe(6);
    expect(isoWeekday('2026-11-01')).toBe(7);
    expect(addDays('2026-10-31', 1)).toBe('2026-11-01');
  });
});

describe('expandWeekly', () => {
  it('a stretch past midnight ends the next day', () => {
    const stretches = expandWeekly(
      [{ day: 1, from: '22:00', to: '07:00' }],
      PARIS,
      at('2026-11-02T00:00:00Z'),
      at('2026-11-04T00:00:00Z'),
    );
    expect(stretches).toEqual([
      { from: at('2026-11-02T21:00:00Z'), to: at('2026-11-03T06:00:00Z') },
    ]);
  });

  it('the night the clocks go back is ten hours', () => {
    const [night] = expandWeekly(
      [{ day: 6, from: '22:00', to: '07:00' }],
      PARIS,
      at('2026-10-24T12:00:00Z'),
      at('2026-10-25T12:00:00Z'),
    );
    expect(night).toEqual({ from: at('2026-10-24T20:00:00Z'), to: at('2026-10-25T06:00:00Z') });
    expect(night && hours(night)).toBe(10);
  });

  it('the night the clocks go forward is eight hours', () => {
    const [night] = expandWeekly(
      [{ day: 6, from: '22:00', to: '07:00' }],
      PARIS,
      at('2027-03-27T12:00:00Z'),
      at('2027-03-28T12:00:00Z'),
    );
    expect(night).toEqual({ from: at('2027-03-27T21:00:00Z'), to: at('2027-03-28T05:00:00Z') });
    expect(night && hours(night)).toBe(8);
  });

  it('touching stretches merge', () => {
    const stretches = expandWeekly(
      [
        { day: 1, from: '08:00', to: '12:00' },
        { day: 1, from: '12:00', to: '18:00' },
        { day: 1, from: '17:00', to: '19:00' },
      ],
      PARIS,
      at('2026-11-02T00:00:00Z'),
      at('2026-11-03T00:00:00Z'),
    );
    expect(stretches).toEqual([
      { from: at('2026-11-02T07:00:00Z'), to: at('2026-11-02T18:00:00Z') },
    ]);
  });

  it('the week boundary wraps', () => {
    const stretches = expandWeekly(
      [{ day: 7, from: '22:00', to: '07:00' }],
      PARIS,
      at('2026-11-02T00:00:00Z'),
      at('2026-11-02T12:00:00Z'),
    );
    // Sunday 1 November 22:00 to Monday 2 November 07:00, cut by nothing: it reaches into the range.
    expect(stretches).toEqual([
      { from: at('2026-11-01T21:00:00Z'), to: at('2026-11-02T06:00:00Z') },
    ]);
  });

  it('leaves out stretches outside the range and returns nothing for an empty schedule', () => {
    expect(
      expandWeekly(
        [{ day: 3, from: '08:00', to: '09:00' }],
        PARIS,
        at('2026-11-02T00:00:00Z'),
        at('2026-11-03T00:00:00Z'),
      ),
    ).toEqual([]);
    expect(expandWeekly([], PARIS, at('2026-11-02T00:00:00Z'), at('2026-11-09T00:00:00Z'))).toEqual(
      [],
    );
  });
});
