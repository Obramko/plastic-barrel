import { randomBytes } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LocationRepository } from './locations.ts';
import { PrinterStatsRepository } from './printer-stats.ts';
import { PrinterRepository } from './printers.ts';
import {
  createTestDatabase,
  createTestFiles,
  type TestDatabase,
  type TestFiles,
} from './test-db.ts';

let test: TestDatabase;
let storage: TestFiles;
let stats: PrinterStatsRepository;
let tiger: string;
let luna: string;
let farm: string;

const since = new Date('2026-10-16T00:00:00Z');

async function run(
  printerId: string,
  fields: {
    at: string;
    outcome: 'complete' | 'cancelled' | 'error' | null;
    printedS?: number;
    filamentMm?: number;
    yields?: Record<string, number>;
    rejects?: Record<string, number>;
    settled?: boolean;
  },
) {
  const curve =
    fields.filamentMm === undefined
      ? null
      : JSON.stringify([
          [60, 60, 0],
          [600, fields.filamentMm, 0],
        ]);
  await sql`insert into print_runs
    (printer_id, printer_name, source, state, outcome, yields, rejects, printed_s, filament_curve, created_at, settled_at)
    values (${printerId}, 'cat', 'manager', ${fields.outcome === null ? 'printing' : 'ended'}, ${fields.outcome},
      ${JSON.stringify(fields.yields ?? {})}::jsonb, ${JSON.stringify(fields.rejects ?? {})}::jsonb,
      ${fields.printedS ?? null}, ${curve}::jsonb, ${new Date(fields.at)},
      ${fields.settled === false ? null : new Date(fields.at)})`.execute(test.db);
}

beforeAll(async () => {
  test = await createTestDatabase();
  storage = await createTestFiles(test.db);
  stats = new PrinterStatsRepository(test.db);
  const printers = new PrinterRepository(test.db, randomBytes(32), storage.files);
  const create = async (name: string) =>
    (
      await printers.create({
        name,
        adapter: 'moonraker',
        baseUrl: 'http://cat.local',
        apiKey: null,
      })
    ).id;
  tiger = await create('Tiger');
  luna = await create('Luna');
  farm = (await new LocationRepository(test.db).default()).id;
});

afterAll(async () => {
  await test?.drop();
  await storage?.remove();
});

describe('PrinterStatsRepository', () => {
  it('counts each printer’s runs, failures and rejects in the period, and its mileage overall', async () => {
    // Before the period: counts for mileage only.
    await run(tiger, {
      at: '2026-09-01T10:00:00Z',
      outcome: 'complete',
      printedS: 3600,
      filamentMm: 5000,
      yields: { mouse: 8 },
      rejects: { mouse: 8 },
    });
    await run(tiger, {
      at: '2026-10-20T10:00:00Z',
      outcome: 'complete',
      printedS: 7200,
      filamentMm: 12000,
      yields: { mouse: 8, wand: 2 },
      rejects: { mouse: 1 },
    });
    await run(tiger, {
      at: '2026-10-21T10:00:00Z',
      outcome: 'complete',
      printedS: 1800,
      filamentMm: 3000,
      yields: { mouse: 8 },
      rejects: {},
    });
    await run(tiger, {
      at: '2026-10-22T10:00:00Z',
      outcome: 'error',
      printedS: 600,
      yields: { mouse: 8 },
    });
    await run(tiger, { at: '2026-10-23T10:00:00Z', outcome: 'cancelled', yields: { mouse: 8 } });
    // Not settled yet: its parts are not counted, nor is an open run.
    await run(tiger, {
      at: '2026-10-24T10:00:00Z',
      outcome: 'complete',
      printedS: 900,
      yields: { mouse: 8 },
      settled: false,
    });
    await run(tiger, { at: '2026-10-25T10:00:00Z', outcome: null, yields: { mouse: 8 } });

    const all = await stats.stats(since);
    expect(all.get(tiger)).toEqual({
      ended: 5,
      failed: 2,
      parts: 18,
      rejected: 1,
      prints: 3 + 1,
      printedS: 3600 + 7200 + 1800 + 600 + 900,
      filamentMm: 20000,
      lastCheckedAt: null,
      configChangedAt: null,
    });
    expect(all.has(luna)).toBe(false);
  });

  it('knows when a person last confirmed a check and when the configuration last changed', async () => {
    const record = (at: string, kind: string) =>
      sql`insert into farm_actions (kind, printer_id, printer_name, location_id, via, at)
        values (${kind}, ${luna}, 'Luna', ${farm}, 'web', ${new Date(at)})`.execute(test.db);
    await record('2026-11-01T08:00:00Z', 'check_confirmed');
    await record('2026-11-03T08:00:00Z', 'check_confirmed');
    await record('2026-11-04T08:00:00Z', 'plate_cleared');
    // Versions are numbered in the order they are inserted.
    const version = (path: string, modified: string) =>
      sql`insert into config_versions (printer_id, path, modified_at, taken_at)
        values (${luna}, ${path}, ${new Date(modified)}, ${new Date(modified)})`.execute(test.db);
    // The first copy of a file is where the farm started, not a change.
    await version('printer.cfg', '2026-10-01T08:00:00Z');
    await version('moonraker.conf', '2026-11-05T08:00:00Z');
    await version('printer.cfg', '2026-11-02T08:00:00Z');

    const one = (await stats.stats(since)).get(luna);
    expect(one?.lastCheckedAt).toEqual(new Date('2026-11-03T08:00:00Z'));
    expect(one?.configChangedAt).toEqual(new Date('2026-11-02T08:00:00Z'));
    expect(one?.ended).toBe(0);
  });
});
