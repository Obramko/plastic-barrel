import { describe, expect, it } from 'vitest';
import { activePreset, presetPx, stepHours, zoomPx } from './scale.ts';

const REM = 16;

describe('the scale of the time bars', () => {
  it('a week fits a computer screen; on a phone a day keeps an hour at 2.5 rem', () => {
    expect(presetPx('week', 1040, REM)).toBeCloseTo(1040 / 168);
    expect(presetPx('day', 1040, REM)).toBeCloseTo(1040 / 24);
    expect(presetPx('day', 250, REM)).toBe(2.5 * REM);
    expect(presetPx('week', 250, REM)).toBe(0.25 * REM);
  });

  it('zoom doubles and halves, and stops at 3 h across the screen and at the whole strip', () => {
    expect(zoomPx(10, 2, 1040, 744)).toBe(20);
    expect(zoomPx(10, 0.5, 1040, 744)).toBe(5);
    expect(zoomPx(300, 2, 1040, 744)).toBeCloseTo(1040 / 3);
    expect(zoomPx(1.5, 0.5, 1040, 744)).toBeCloseTo(1040 / 744);
  });

  it('a preset is lit while the scale is its own', () => {
    expect(activePreset(1040 / 168, 1040, REM)).toBe('week');
    expect(activePreset(40, 250, REM)).toBe('day');
    expect(activePreset(12, 1040, REM)).toBeNull();
  });

  it('the arrows step by the lit preset, else by the hours on screen', () => {
    expect(stepHours(2.5 * REM, 250, REM)).toBe(24);
    expect(stepHours(1040 / 168, 1040, REM)).toBe(168);
    expect(stepHours(1040 / 12, 1040, REM)).toBeCloseTo(12);
  });
});
