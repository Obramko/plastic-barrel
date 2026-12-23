import { FakeClock, type PrinterView, type PrintRun } from '@plastic-barrel/core';
import { playerFixtures as cats } from '@plastic-barrel/core/testing';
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

function bars(
  runs: PrintRun[],
  busy: Map<string, Date>,
  pauses: Array<{ printerId: string; from: Date; to: Date; cause: 'runout' | 'jam' | null }> = [],
  passes: PrinterView['passes'] = null,
) {
  const views = ['whiskers', 'mittens'].map(
    (id) =>
      ({
        id,
        name: id,
        mode: 'auto',
        location: { id: CAT_ROOM },
        endsAt: at('10:10'),
        passes,
        pauseCause: id === 'whiskers' ? 'jam' : null,
      }) as unknown as PrinterView,
  );
  const snapshot = {
    input: { now: at('09:00'), locations: new Map(), queues: new Map() },
    auto: [],
    busy,
    waiting: new Map(),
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
      printerLog: { pauses: async () => pauses },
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

describe('the time bars of a file that repeats its plate', () => {
  const passes = {
    number: 2,
    planned: 4,
    progress: 0.5,
    remainingS: 1200,
    endsAt: at('09:20'),
    printProgress: 0.4,
    clearsItself: true,
  };
  const loop = { id: 'run-1', pass: 2, markMm: 0, markS: 0, auto: true };

  it('its pass ends before the print does, and says which it is', async () => {
    const busy = new Map([['whiskers', at('10:25')]]);
    const [pass] = (await bars([run('run-2', 'whiskers', { loop })], busy, [], passes))?.runs ?? [];
    expect(pass).toMatchObject({
      endsAt: at('09:20'),
      clearedAt: at('10:10'),
      loop: { id: 'run-1', pass: 2, planned: 4, endsAt: at('10:10') },
    });
    const left = { ...passes, clearsItself: false };
    const waits = await bars([run('run-2', 'whiskers', { loop })], busy, [], left);
    expect(waits?.runs[0]?.clearedAt).toEqual(at('10:25'));
  });
});

describe('the time bars’ runs no visit of the snapshot takes', () => {
  it('a print that ends after the presence the snapshot knows is cleared by the visit the forecast plays', async () => {
    const now = cats.at('17:00');
    const whiskers = cats.printer('Whiskers', { queueIds: ['Day'] });
    const day = cats.queue('Day', [cats.row('Day', ['Wand handles x6'], 6)], { ends: 'here' });
    const snapshot: PlayerSnapshot = {
      input: cats.input(now, [whiskers], [day]),
      auto: [whiskers],
      busy: new Map(),
      waiting: new Map([['whiskers', cats.at('19:00', 1)]]),
      visitValues: {
        farmValues: {
          toleranceS: 20 * 60,
          intervalS: 0,
          idleAllowance: 0,
          clearMinS: 0,
          clearMaxS: 0,
          spoolChangeMaxS: 0,
        },
        people: {},
        lastVisitAt: {},
      },
    };
    const result = await timeBars(
      {
        clock: new FakeClock(now),
        forecasts: new ForecastRunner(),
        snapshot: async () => snapshot,
        presenceAt: async () =>
          [0, 1, 2].map((offset) => ({
            locationId: cats.LOCATION,
            userId: null,
            from: cats.at('08:00', offset),
            to: cats.at('18:00', offset),
          })),
        farmZone: async () => 'UTC',
        locations: { get: async () => ({ id: cats.LOCATION, timeZone: null }) as never },
        farm: {
          views: () => [
            {
              id: 'whiskers',
              name: 'Whiskers',
              mode: 'auto',
              location: { id: cats.LOCATION },
              endsAt: cats.at('19:00', 1),
              pauseCause: null,
            } as unknown as PrinterView,
          ],
        },
        runs: {
          since: async () => [
            run('run-1', 'whiskers', { reachedAt: { printing: cats.at('16:00') } }),
          ],
        },
        printerLog: { pauses: async () => [] },
        plates: { list: async () => [] },
        queues: { list: async () => [] },
      },
      cats.LOCATION,
    );
    expect(result?.runs[0]?.clearedAt).toEqual(cats.at('08:00', 2));
    expect(result?.starts[0]?.printAt).toEqual(cats.at('08:00', 2));
  });
});

describe('the time bars’ paused runs', () => {
  it('a resumed run is one bar from its first start with each pause inside it', async () => {
    const result = await bars(
      [
        run('run-1', 'whiskers', {
          state: 'ended',
          reachedAt: { printing: at('03:00'), ended: at('05:00') },
        }),
        run('run-2', 'whiskers', {
          state: 'paused',
          reachedAt: { starting: at('05:55'), printing: at('06:00'), paused: at('08:40') },
        }),
      ],
      new Map(),
      [
        { printerId: 'whiskers', from: at('04:00'), to: at('04:20'), cause: null },
        { printerId: 'mittens', from: at('06:10'), to: at('06:20'), cause: 'jam' },
        { printerId: 'whiskers', from: at('06:30'), to: at('06:50'), cause: 'runout' },
      ],
    );
    expect(result?.runs.map((one) => [one.runId, one.startedAt, one.pauses])).toEqual([
      ['run-1', at('03:00'), [{ from: at('04:00'), to: at('04:20'), cause: null }]],
      [
        'run-2',
        at('06:00'),
        [
          { from: at('06:30'), to: at('06:50'), cause: 'runout' },
          { from: at('08:40'), to: null, cause: 'jam' },
        ],
      ],
    ]);
  });
});

describe('the time bars’ bed measurements (spec 10.6)', () => {
  it('a measurement that falls due is drawn in front of the plate it holds back', async () => {
    const now = cats.at('09:00');
    const whiskers = cats.printer('Whiskers', { queueIds: ['Day'] });
    const day = cats.queue('Day', [cats.row('Day', ['Wand handles x6'], 6)], { ends: 'here' });
    const snapshot: PlayerSnapshot = {
      input: cats.input(now, [whiskers], [day]),
      auto: [whiskers],
      busy: new Map(),
      waiting: new Map(),
      measurements: new Map([
        [
          'whiskers',
          {
            lastDoneAt: cats.at('08:00', -1),
            intervalDays: 1,
            forceDays: 3,
            expectedS: 1800,
            heatUpS: 900,
          },
        ],
      ]),
      visitValues: {
        farmValues: {
          toleranceS: 20 * 60,
          intervalS: 0,
          idleAllowance: 0,
          clearMinS: 0,
          clearMaxS: 0,
          spoolChangeMaxS: 0,
        },
        people: {},
        lastVisitAt: {},
      },
    };
    const result = await timeBars(
      {
        clock: new FakeClock(now),
        forecasts: new ForecastRunner(),
        snapshot: async () => snapshot,
        presenceAt: async () => [
          { locationId: cats.LOCATION, userId: null, from: cats.at('08:00'), to: cats.at('18:00') },
        ],
        farmZone: async () => 'UTC',
        locations: { get: async () => ({ id: cats.LOCATION, timeZone: null }) as never },
        farm: { views: () => [] },
        runs: { since: async () => [] },
        printerLog: { pauses: async () => [] },
        plates: { list: async () => [] },
        queues: { list: async () => [] },
      },
      cats.LOCATION,
    );
    expect(result?.measurements).toEqual([
      { printerId: 'whiskers', from: now, to: cats.at('09:45'), forced: false },
    ]);
    expect(result?.starts[0]?.printAt).toEqual(cats.at('09:45'));
  });
});
