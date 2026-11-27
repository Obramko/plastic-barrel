import { describe, expect, it } from 'vitest';
import { dueState, expectedDurationS } from './bed-due.ts';
import type { BedLevelSettings } from './bed-level-settings.ts';

const NOW = new Date('2026-11-27T22:00:00Z');
const DAY_MS = 86_400_000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY_MS);

const SETTINGS: BedLevelSettings = {
  checkOn: true,
  autoOn: true,
  limits: { controlledMm: 0.5, quickMm: 1 },
  intervalDays: 7,
  forceDays: null,
  tempC: null,
  noPlateTempC: 60,
  soakHeightMm: 10,
  soakMin: 20,
  nozzleTempC: null,
  command: ['BED_MESH_CALIBRATE PROFILE=plastic_barrel'],
};

describe('when a controlled measurement is due', () => {
  it('counts the interval from the last finished one', () => {
    expect(dueState({ settings: SETTINGS, lastControlledDoneAt: ago(6), now: NOW })).toEqual({
      due: false,
      forced: false,
      overdue: false,
    });
    expect(dueState({ settings: SETTINGS, lastControlledDoneAt: ago(8), now: NOW })).toEqual({
      due: true,
      forced: false,
      overdue: false,
    });
    expect(dueState({ settings: SETTINGS, lastControlledDoneAt: ago(15), now: NOW }).overdue).toBe(
      true,
    );
  });

  it('forces one past the forced interval, and a printer never measured', () => {
    const settings = { ...SETTINGS, forceDays: 14 };
    expect(dueState({ settings, lastControlledDoneAt: ago(15), now: NOW }).forced).toBe(true);
    expect(dueState({ settings, lastControlledDoneAt: ago(10), now: NOW }).forced).toBe(false);
    expect(dueState({ settings, lastControlledDoneAt: null, now: NOW })).toEqual({
      due: true,
      forced: true,
      overdue: false,
    });
  });

  it('is never overdue while automatic measurement is off', () => {
    const settings = { ...SETTINGS, autoOn: false };
    expect(dueState({ settings, lastControlledDoneAt: ago(30), now: NOW }).overdue).toBe(false);
  });
});

describe('how long a controlled measurement takes', () => {
  it('takes the median of the recent runs from the third one on', () => {
    expect(
      expectedDurationS({
        recentDurationsS: [1800, 2100, 1900],
        settings: SETTINGS,
        points: 25,
        preheatS: 600,
      }),
    ).toEqual({ durationS: 1900, heatUpS: 760 });
  });

  it('works it out from the settings before that', () => {
    expect(
      expectedDurationS({
        recentDurationsS: [1800, 1900],
        settings: SETTINGS,
        points: 25,
        preheatS: 600,
      }),
    ).toEqual({ durationS: 90 + 600 + 1200 + 125, heatUpS: 600 });
  });
});
