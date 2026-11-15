import { describe, expect, it } from 'vitest';
import {
  type QuietHours,
  quietAt,
  quietStretches,
  ringsInQuiet,
  untilMorning,
  weekIsValid,
} from './quiet-hours.ts';

const ZONE = 'Europe/Paris';
/** Paris is one hour ahead of UTC in November. */
const at = (local: string) => new Date(`${local}:00+01:00`);

const NONE: QuietHours = { weekly: [], until: null, dangerRings: true };
/** Every night 23:00 to 07:00, and Saturday and Sunday mornings until 10:00. */
const ANN: QuietHours = {
  weekly: [
    { day: 1, from: '23:00', to: '07:00' },
    { day: 2, from: '23:00', to: '07:00' },
    { day: 3, from: '23:00', to: '07:00' },
    { day: 4, from: '23:00', to: '07:00' },
    { day: 5, from: '23:00', to: '10:00' },
    { day: 6, from: '23:00', to: '10:00' },
    { day: 7, from: '23:00', to: '07:00' },
  ],
  until: null,
  dangerRings: true,
};

describe('quietAt', () => {
  it('is quiet inside a window that crosses midnight', () => {
    // Monday 16 November 2026, 23:30, and Tuesday 02:10.
    expect(quietAt(ANN, ZONE, at('2026-11-16T23:30'))).toEqual({
      from: at('2026-11-16T23:00'),
      to: at('2026-11-17T07:00'),
    });
    expect(quietAt(ANN, ZONE, at('2026-11-17T02:10'))?.to).toEqual(at('2026-11-17T07:00'));
  });

  it('is not quiet outside the windows', () => {
    expect(quietAt(ANN, ZONE, at('2026-11-17T07:00'))).toBeNull();
    expect(quietAt(ANN, ZONE, at('2026-11-17T12:00'))).toBeNull();
    expect(quietAt(NONE, ZONE, at('2026-11-17T02:10'))).toBeNull();
  });

  it('keeps a Friday window until Saturday morning', () => {
    // Friday 20 November 23:00 to Saturday 10:00.
    expect(quietAt(ANN, ZONE, at('2026-11-21T09:30'))?.to).toEqual(at('2026-11-21T10:00'));
    expect(quietAt(ANN, ZONE, at('2026-11-21T10:00'))).toBeNull();
  });

  it('reads the windows in the given time zone', () => {
    // 02:10 in Paris is 01:10 UTC; the same instant in UTC is outside a 23:00 to 01:00 window.
    const short: QuietHours = { ...NONE, weekly: [{ day: 1, from: '23:00', to: '01:00' }] };
    expect(quietAt(short, 'UTC', at('2026-11-17T02:10'))).toBeNull();
    expect(quietAt(short, ZONE, at('2026-11-17T00:30'))).not.toBeNull();
  });

  it('holds a night that loses an hour to daylight saving in one piece', () => {
    // Saturday 28 March 2026 23:00 to Sunday 07:00 in Paris is seven hours.
    const saturday: QuietHours = { ...NONE, weekly: [{ day: 6, from: '23:00', to: '07:00' }] };
    const stretch = quietAt(saturday, ZONE, new Date('2026-03-29T03:00:00Z'));
    expect(stretch).toEqual({
      from: new Date('2026-03-28T22:00:00Z'),
      to: new Date('2026-03-29T05:00:00Z'),
    });
  });

  it('adds the one-off stretch on top of the week', () => {
    const cinema: QuietHours = { ...ANN, until: at('2026-11-21T17:30') };
    expect(quietAt(cinema, ZONE, at('2026-11-21T15:00'))?.to).toEqual(at('2026-11-21T17:30'));
    expect(quietAt(cinema, ZONE, at('2026-11-21T17:30'))).toBeNull();
  });

  it('joins a one-off stretch that reaches into a window', () => {
    const early: QuietHours = { ...ANN, until: at('2026-11-16T23:30') };
    expect(quietAt(early, ZONE, at('2026-11-16T22:00'))).toEqual({
      from: at('2026-11-16T22:00'),
      to: at('2026-11-17T07:00'),
    });
  });
});

describe('quietStretches', () => {
  it('lists the stretches that reach into the span, sorted', () => {
    const stretches = quietStretches(ANN, ZONE, at('2026-11-17T02:00'), at('2026-11-18T02:00'));
    expect(stretches).toEqual([
      { from: at('2026-11-16T23:00'), to: at('2026-11-17T07:00') },
      { from: at('2026-11-17T23:00'), to: at('2026-11-18T07:00') },
    ]);
  });

  it('starts the one-off stretch at the start of the span', () => {
    const cinema: QuietHours = { ...NONE, until: at('2026-11-21T17:30') };
    expect(quietStretches(cinema, ZONE, at('2026-11-21T15:00'), at('2026-11-22T15:00'))).toEqual([
      { from: at('2026-11-21T15:00'), to: at('2026-11-21T17:30') },
    ]);
  });

  it('leaves out a one-off stretch that has ended', () => {
    const over: QuietHours = { ...NONE, until: at('2026-11-21T12:00') };
    expect(quietStretches(over, ZONE, at('2026-11-21T15:00'), at('2026-11-22T15:00'))).toEqual([]);
  });
});

describe('untilMorning', () => {
  it('is the end of the window in force', () => {
    expect(untilMorning(ANN, ZONE, at('2026-11-17T02:10'))).toEqual(at('2026-11-17T07:00'));
  });

  it('is the end of the next window to begin within a day', () => {
    expect(untilMorning(ANN, ZONE, at('2026-11-20T21:00'))).toEqual(at('2026-11-21T10:00'));
  });

  it('is 08:00 without a window ahead', () => {
    expect(untilMorning(NONE, ZONE, at('2026-11-17T21:00'))).toEqual(at('2026-11-18T08:00'));
    expect(untilMorning(NONE, ZONE, at('2026-11-17T05:00'))).toEqual(at('2026-11-17T08:00'));
  });
});

describe('ringsInQuiet', () => {
  it('rings for danger to the hardware', () => {
    for (const condition of [
      'left_on',
      'host_overheating',
      'mcu_overheating',
      'driver_overheating',
      'driver_overheated',
      'driver_short_circuit',
      'host_under_voltage',
      'host_under_voltage_since_boot',
    ]) {
      expect(ringsInQuiet('printer_warning', condition), condition).toBe(true);
    }
  });

  it('stays silent for everything else', () => {
    expect(ringsInQuiet('print_finished', null)).toBe(false);
    expect(ringsInQuiet('print_paused', 'runout')).toBe(false);
    expect(ringsInQuiet('printer_warning', 'bed_out_of_level')).toBe(false);
    expect(ringsInQuiet('printer_warning', 'host_throttled')).toBe(false);
    expect(ringsInQuiet('needs_check', 'klipper_error')).toBe(false);
  });
});

describe('weekIsValid', () => {
  it('takes at most one window per weekday with real times', () => {
    expect(weekIsValid(ANN.weekly)).toBe(true);
    expect(
      weekIsValid([
        { day: 1, from: '23:00', to: '07:00' },
        { day: 1, from: '13:00', to: '14:00' },
      ]),
    ).toBe(false);
    expect(weekIsValid([{ day: 1, from: '24:00', to: '07:00' }])).toBe(false);
    expect(weekIsValid([{ day: 1, from: '7:00', to: '08:00' }])).toBe(false);
  });
});
