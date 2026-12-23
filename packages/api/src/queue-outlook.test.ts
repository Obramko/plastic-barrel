import { FakeClock } from '@plastic-barrel/core';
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
