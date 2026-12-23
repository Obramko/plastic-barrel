import type { Forecast, PrinterView } from '@plastic-barrel/core';
import { playerFixtures as cats } from '@plastic-barrel/core/testing';
import { describe, expect, it } from 'vitest';
import { LoopEnds } from './loop-ends.ts';
import type { PlayerSnapshot } from './player-input.ts';
import type { LoopUnderWay } from './run-loops.ts';

const PLATE = 'Wand handles x10';
const loop = (change: Partial<LoopUnderWay> = {}): LoopUnderWay => ({
  id: 'loop-1',
  plateId: PLATE,
  versionId: `${PLATE}-v1`,
  pass: 3,
  passesLeft: null,
  auto: true,
  rowId: null,
  ...change,
});

/** What the farm hears of the loop on Whiskers after one decision run. */
async function planned(
  under: LoopUnderWay | null,
  options: { off?: boolean; passes?: number[]; left?: number; failing?: boolean } = {},
) {
  const { off = false, passes = [], left = 0 } = options;
  const row = { ...cats.row('Day', [PLATE], left), id: 'handles' };
  const input = cats.input(cats.at('10:00'), [], [cats.queue('Day', [row])]);
  const heard: Array<number | null> = [];
  const errors: unknown[] = [];
  let forecasts = 0;
  const ends = new LoopEnds({
    farm: {
      views: () => [{ id: 'whiskers', location: { id: cats.LOCATION } } as unknown as PrinterView],
    },
    loops: {
      loopUnderWay: () => under,
      notePassesPlanned: (_printerId, _loopId, count) => heard.push(count),
    },
    forecast: async () => {
      forecasts += 1;
      if (options.failing === true) throw new Error('No forecast');
      const starts = passes.map((pass) => ({ loop: { id: 'loop-1', pass } }));
      return { starts: [...starts, { loop: null }] } as unknown as Forecast;
    },
    onError: (error) => errors.push(error),
  });
  ends.after({ snapshot: off ? null : ({ input } as unknown as PlayerSnapshot) });
  await ends.idle();
  return { heard, forecasts, errors };
}

describe('how many passes a file will print (repeated G-code design 5.6)', () => {
  it('is what the forecast plays for a file the scheduler started', async () => {
    expect((await planned(loop(), { passes: [4, 5, 6] })).heard).toEqual([6]);
    // The run began in the pass before, so its first start is the pass under way now.
    expect((await planned(loop(), { passes: [3, 4] })).heard).toEqual([4]);
    expect((await planned(loop())).heard).toEqual([3]);
  });

  it('ends with the pass under way when auto starts are off', async () => {
    expect(await planned(loop(), { off: true })).toMatchObject({ heard: [3], forecasts: 0 });
  });

  it('is what its row still needs for a file a person started, up to the passes in it', async () => {
    const own = { auto: false, rowId: 'handles' };
    expect(await planned(loop(own), { left: 25 })).toMatchObject({ heard: [6], forecasts: 0 });
    expect((await planned(loop({ ...own, passesLeft: 2 }), { left: 25 })).heard).toEqual([5]);
    expect((await planned(loop({ auto: false }), { left: 25 })).heard).toEqual([]);
  });

  it('asks for no forecast without a loop or in its last pass, and outlives a failed one', async () => {
    expect(await planned(null)).toMatchObject({ heard: [], forecasts: 0 });
    expect(await planned(loop({ passesLeft: 0 }))).toMatchObject({ heard: [], forecasts: 0 });
    expect((await planned(loop(), { failing: true })).errors).toHaveLength(1);
  });
});
