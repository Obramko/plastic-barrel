import { randomBytes } from 'node:crypto';
import { FakeClock } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FilamentCurveRepository } from './filament-curves.ts';
import { type NewRun, PrintRunRepository } from './print-runs.ts';
import { PrinterRepository } from './printers.ts';
import {
  createTestDatabase,
  createTestFiles,
  type SeededCatalog,
  seedCatalog,
  type TestDatabase,
  type TestFiles,
} from './test-db.ts';

let test: TestDatabase;
let storage: TestFiles;
let runs: PrintRunRepository;
let curves: FilamentCurveRepository;
let seeded: SeededCatalog;
let versionId: string;
let socks: string;
const clock = new FakeClock(new Date('2026-11-12T10:00:00Z'));

function newRun(change: Partial<NewRun> = {}): NewRun {
  return {
    printerId: socks,
    printerName: 'Socks',
    versionId,
    source: 'manager',
    startedBy: null,
    path: 'Cat Café/Wand handles x4 v1.gcode',
    state: 'printing',
    yields: { [seeded.parts.handle]: 4 },
    allocation: [],
    slots: [],
    overrides: { block: null, overBudget: false },
    at: clock.now(),
    ...change,
  };
}

const at = (minutes: number) => new Date(clock.now().getTime() + minutes * 60_000);
const complete = (minutes: number) => ({ outcome: 'complete' as const, at: at(minutes) });

beforeAll(async () => {
  test = await createTestDatabase();
  storage = await createTestFiles(test.db);
  runs = new PrintRunRepository(test.db);
  curves = new FilamentCurveRepository(test.db);
  const printers = new PrinterRepository(test.db, randomBytes(32), storage.files);
  socks = (
    await printers.create({
      name: 'Socks',
      adapter: 'moonraker',
      baseUrl: 'http://127.0.0.1:1',
      apiKey: null,
    })
  ).id;
  seeded = await seedCatalog(test.db, storage.files);
  versionId = (
    await test.db
      .selectFrom('plate_versions')
      .select('id')
      .where('plate_id', '=', seeded.plates.handles)
      .executeTakeFirstOrThrow()
  ).id;
});

afterAll(async () => {
  await storage?.remove();
  await test?.drop();
});

describe('FilamentCurveRepository', () => {
  it('keeps the points a run records, in order', async () => {
    const run = await runs.create(newRun());
    expect(await curves.curve(run.id)).toEqual([]);
    await curves.addPoint(run.id, { s: 310, mm: 61.5, tool: null });
    await curves.addPoint(run.id, { s: 370, mm: 180, tool: 1 });
    expect(await curves.curve(run.id)).toEqual([
      { s: 310, mm: 61.5, tool: null },
      { s: 370, mm: 180, tool: 1 },
    ]);
    await runs.setState(run.id, 'ended', at(1), { outcome: 'cancelled' });
  });

  it("gives a version's curves from its last five complete runs that skipped nothing, newest first", async () => {
    for (let i = 0; i < 7; i += 1) {
      const run = await runs.create(newRun({ at: at(i), ended: complete(i) }));
      await curves.addPoint(run.id, { s: 0, mm: 61, tool: null });
      await curves.addPoint(run.id, { s: 60, mm: 100 + i, tool: null });
    }
    const skipped = await runs.create(newRun({ at: at(8), ended: complete(8) }));
    await curves.addPoint(skipped.id, { s: 0, mm: 61, tool: null });
    await runs.setExcluded(skipped.id, ['feather clip A']);
    // The record of a file that repeats its plate spans its passes.
    const loop = { pass: 1, markMm: 0, markS: 0 };
    const repeated = await runs.create(newRun({ at: at(8), ended: complete(8), loop }));
    await curves.addPoint(repeated.id, { s: 0, mm: 61, tool: null });
    // A complete run without a record is not counted.
    await runs.create(newRun({ at: at(9), ended: complete(9) }));

    const kept = await curves.versionCurves(versionId);
    expect(kept.map((points) => points[1]?.mm)).toEqual([106, 105, 104, 103, 102]);
  });

  it("gives a one-off file's curves from its own complete runs only", async () => {
    const uploadId = (
      await test.db
        .insertInto('plate_uploads')
        .values({
          original_name: 'Keychain cat.gcode',
          source: 'browser',
          sent_by: null,
          slicer_endpoint_id: null,
          source_printer_id: null,
          source_path: null,
          sha256: 'd'.repeat(64),
          thumbnail_sha256: null,
          analysis: '{}',
          proposal: '{}',
          reasons: [],
          state: 'one_off',
          version_id: null,
          decided_at: null,
          decided_by: null,
          slicer_plate: null,
        })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    const oneOff = (minutes: number) =>
      newRun({ versionId: null, uploadId, yields: {}, at: at(minutes), ended: complete(minutes) });
    for (const minutes of [30, 31]) {
      const run = await runs.create(oneOff(minutes));
      await curves.addPoint(run.id, { s: 0, mm: 10, tool: null });
      await curves.addPoint(run.id, { s: 60, mm: minutes, tool: null });
    }
    const failed = await runs.create(
      newRun({
        versionId: null,
        uploadId,
        yields: {},
        at: at(32),
        ended: { outcome: 'error', at: at(32) },
      }),
    );
    await curves.addPoint(failed.id, { s: 0, mm: 10, tool: null });

    const kept = await curves.uploadCurves(uploadId);
    expect(kept.map((points) => points[1]?.mm)).toEqual([31, 30]);
    expect((await curves.versionCurves(versionId)).length).toBeGreaterThan(0);
  });

  it('keeps the prediction and the runout that checked it, and lists checked ones newest first', async () => {
    const run = await runs.create(newRun({ at: at(20) }));
    const check = {
      spoolId: '57',
      filamentId: '7',
      material: 'PLA',
      tool: null,
      fromMm: 1200,
      leftMm: 30_000,
      runoutMm: null,
    };
    await curves.setCheck(run.id, check);
    expect(await curves.check(run.id)).toEqual(check);
    expect(await curves.runoutChecks()).toEqual([]);

    await curves.setCheck(run.id, { ...check, runoutMm: 32_000 });
    expect(await curves.runoutChecks()).toEqual([
      {
        filamentId: '7',
        material: 'PLA',
        fromMm: 1200,
        leftMm: 30_000,
        fullMm: null,
        runoutMm: 32_000,
      },
    ]);
  });
});
