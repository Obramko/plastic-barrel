import { FakeClock, type PrinterView, type PrintRun } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import { ForecastRunner } from './forecast-runner.ts';
import type { PlayerSnapshot } from './player-input.ts';
import { timeBars } from './time-bars.ts';

const CAT_ROOM = 'cat-room';
const at = (time: string) => new Date(`2026-11-25T${time}:00Z`);

function run(id: string, printerId: string, change: Partial<PrintRun>): PrintRun {
  return {
    id,
    printerId,
    printerName: printerId,
    versionId: null,
    source: 'player',
    startedBy: null,
    path: 'wand-handles.gcode',
    jobId: null,
    state: 'printing',
    outcome: null,
    reason: null,
    yields: {},
    allocation: [],
    slots: [],
    spoolChanges: [],
    changesPassed: 0,
    atChange: false,
    overrides: {},
    rejects: {},
    excludedObjects: null,
    details: null,
    printedS: null,
    nozzleTargets: {},
    reachedAt: { printing: at('08:00') },
    settledAt: null,
    createdAt: at('08:00'),
    ...change,
  } as PrintRun;
}

function bars(runs: PrintRun[], busy: Map<string, Date>) {
  const views = ['whiskers', 'mittens'].map(
    (id) =>
      ({
        id,
        name: id,
        mode: 'auto',
        location: { id: CAT_ROOM },
        endsAt: at('10:10'),
      }) as unknown as PrinterView,
  );
  const snapshot = {
    input: { now: at('09:00'), locations: new Map(), queues: new Map() },
    auto: [],
    busy,
  } as unknown as PlayerSnapshot;
  return timeBars(
    {
      clock: new FakeClock(at('09:00')),
      forecasts: new ForecastRunner(),
      snapshot: async () => snapshot,
      presenceAt: async () => [
        { locationId: CAT_ROOM, userId: null, from: at('08:00'), to: at('18:00') },
      ],
      farmZone: async () => 'UTC',
      locations: { get: async () => ({ id: CAT_ROOM, timeZone: null }) as never },
      farm: { views: () => views },
      runs: { since: async () => runs },
      plates: { list: async () => [] },
      queues: { list: async () => [] },
    },
    CAT_ROOM,
  );
}

describe('the time bars’ runs (scheduler rethink spec 14.2)', () => {
  it('a print going on says when the visit forecast clears it, as the forecast plays it', async () => {
    const result = await bars([run('run-1', 'whiskers', {})], new Map([['whiskers', at('10:25')]]));
    expect(result?.runs).toEqual([
      expect.objectContaining({ runId: 'run-1', endsAt: at('10:10'), clearedAt: at('10:25') }),
    ]);
  });

  it('a plate that waits for a person is cleared by the visit; a cleared one is not', async () => {
    const result = await bars(
      [
        run('run-1', 'mittens', {
          state: 'ended',
          reachedAt: { printing: at('06:00'), ended: at('07:30') },
          settledAt: at('08:05'),
        }),
        run('run-2', 'mittens', {
          state: 'ended',
          reachedAt: { printing: at('08:10'), ended: at('08:50') },
        }),
      ],
      new Map([['mittens', at('09:20')]]),
    );
    expect(result?.runs.map((one) => [one.runId, one.clearedAt])).toEqual([
      ['run-1', null],
      ['run-2', at('09:20')],
    ]);
  });
});
