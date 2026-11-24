import { describe, expect, it } from 'vitest';
import { type CountedRun, rowDone, rowNeedsPlate, rowProgress, runCounts } from './queues.ts';

const HANDLE = 'wand-handle';
const CLIP = 'feather-clip';

function run(
  state: CountedRun['state'],
  outcome: CountedRun['outcome'],
  made: Record<string, number>,
  rejects: Record<string, number> = {},
): CountedRun {
  return { state, outcome, made, rejects };
}

describe('runCounts', () => {
  it('counts complete runs less rejects, runs under way as printing, failed runs as nothing', () => {
    const counts = runCounts([
      run('ended', 'complete', { [HANDLE]: 10 }, { [HANDLE]: 2 }),
      run('printing', null, { [HANDLE]: 10 }),
      run('ended', 'cancelled', { [HANDLE]: 10 }),
      run('ended', 'error', { [HANDLE]: 6 }),
      run('ended', 'complete', { [HANDLE]: 6 }),
      run('preheating', null, { [CLIP]: 24 }),
    ]);
    expect(counts.made).toEqual({ [HANDLE]: 14 });
    expect(counts.printing).toEqual({ [HANDLE]: 10, [CLIP]: 24 });
  });

  it('never takes off more rejects than a run made', () => {
    const counts = runCounts([run('ended', 'complete', { [HANDLE]: 6 }, { [HANDLE]: 9 })]);
    expect(counts.made).toEqual({});
  });

  it('keeps a run in an unclear state as printing', () => {
    expect(runCounts([run('unclear', null, { [HANDLE]: 8 })]).printing).toEqual({ [HANDLE]: 8 });
  });
});

describe('row progress', () => {
  it('leaves what the target still needs, never below 0', () => {
    const progress = rowProgress(
      { [HANDLE]: 66, [CLIP]: 12 },
      { [HANDLE]: 30, [CLIP]: 20 },
      {
        [HANDLE]: 10,
      },
    );
    expect(progress[HANDLE]).toEqual({ target: 66, made: 30, printing: 10, left: 26 });
    expect(progress[CLIP]).toEqual({ target: 12, made: 20, printing: 0, left: 0 });
    expect(rowNeedsPlate(progress)).toBe(true);
    expect(rowDone(progress)).toBe(false);
  });

  it('is done only when the target is made and nothing prints', () => {
    const printingLast = rowProgress({ [HANDLE]: 10 }, { [HANDLE]: 4 }, { [HANDLE]: 6 });
    expect(rowNeedsPlate(printingLast)).toBe(false);
    expect(rowDone(printingLast)).toBe(false);
    expect(rowDone(rowProgress({ [HANDLE]: 10 }, { [HANDLE]: 12 }, {}))).toBe(true);
  });
});
