import { FakeClock, type Queue } from '@plastic-barrel/core';
import { expect, it } from 'vitest';
import { ForecastRunner } from './forecast-runner.ts';
import type { PlayerSnapshot } from './player-input.ts';
import { QueueOutlook, type QueueOutlookDeps } from './queue-outlook.ts';

const NOW = new Date('2026-12-23T09:00:00.000Z');
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);

it('a print nobody has to clear is ready when it ends, as the pass of a file that repeats', async () => {
  const snapshot = {
    input: { now: NOW, locations: new Map(), queues: new Map(), plates: new Map() },
    auto: [],
    waiting: new Map([['whiskers', at(75)]]),
    busyUntil: new Map([['mittens', at(40)]]),
  } as unknown as PlayerSnapshot;
  const outlook = new QueueOutlook({
    clock: new FakeClock(NOW),
    forecasts: new ForecastRunner(),
    snapshot: async () => snapshot,
  } as unknown as QueueOutlookDeps);
  const { ready } = await outlook.rowForecast([
    { rowId: 'handles', locationId: 'shelter', partIds: ['handle'] },
  ]);
  expect(ready).toEqual(
    new Map([
      ['whiskers', at(75)],
      ['mittens', at(40)],
    ]),
  );
});

it('tells a row that reached its caps from a row nothing plays', async () => {
  const row = (id: string, left: number) => ({
    id,
    done: false,
    progress: { handle: { target: 10, made: 0, printing: 10 - left, left } },
  });
  const day = { id: 'day', rows: [row('spent', 0), row('waiting', 10), row('other', 0)] };
  const snapshot = {
    input: { now: NOW, locations: new Map(), queues: new Map([['day', day]]), plates: new Map() },
    auto: [],
    waiting: new Map(),
  } as unknown as PlayerSnapshot;
  const outlook = new QueueOutlook({
    clock: new FakeClock(NOW),
    forecasts: new ForecastRunner(),
    snapshot: async () => snapshot,
  } as unknown as QueueOutlookDeps);
  const { makes } = await outlook.rowForecast(
    ['spent', 'waiting'].map((rowId) => ({ rowId, locationId: 'shelter', partIds: ['handle'] })),
  );
  expect(makes).toEqual(new Map([['spent', new Set()]]));
});

it('plays nothing for queues without a row', async () => {
  const outlook = new QueueOutlook({
    clock: new FakeClock(NOW),
    forecasts: new ForecastRunner(),
    snapshot: async () => {
      throw new Error('No forecast is needed');
    },
  } as unknown as QueueOutlookDeps);
  const ends = await outlook.ends([{ id: 'manual', rows: [] } as unknown as Queue], 'shelter');
  expect(ends).toEqual(new Map([['manual', { at: null, plates: 0, printS: 0 }]]));
});
