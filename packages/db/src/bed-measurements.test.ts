import { randomBytes } from 'node:crypto';
import type { BedMeasurement } from '@plastic-barrel/core';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BedMeasurementRepository } from './bed-measurements.ts';
import { PrinterRepository } from './printers.ts';
import {
  createTestDatabase,
  createTestFiles,
  type TestDatabase,
  type TestFiles,
} from './test-db.ts';

const now = new Date('2026-10-26T12:00:00Z');

let test: TestDatabase;

let storage: TestFiles;
let measurements: BedMeasurementRepository;
let printers: PrinterRepository;
let mittens: string;
let socks: string;

const at = (time: string) => new Date(`2026-10-27T${time}:00Z`);

const matrix = [
  [0.012, -0.034, 0.101],
  [0.0, 0.05, -0.02],
];

function measurement(
  printerId: string,
  overrides: Partial<Omit<BedMeasurement, 'id'>> = {},
): Omit<BedMeasurement, 'id'> {
  return {
    printerId,
    kind: 'controlled',
    outcome: 'done',
    trigger: 'manual',
    startedAt: at('10:00'),
    durationS: 900,
    bedTemperatureC: 60,
    nozzleTemperatureC: null,
    matrix,
    min: [10, 20],
    max: [210, 220],
    deviationMm: 0.135,
    limitMm: 0.5,
    error: null,
    ...overrides,
  };
}

beforeAll(async () => {
  test = await createTestDatabase();
  measurements = new BedMeasurementRepository(test.db);
  storage = await createTestFiles(test.db);
  printers = new PrinterRepository(test.db, randomBytes(32), storage.files);
  const create = (name: string) =>
    printers.create({ name, adapter: 'moonraker', baseUrl: 'http://cat.local', apiKey: null });
  mittens = (await create('Mittens')).id;
  socks = (await create('Socks')).id;
});

afterAll(async () => {
  await test?.drop();
  await storage?.remove();
});

