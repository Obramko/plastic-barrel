import { describe, expect, it } from 'vitest';
import { estimateRemainingS, passTimes } from './eta.ts';
import type { JobSnapshot } from './printer.ts';

function job(overrides: Partial<JobSnapshot>): JobSnapshot {
  return {
    state: 'printing',
    filename: 'cat-wand-handle.gcode',
    progress: null,
    printDurationS: null,
    estimatedTotalS: null,
    pauseCause: null,
    message: null,
    excludedObjects: null,
    ...overrides,
  };
}

describe('estimateRemainingS', () => {
  it('is null when nothing is printing', () => {
    expect(estimateRemainingS(job({ state: 'standby', estimatedTotalS: 3600 }))).toBeNull();
    expect(estimateRemainingS(job({ state: 'complete', estimatedTotalS: 3600 }))).toBeNull();
  });

  it('uses the slicer estimate alone early in the print', () => {
    expect(
      estimateRemainingS(job({ estimatedTotalS: 3600, printDurationS: 600, progress: 0.02 })),
    ).toBe(3000);
  });

  it('uses progress alone without a slicer estimate', () => {
    expect(estimateRemainingS(job({ printDurationS: 1800, progress: 0.5 }))).toBe(1800);
  });

  it('blends both, weighting progress by how far the print is', () => {
    // slicer: 3600 - 600 = 3000 remaining; progress: 600 / 0.5 - 600 = 600 remaining
    expect(
      estimateRemainingS(job({ estimatedTotalS: 3600, printDurationS: 600, progress: 0.5 })),
    ).toBe(1800);
  });

  it('takes the print time from history in place of the slicer estimate', () => {
    expect(
      estimateRemainingS(job({ estimatedTotalS: 3600, printDurationS: 600, progress: 0.01 }), 3100),
    ).toBe(2500);
  });

  it('keeps the slicer estimate when history has no print time', () => {
    expect(
      estimateRemainingS(job({ estimatedTotalS: 3600, printDurationS: 600, progress: 0.01 }), null),
    ).toBe(3000);
  });

  it('uses the print time from history when the file gave no estimate', () => {
    expect(estimateRemainingS(job({ printDurationS: 600, progress: 0.02 }), 3100)).toBe(2500);
  });

  it('never goes negative when a print runs over', () => {
    expect(
      estimateRemainingS(job({ estimatedTotalS: 3600, printDurationS: 5000, progress: 0.01 })),
    ).toBe(0);
  });

  it('is null without any usable signal', () => {
    expect(estimateRemainingS(job({ printDurationS: 60, progress: 0.01 }))).toBeNull();
  });

  it('keeps estimating while paused', () => {
    expect(estimateRemainingS(job({ state: 'paused', printDurationS: 1800, progress: 0.5 }))).toBe(
      1800,
    );
  });
});

describe('passTimes', () => {
  const repeat = { passes: 5, from: 0.1, to: 0.9, filamentMm: null, inner: [] };
  // 40 % of a pass of two hours, the third of five.
  const third = job({ progress: 0.42, printDurationS: 14_400 + 2880, estimatedTotalS: 7200 });
  const note = { repeat, path: 'wands.gcode', clears: false, made: 2, planned: 5, markS: 14_400 };

  it('tells the pass and the whole print apart', () => {
    const times = passTimes(third, note);
    expect(times?.progress).toBeCloseTo(0.4);
    expect(times?.printProgress).toBeCloseTo(2.4 / 5);
    // 72 minutes, and two more passes after them.
    expect(times).toMatchObject({
      number: 3,
      planned: 5,
      remainingS: 4320,
      printRemainingS: 18_720,
    });
  });

  it('counts a pass by its time from history', () => {
    const longer = { ...third, progress: 0.1 };
    expect(passTimes(longer, note, 10_000)).toMatchObject({
      remainingS: 7120,
      printRemainingS: 27_120,
    });
  });

  it('counts a pass by its own pace when nothing else tells', () => {
    expect(passTimes({ ...third, estimatedTotalS: null }, note)).toMatchObject({
      remainingS: 4320,
      printRemainingS: 18_720,
    });
  });

  it('knows no end of a print whose number of passes is open', () => {
    expect(passTimes(third, { ...note, planned: null })).toMatchObject({
      number: 3,
      planned: null,
      remainingS: 4320,
      printProgress: null,
      printRemainingS: null,
    });
  });

  it('is null when nothing prints', () => {
    expect(passTimes(job({ state: 'complete' }), note)).toBeNull();
  });
});
