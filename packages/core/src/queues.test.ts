import { describe, expect, it } from 'vitest';
import {
  type CountedRun,
  isQueueColour,
  nextQueueColour,
  orderRowProgress,
  PRESET_COLOURS,
  QUEUE_PALETTE,
  rowDone,
  rowNeedsPlate,
  rowProgress,
  runCounts,
} from './queues.ts';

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

describe('progress of a row from an order', () => {
  // The order: 40 wand handles, 22 made (16 from Night, 6 from Manual), 4 printing from Night.
  const counter = { handle: { needed: 40, made: 22, printing: 4, left: 14 } };

  it('gives an uncapped row what the order still needs, beside its own share', () => {
    const night = orderRowProgress({ handle: null }, { handle: 16 }, { handle: 4 }, counter);
    expect(night).toEqual({
      handle: { target: null, made: 16, printing: 4, left: 14, order: counter.handle },
    });
    expect(rowNeedsPlate(night)).toBe(true);
    expect(rowDone(night)).toBe(false);
  });

  it('holds a capped row to what its cap leaves', () => {
    const manual = orderRowProgress({ handle: 10 }, { handle: 6 }, {}, counter);
    expect(manual.handle).toMatchObject({ target: 10, made: 6, printing: 0, left: 4 });
  });

  it('gives a row nothing once the order needs no more, done when its last plate ends', () => {
    const covered = { handle: { needed: 40, made: 36, printing: 4, left: 0 } };
    const printing = orderRowProgress({ handle: null }, { handle: 30 }, { handle: 4 }, covered);
    expect(rowNeedsPlate(printing)).toBe(false);
    expect(rowDone(printing)).toBe(false);
    const ended = { handle: { needed: 40, made: 40, printing: 0, left: 0 } };
    expect(rowDone(orderRowProgress({ handle: null }, { handle: 34 }, {}, ended))).toBe(true);
  });

  it('counts a part the order does not know as needing nothing', () => {
    expect(orderRowProgress({ clip: null }, {}, {}, counter).clip?.left).toBe(0);
  });
});

describe('queue colours', () => {
  it('takes a colour of the palette or a #rrggbb code', () => {
    expect(isQueueColour('series-1')).toBe(true);
    expect(isQueueColour('series-8')).toBe(true);
    expect(isQueueColour('#6aa7de')).toBe(true);
    expect(isQueueColour('series-9')).toBe(false);
    expect(isQueueColour('#6AA7DE')).toBe(false);
    expect(isQueueColour('#fff')).toBe(false);
    expect(isQueueColour('blue')).toBe(false);
  });

  it('gives a new queue the first palette colour its neighbours do not have', () => {
    const presets = ['series-3', 'series-1', 'series-4', 'series-5'];
    expect(nextQueueColour(presets)).toBe('series-2');
    expect(nextQueueColour([...presets, 'series-2', '#123456'])).toBe('series-6');
  });

  it('when every colour is taken, the one used least, the first of them', () => {
    const all = QUEUE_PALETTE.map((colour) => colour);
    expect(nextQueueColour(all)).toBe('series-1');
    expect(nextQueueColour([...all, 'series-1', 'series-2'])).toBe('series-3');
  });

  it('the preset queues keep the colours they had on the bars', () => {
    expect(PRESET_COLOURS).toEqual({
      manual: 'series-3',
      day: 'series-1',
      night: 'series-4',
      rest: 'series-5',
    });
  });
});
