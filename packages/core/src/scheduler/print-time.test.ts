import { describe, expect, it } from 'vitest';
import { printTimeFromHistory, printTimeS } from './print-time.ts';

const MIN = 60;

describe('print times from history (scheduler spec 17.7)', () => {
  it('a plate without history plans with the slicer time', () => {
    expect(printTimeS({ durationS: 140 * MIN })).toBe(140 * MIN);
    expect(printTimeS({ durationS: 140 * MIN, historyS: null })).toBe(140 * MIN);
  });

  it('a plate with history plans with it', () => {
    expect(printTimeS({ durationS: 140 * MIN, historyS: 120 * MIN })).toBe(120 * MIN);
  });

  it('no finished run gives no history', () => {
    expect(printTimeFromHistory([])).toBeNull();
  });

  it('the median of the last five runs replaces the slicer time', () => {
    // The first two runs are older than the last five and left out.
    expect(printTimeFromHistory([900, 900, 100, 130, 120, 110, 125])).toBe(120);
    expect(printTimeFromHistory([100, 120])).toBe(110);
  });
});
