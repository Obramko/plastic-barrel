import { describe, expect, it } from 'vitest';
import { estimateRemainingS } from './eta.ts';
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
