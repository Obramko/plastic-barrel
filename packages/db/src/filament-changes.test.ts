import type { FilamentChange } from '@plastic-barrel/core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { FilamentChangeRepository } from './filament-changes.ts';
import { createTestDatabase, type TestDatabase } from './test-db.ts';

let test: TestDatabase;
let changes: FilamentChangeRepository;

beforeAll(async () => {
  test = await createTestDatabase();
  changes = new FilamentChangeRepository(test.db);
});

afterAll(async () => {
  await test?.drop();
});

it('keeps one change per printer, and none once the change or the printer is gone', async () => {
  const simba = await test.db
    .insertInto('printers')
    .values({ name: 'Simba', adapter: 'moonraker', base_url: 'http://127.0.0.1:1' } as never)
    .returning('id')
    .executeTakeFirstOrThrow();
  const at = new Date('2026-12-22T10:00:00Z');
  const change: FilamentChange = {
    printerId: simba.id,
    tool: 1,
    step: 'unload',
    failure: null,
    attempt: 1,
    tempC: 220,
    foundC: 0,
    inPause: false,
    fromAuto: true,
    spool: {
      id: '7',
      filamentId: '3',
      filamentName: 'Cat PLA Pink',
      vendor: null,
      material: 'PLA',
      colourHex: '#ff88aa',
      multiColourHexes: null,
      multiColourKind: null,
      comment: null,
    },
    takeFromPrinterId: null,
    recorded: false,
    oldOut: false,
    sensorLoaded: false,
    heatOff: false,
    startedAt: at,
    startedBy: { userId: null, name: 'Ann', via: 'web' },
    actedAt: at,
  };
  await changes.save(change);
  expect(await changes.list()).toEqual([change]);
  const next: FilamentChange = { ...change, step: 'pull', spool: null, sensorLoaded: true };
  await changes.save(next);
  expect(await changes.list()).toEqual([next]);
  await changes.remove(simba.id);
  expect(await changes.list()).toEqual([]);
});
