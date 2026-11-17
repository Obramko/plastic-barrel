import { describe, expect, it } from 'vitest';
import { emptySnapshot } from './adapter.ts';
import { isLeftOn, pausedNozzleC, stepLeftOn, stepPausedHeat } from './left-on.ts';
import type { HeaterReading, JobState, PrinterSnapshot } from './printer.ts';

function heater(kind: HeaterReading['kind'], target: number): HeaterReading {
  return { id: 'heater', kind, temperature: 22, target, power: null, maxPower: null };
}

function ready(
  state: JobState,
  heaters: HeaterReading[] = [],
  steppersEnabled: boolean | null = null,
): PrinterSnapshot {
  const snapshot = emptySnapshot('online');
  return {
    ...snapshot,
    klippy: 'ready',
    job: { ...snapshot.job, state },
    heaters,
    steppersEnabled,
  };
}

describe('isLeftOn', () => {
  it('is left on with a heater target and no print', () => {
    expect(isLeftOn(ready('standby', [heater('bed', 60)]))).toBe(true);
    expect(isLeftOn(ready('complete', [heater('bed', 60)]))).toBe(true);
  });

  it('counts a chamber like any other heater', () => {
    expect(isLeftOn(ready('standby', [heater('other', 45)]))).toBe(true);
  });

  it('is left on with powered motors and every heater off', () => {
    expect(isLeftOn(ready('standby', [heater('bed', 0)], true))).toBe(true);
  });

  it('is not left on while a print runs or pauses', () => {
    expect(isLeftOn(ready('printing', [heater('bed', 60)], true))).toBe(false);
    expect(isLeftOn(ready('paused', [heater('bed', 60)], true))).toBe(false);
  });

  it('is not left on with every heater at 0 and the motors off or unknown', () => {
    expect(isLeftOn(ready('standby', [heater('bed', 0)], false))).toBe(false);
    expect(isLeftOn(ready('standby', [heater('bed', 0)], null))).toBe(false);
  });

  it('cannot tell while offline or Klipper is not ready', () => {
    const hot = ready('standby', [heater('bed', 60)], true);
    expect(isLeftOn({ ...hot, connection: 'unreachable' })).toBeNull();
    expect(isLeftOn({ ...hot, klippy: 'startup' })).toBeNull();
  });
});

describe('stepLeftOn', () => {
  const start = new Date('2026-11-03T14:00:00Z');
  const at = (time: string) => new Date(`2026-11-03T${time}Z`);
  const step = (input: Partial<Parameters<typeof stepLeftOn>[0]>) =>
    stepLeftOn({ since: null, open: false, leftOn: true, now: start, thresholdMin: 60, ...input });

  it('starts counting when the printer is first left on', () => {
    expect(step({})).toEqual({ since: start, action: null });
  });

  it('opens the warning once the threshold has passed', () => {
    expect(step({ since: start, now: at('14:59:59') })).toEqual({ since: start, action: null });
    expect(step({ since: start, now: at('15:00:00') })).toEqual({ since: start, action: 'open' });
  });

  it('does not open it twice', () => {
    expect(step({ since: start, open: true, now: at('16:00:00') })).toEqual({
      since: start,
      action: null,
    });
  });

  it('closes it and stops counting when nothing is on any more', () => {
    expect(step({ since: start, open: true, leftOn: false })).toEqual({
      since: null,
      action: 'close',
    });
    expect(step({ since: start, leftOn: false })).toEqual({ since: null, action: null });
  });

  it('keeps everything while it cannot tell', () => {
    expect(step({ since: start, open: true, leftOn: null })).toEqual({
      since: start,
      action: null,
    });
    expect(step({ leftOn: null })).toEqual({ since: null, action: null });
  });

  it('turns the check off with a threshold of 0', () => {
    expect(step({ since: start, open: true, thresholdMin: 0 })).toEqual({
      since: null,
      action: 'close',
    });
    expect(step({ thresholdMin: 0 })).toEqual({ since: null, action: null });
  });
});

describe('a long pause with a hot nozzle (notifications design 7.4)', () => {
  const paused = new Date('2026-11-17T20:55:00Z');
  const hot = (temperature: number, target: number): HeaterReading => ({
    ...heater('extruder', target),
    temperature,
  });
  const step = (overrides: Partial<Parameters<typeof stepPausedHeat>[0]> = {}) =>
    stepPausedHeat({
      open: false,
      pausedSince: paused,
      nozzleC: 220,
      nobodyOnSite: true,
      now: new Date('2026-11-17T21:25:00Z'),
      thresholdMin: 30,
      mode: 'warn',
      ...overrides,
    });

  it('reads the hottest nozzle that has a target while the job is paused', () => {
    expect(pausedNozzleC(ready('paused', [hot(219.6, 220), heater('bed', 60)]))).toBe(220);
    expect(pausedNozzleC(ready('paused', [hot(150, 0)]))).toBeNull();
    expect(pausedNozzleC(ready('printing', [hot(220, 220)]))).toBeNull();
    expect(
      pausedNozzleC({ ...ready('paused', [hot(220, 220)]), klippy: 'startup' }),
    ).toBeUndefined();
  });

  it('Tiger paused since 20:55 with 220 °C warns after leftOnWarnMin with nobody on site', () => {
    expect(step({ now: new Date('2026-11-17T21:24:59Z') })).toBeNull();
    expect(step()).toBe('open');
    expect(step({ open: true })).toBeNull();
  });

  it('someone on site, no warning', () => {
    expect(step({ nobodyOnSite: false })).toBeNull();
    expect(step({ nobodyOnSite: false, open: true })).toBe('close');
  });

  it('a target of 0, no warning', () => {
    expect(step({ nozzleC: null })).toBeNull();
  });

  it('off on the model, no warning', () => {
    expect(step({ mode: 'off' })).toBeNull();
    expect(step({ mode: 'off', open: true })).toBe('close');
    expect(step({ thresholdMin: 0 })).toBeNull();
  });

  it('resuming clears it', () => {
    expect(step({ pausedSince: null, nozzleC: null, open: true })).toBe('close');
  });

  it('keeps it as it is when the printer cannot tell', () => {
    expect(step({ nozzleC: undefined, open: true })).toBeNull();
  });
});
