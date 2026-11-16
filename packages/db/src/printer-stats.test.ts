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
let mittens: string;
let biscuit: string;
let whiskers: string;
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
    jobId?: string;
    source?: 'manager' | 'printer' | 'external';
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
    (printer_id, printer_name, source, state, outcome, yields, rejects, printed_s, filament_curve, created_at, settled_at, job_id)
    values (${printerId}, 'cat', ${fields.source ?? 'manager'}, ${fields.outcome === null ? 'printing' : 'ended'}, ${fields.outcome},
      ${JSON.stringify(fields.yields ?? {})}::jsonb, ${JSON.stringify(fields.rejects ?? {})}::jsonb,
      ${fields.printedS ?? null}, ${curve}::jsonb, ${new Date(fields.at)},
      ${fields.settled === false ? null : new Date(fields.at)}, ${fields.jobId ?? null})`.execute(
    test.db,
  );
}

/** A job read from the printer's own history. */
async function imported(
  printerId: string,
  jobId: string,
  fields: { at: string; status: string; printedS?: number; filamentMm?: number },
) {
  await sql`insert into printer_job_history
    (printer_id, job_id, filename, status, started_at, ended_at, printed_s, filament_mm, imported_at)
    values (${printerId}, ${jobId}, 'laser-mouse.gcode', ${fields.status}, ${new Date(fields.at)},
      ${new Date(fields.at)}, ${fields.printedS ?? null}, ${fields.filamentMm ?? null}, now())`.execute(
    test.db,
  );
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
  mittens = await create('Mittens');
  biscuit = await create('Biscuit');
  whiskers = await create('Whiskers');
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

  it('counts the jobs of the printer’s own history that no run recorded, before its first run', async () => {
    // The farm's first run of Mittens, and the job the printer kept for it.
    await run(mittens, {
      at: '2026-10-20T10:00:00Z',
      outcome: 'complete',
      printedS: 7200,
      filamentMm: 12000,
      jobId: '000010',
    });
    await imported(mittens, '000010', {
      at: '2026-10-20T10:00:00Z',
      status: 'completed',
      printedS: 7100,
      filamentMm: 11900,
    });
    // Before the period: mileage only.
    await imported(mittens, '000001', {
      at: '2026-08-01T10:00:00Z',
      status: 'completed',
      printedS: 3600,
      filamentMm: 5000,
    });
    // In the period, before the farm followed the printer.
    await imported(mittens, '000002', {
      at: '2026-10-17T10:00:00Z',
      status: 'klippy_shutdown',
      printedS: 600,
      filamentMm: 800,
    });
    await imported(mittens, '000003', {
      at: '2026-10-18T10:00:00Z',
      status: 'cancelled',
      printedS: 300,
    });
    // A status this code does not know: printed time, but no outcome to count.
    await imported(mittens, '000004', {
      at: '2026-10-19T10:00:00Z',
      status: 'unknown',
      printedS: 100,
    });
    // After the first run the farm's own runs say what happened, even when one job has no run.
    await imported(mittens, '000011', {
      at: '2026-10-25T10:00:00Z',
      status: 'completed',
      printedS: 9999,
      filamentMm: 9999,
    });
    // A printer the farm has not run anything on yet: its history is all it has.
    await imported(biscuit, '000001', {
      at: '2026-11-01T10:00:00Z',
      status: 'completed',
      printedS: 1800,
      filamentMm: 2500,
    });

    const all = await stats.stats(since);
    expect(all.get(mittens)).toEqual({
      ended: 3,
      failed: 2,
      parts: 0,
      rejected: 0,
      prints: 2,
      printedS: 7200 + 3600 + 600 + 300 + 100,
      filamentMm: 12000 + 5000 + 800,
      lastCheckedAt: null,
      configChangedAt: null,
    });
    expect(all.get(biscuit)).toMatchObject({
      ended: 1,
      failed: 0,
      prints: 1,
      printedS: 1800,
      filamentMm: 2500,
    });
  });

  it('takes the filament of a run with no curve from the history job of its own job', async () => {
    // A one-off file, a file printed once from the printer's list and a print the farm did not
    // start: runs with no curve and a job of the printer's own history each.
    await run(whiskers, {
      at: '2026-10-20T10:00:00Z',
      outcome: 'complete',
      printedS: 3000,
      jobId: 'one-off',
    });
    await imported(whiskers, 'one-off', {
      at: '2026-10-20T10:00:00Z',
      status: 'completed',
      printedS: 2990,
      filamentMm: 4000,
    });
    await run(whiskers, {
      at: '2026-10-21T10:00:00Z',
      outcome: 'complete',
      printedS: 1000,
      jobId: 'print-once',
    });
    await imported(whiskers, 'print-once', {
      at: '2026-10-21T10:00:00Z',
      status: 'completed',
      printedS: 990,
      filamentMm: 2000,
    });
    await run(whiskers, {
      at: '2026-10-22T10:00:00Z',
      outcome: 'complete',
      printedS: 500,
      source: 'external',
      jobId: 'external',
    });
    await imported(whiskers, 'external', {
      at: '2026-10-22T10:00:00Z',
      status: 'completed',
      printedS: 490,
      filamentMm: 1000,
    });
    // A version's run has a curve: that, and not its history job, is its filament, once.
    await run(whiskers, {
      at: '2026-10-23T10:00:00Z',
      outcome: 'complete',
      printedS: 700,
      filamentMm: 6000,
      jobId: 'version',
    });
    await imported(whiskers, 'version', {
      at: '2026-10-23T10:00:00Z',
      status: 'completed',
      printedS: 690,
      filamentMm: 5900,
    });
    // No curve and no history job of its own job, or no job at all: it adds nothing.
    await run(whiskers, { at: '2026-10-24T10:00:00Z', outcome: 'complete', jobId: 'lost' });
    await run(whiskers, { at: '2026-10-25T10:00:00Z', outcome: 'complete' });

    const one = (await stats.stats(since)).get(whiskers);
    expect(one).toMatchObject({
      ended: 6,
      prints: 6,
      printedS: 3000 + 1000 + 500 + 700,
      filamentMm: 4000 + 2000 + 1000 + 6000,
    });
  });
});
