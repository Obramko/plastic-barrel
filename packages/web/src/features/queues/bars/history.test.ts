import { describe, expect, it } from 'vitest';
import { mergePieces, type Past, type PastRun, PIECE_MS, piecesFor } from './history.ts';

const week = (n: number, share = 0) => (n + share) * PIECE_MS;

describe('the pieces of the past', () => {
  it('are the weeks under the range, from the first print to now', () => {
    expect(piecesFor(week(10, 0.5), week(12, 0.5), week(2), week(20))).toEqual([
      week(10),
      week(11),
      week(12),
      week(20),
    ]);
    expect(piecesFor(week(0), week(3), week(2, 0.5), week(3, 0.1))).toEqual([week(2), week(3)]);
  });

  it('are the week of now alone while the forecast is on the screen', () => {
    expect(piecesFor(week(21, 0.5), week(23), week(2), week(20, 0.9))).toEqual([week(20)]);
  });

  it('give what reaches over their border once', () => {
    const run = { runId: 'run-1' } as PastRun;
    const check = {
      printerId: 'tom',
      from: '2026-11-04T00:00:00.000Z',
      to: null,
      reason: null,
      by: null,
    };
    const piece: Past = { runs: [run], checks: [check], offline: [], restarts: [], presence: [] };
    const merged = mergePieces([piece, { ...piece, runs: [run, { runId: 'run-2' } as PastRun] }]);
    expect(merged.runs.map((one) => one.runId)).toEqual(['run-1', 'run-2']);
    expect(merged.checks).toEqual([check]);
  });
});