describe('BedMeasurementRepository', () => {
  it('keeps the matrix and the area through a round trip', async () => {
    const luna = (
      await printers.create({
        name: 'Luna',
        adapter: 'moonraker',
        baseUrl: 'http://cat.local',
        apiKey: null,
      })
    ).id;
    const id = await measurements.add(measurement(luna));
    const { controlled } = await measurements.latest(luna);
    expect(controlled).toEqual({ ...measurement(luna), id });
  });

  it('keeps a measurement that failed without points', async () => {
    const whiskers = (
      await printers.create({
        name: 'Whiskers',
        adapter: 'moonraker',
        baseUrl: 'http://cat.local',
        apiKey: null,
      })
    ).id;
    const failed = measurement(whiskers, {
      kind: 'quick',
      outcome: 'failed',
      trigger: null,
      durationS: null,
      bedTemperatureC: null,
      matrix: null,
      min: null,
      max: null,
      deviationMm: null,
      limitMm: null,
      error: 'Probe triggered prior to movement',
    });
    const id = await measurements.add(failed);
    expect((await measurements.latest(whiskers)).quick).toEqual({ ...failed, id });
  });

  it('returns the latest of each kind and ignores failed rows for done', async () => {
    const tiger = (
      await printers.create({
        name: 'Tiger',
        adapter: 'moonraker',
        baseUrl: 'http://cat.local',
        apiKey: null,
      })
    ).id;
    expect(await measurements.latest(tiger)).toEqual({
      quick: null,
      controlled: null,
      done: { quick: null, controlled: null },
    });

    await measurements.add(measurement(tiger, { startedAt: at('08:00') }));
    const quickDone = await measurements.add(
      measurement(tiger, { kind: 'quick', trigger: null, startedAt: at('09:00') }),
    );
    const controlledNew = await measurements.add(measurement(tiger, { startedAt: at('10:00') }));
    const quickFailed = await measurements.add(
      measurement(tiger, {
        kind: 'quick',
        outcome: 'failed',
        trigger: null,
        matrix: null,
        min: null,
        max: null,
        deviationMm: null,
        error: 'Timeout',
        startedAt: at('11:00'),
      }),
    );
    const controlledInterrupted = await measurements.add(
      measurement(tiger, { outcome: 'interrupted', startedAt: at('12:00'), matrix: null }),
    );

    const latest = await measurements.latest(tiger);
    expect(latest.quick?.id).toBe(quickFailed);
    expect(latest.controlled?.id).toBe(controlledInterrupted);
    expect(latest.done.quick?.id).toBe(quickDone);
    expect(latest.done.controlled?.id).toBe(controlledNew);
    expect(latest.done.controlled?.matrix).toEqual(matrix);

    // Another printer's rows never leak in.
    expect(await measurements.latest(socks)).toEqual({
      quick: null,
      controlled: null,
      done: { quick: null, controlled: null },
    });
  });

  it('gives the newest mesh of each kind with its points, skipping runs without one', async () => {
    const nala = (
      await printers.create({
        name: 'Nala',
        adapter: 'moonraker',
        baseUrl: 'http://cat.local',
        apiKey: null,
      })
    ).id;
    expect(await measurements.latestMeshes(nala)).toEqual({ quick: null, controlled: null });

    const quickMesh = [
      [0.02, 0.01],
      [-0.01, 0.03],
    ];
    const controlledOld = await measurements.add(measurement(nala, { startedAt: at('08:00') }));
    const quickDone = await measurements.add(
      measurement(nala, {
        kind: 'quick',
        trigger: null,
        startedAt: at('09:00'),
        matrix: quickMesh,
      }),
    );
    // A failed and an interrupted run carry no mesh, so they never stand in for the last one.
    await measurements.add(
      measurement(nala, {
        kind: 'quick',
        outcome: 'failed',
        trigger: null,
        matrix: null,
        min: null,
        max: null,
        deviationMm: null,
        error: 'Timeout',
        startedAt: at('11:00'),
      }),
    );
    await measurements.add(
      measurement(nala, { outcome: 'interrupted', startedAt: at('12:00'), matrix: null }),
    );

    const meshes = await measurements.latestMeshes(nala);
    expect(meshes.controlled).toMatchObject({
      id: controlledOld,
      matrix,
      min: [10, 20],
      max: [210, 220],
    });
    expect(meshes.quick).toMatchObject({ id: quickDone, matrix: quickMesh });
    expect(await measurements.latestMeshes(socks)).toEqual({ quick: null, controlled: null });
  });

  it('lists newest first by since, before, kind and limit, without points', async () => {
    const cleo = (
      await printers.create({
        name: 'Cleo',
        adapter: 'moonraker',
        baseUrl: 'http://cat.local',
        apiKey: null,
      })
    ).id;
    const first = await measurements.add(measurement(cleo, { startedAt: at('08:00') }));
    const second = await measurements.add(
      measurement(cleo, { kind: 'quick', trigger: null, startedAt: at('09:00') }),
    );
    const third = await measurements.add(measurement(cleo, { startedAt: at('10:00') }));
    const fourth = await measurements.add(measurement(cleo, { startedAt: at('11:00') }));

    const all = await measurements.list(cleo, { since: at('00:00'), limit: 10 });
    expect(all.map((row) => row.id)).toEqual([fourth, third, second, first]);
    expect(all[0]).toEqual({
      id: fourth,
      printerId: cleo,
      kind: 'controlled',
      outcome: 'done',
      trigger: 'manual',
      startedAt: at('11:00'),
      durationS: 900,
      bedTemperatureC: 60,
      nozzleTemperatureC: null,
      deviationMm: 0.135,
      limitMm: 0.5,
      error: null,
    });

    const since = await measurements.list(cleo, { since: at('09:00'), limit: 10 });
    expect(since.map((row) => row.id)).toEqual([fourth, third, second]);

    const before = await measurements.list(cleo, {
      since: at('00:00'),
      before: at('10:00'),
      limit: 10,
    });
    expect(before.map((row) => row.id)).toEqual([second, first]);

    const quick = await measurements.list(cleo, { since: at('00:00'), kind: 'quick', limit: 10 });
    expect(quick.map((row) => row.id)).toEqual([second]);

    const limited = await measurements.list(cleo, { since: at('00:00'), limit: 2 });
    expect(limited.map((row) => row.id)).toEqual([fourth, third]);
  });

  it('forgets the measurements of a deleted printer', async () => {
    const pounce = (
      await printers.create({
        name: 'Pounce',
        adapter: 'moonraker',
        baseUrl: 'http://cat.local',
        apiKey: null,
      })
    ).id;
    await measurements.add(measurement(pounce));
    await printers.archive(pounce, { at: now });
    await printers.deleteArchived(pounce, now);
    expect(await measurements.list(pounce, { since: at('00:00'), limit: 10 })).toEqual([]);
    expect(await measurements.latest(pounce)).toEqual({
      quick: null,
      controlled: null,
      done: { quick: null, controlled: null },
    });
  });

  it('rejects a kind, outcome or trigger the table does not know', async () => {
    const row = {
      printer_id: mittens,
      kind: 'quick',
      outcome: 'done',
      trigger: null,
      started_at: at('10:00'),
    };
    const insert = (values: Record<string, unknown>) =>
      sql`insert into bed_measurements (printer_id, kind, outcome, trigger, started_at)
        values (${values.printer_id}, ${values.kind}, ${values.outcome}, ${values.trigger}, ${values.started_at})`.execute(
        test.db,
      );
    await expect(insert({ ...row, kind: 'sloppy' })).rejects.toThrow(/check/);
    await expect(insert({ ...row, outcome: 'maybe' })).rejects.toThrow(/check/);
    await expect(insert({ ...row, trigger: 'whim' })).rejects.toThrow(/check/);
    await expect(insert(row)).resolves.toBeDefined();
  });

  it('lists the durations of finished controlled measurements, newest first', async () => {
    const oreo = (
      await printers.create({
        name: 'Oreo',
        adapter: 'moonraker',
        baseUrl: 'http://cat.local',
        apiKey: null,
      })
    ).id;
    await measurements.add(measurement(oreo, { startedAt: at('06:00'), durationS: 500 }));
    await measurements.add(measurement(oreo, { startedAt: at('07:00'), durationS: 700 }));
    await measurements.add(
      measurement(oreo, { kind: 'quick', trigger: null, startedAt: at('08:00'), durationS: 30 }),
    );
    await measurements.add(
      measurement(oreo, { outcome: 'failed', startedAt: at('09:00'), durationS: 40 }),
    );
    await measurements.add(
      measurement(oreo, { outcome: 'interrupted', startedAt: at('10:00'), durationS: 50 }),
    );
    await measurements.add(measurement(oreo, { startedAt: at('11:00'), durationS: 900 }));
    // A done run that recorded no duration says nothing about how long a run takes.
    await measurements.add(measurement(oreo, { startedAt: at('12:00'), durationS: null }));

    expect(await measurements.recentDurationsS(oreo, 10)).toEqual([900, 700, 500]);
    expect(await measurements.recentDurationsS(oreo, 2)).toEqual([900, 700]);
    expect(await measurements.recentDurationsS(socks, 10)).toEqual([]);
  });
});
