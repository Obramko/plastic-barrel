import { randomBytes } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
let ginger: string;

const since = new Date('2026-12-01T00:00:00Z');
const until = new Date('2026-12-02T00:00:00Z');
const H = 3600;
const at = (time: string) => new Date(`2026-12-01T${time}:00Z`);

/** A run on the printer: `ended` and `settled` are times of the day the period covers. */
async function run(
  printerId: string,
  fields: {
    created: string;
    ended?: string;
    settled?: string;
    state?: 'printing' | 'paused' | 'ended';
  },
) {
  const state = fields.state ?? (fields.ended === undefined ? 'printing' : 'ended');
  const reached = fields.ended === undefined ? {} : { ended: at(fields.ended).toISOString() };
  await sql`insert into print_runs
    (printer_id, printer_name, source, state, outcome, yields, reached_at, created_at, settled_at)
    values (${printerId}, 'cat', 'manager', ${state}, ${state === 'ended' ? 'complete' : null},
      '{"mouse": 4}'::jsonb, ${JSON.stringify(reached)}::jsonb, ${at(fields.created)},
      ${fields.settled === undefined ? null : at(fields.settled)})`.execute(test.db);
}

async function pause(printerId: string, from: string, to: string) {
  await sql`insert into printer_log (printer_id, condition, severity, raised_at, cleared_at)
    values (${printerId}, 'paused', 'info', ${at(from)}, ${at(to)})`.execute(test.db);
}

async function down(printerId: string, kind: string, from: string, to: string | null) {
  await sql`insert into printer_downtime (printer_id, kind, started_at, ended_at)
    values (${printerId}, ${kind}, ${at(from)}, ${to === null ? null : at(to)})`.execute(test.db);
}

async function bed(
  printerId: string,
  fields: {
    kind: 'quick' | 'controlled';
    started: Date;
    durationS?: number;
    deviationMm?: number;
    outcome?: 'done' | 'failed';
  },
) {
  await sql`insert into bed_measurements
    (printer_id, kind, outcome, trigger, started_at, duration_s, deviation_mm)
    values (${printerId}, ${fields.kind}, ${fields.outcome ?? 'done'},
      ${fields.kind === 'controlled' ? 'automatic' : null}, ${fields.started},
      ${fields.durationS ?? null}, ${fields.deviationMm ?? null})`.execute(test.db);
}

beforeAll(async () => {
  test = await createTestDatabase();
  storage = await createTestFiles(test.db);
  stats = new PrinterStatsRepository(test.db);
  const printers = new PrinterRepository(test.db, randomBytes(32), storage.files);
  const create = async (name: string, added: Date) => {
    const { id } = await printers.create({
      name,
      adapter: 'moonraker',
      baseUrl: 'http://cat.local',
      apiKey: null,
    });
    await sql`update printers set created_at = ${added} where id = ${id}`.execute(test.db);
    return id;
  };
  const earlier = new Date('2026-11-01T00:00:00Z');
  tiger = await create('Tiger', earlier);
  luna = await create('Luna', at('18:00'));
  mittens = await create('Mittens', earlier);
  ginger = await create('Ginger', earlier);
  await sql`update printers set archived_at = ${earlier} where id = ${ginger}`.execute(test.db);
});

afterAll(async () => {
  await test?.drop();
  await storage?.remove();
});

describe('PrinterStatsRepository.time', () => {
  it('splits the period into printing, waiting for a person, unavailable and idle', async () => {
    // Prints 00:00-06:00 with a pause 02:00-03:00; its plate waits until 07:00.
    await run(tiger, { created: '00:00', ended: '06:00', settled: '07:00' });
    await pause(tiger, '02:00', '03:00');
    // Offline 07:00-08:30: the next run's start at 08:00 counts as printing.
    await down(tiger, 'offline', '07:00', '08:30');
    // Prints 08:00-10:00, cleared at 11:00, then idle until the next run at 12:00.
    await run(tiger, { created: '08:00', ended: '10:00', settled: '11:00' });
    await run(tiger, { created: '12:00' });

    // Added at 18:00, out of service from 22:00 on.
    await down(luna, 'out_of_service', '22:00', null);

    // Prints from 20:00 and stands paused since 22:00.
    await run(mittens, { created: '20:00', state: 'paused' });
    await sql`update printers set paused_at = ${at('22:00')} where id = ${mittens}`.execute(
      test.db,
    );

    const time = await stats.time(since, until);

    expect(time.get(tiger)).toEqual({
      periodS: 24 * H,
      printingS: 19 * H,
      waitingS: 3 * H,
      unavailableS: 1 * H,
      idleS: 1 * H,
    });
    expect(time.get(luna)).toEqual({
      periodS: 6 * H,
      printingS: 0,
      waitingS: 0,
      unavailableS: 2 * H,
      idleS: 4 * H,
    });
    expect(time.get(mittens)).toEqual({
      periodS: 24 * H,
      printingS: 2 * H,
      waitingS: 2 * H,
      unavailableS: 0,
      idleS: 20 * H,
    });
    // Archived printers are left out.
    expect(time.has(ginger)).toBe(false);
  });

  it('carries an open pause into a later period', async () => {
    const cat = mittens;
    const time = await stats.time(
      new Date('2026-12-03T00:00:00Z'),
      new Date('2026-12-03T06:00:00Z'),
    );
    expect(time.get(cat)).toEqual({
      periodS: 6 * H,
      printingS: 0,
      // The paused run is still open: its pause goes on.
      waitingS: 6 * H,
      unavailableS: 0,
      idleS: 0,
    });
  });
});

describe('PrinterStatsRepository.bed', () => {
  it('takes the median of the last five measurements and the drift of the period', async () => {
    const day = (d: number, h = 0) => new Date(Date.UTC(2026, 10, d, h));
    // Six controlled measurements: the oldest is not among the last five. A failed one is left out.
    for (const [d, durationS] of [
      [10, 900],
      [12, 200],
      [14, 210],
      [16, 250],
      [18, 240],
      [20, 230],
    ] as const) {
      await bed(tiger, { kind: 'controlled', started: day(d), durationS, deviationMm: 0.05 });
    }
    await bed(tiger, { kind: 'controlled', started: day(21), durationS: 50, outcome: 'failed' });
    // In the period: 0.12 first, 0.21 last; quick meshes do not mix in.
    await bed(tiger, {
      kind: 'controlled',
      started: day(25, 5),
      durationS: 220,
      deviationMm: 0.12,
    });
    await bed(tiger, {
      kind: 'controlled',
      started: day(28, 20),
      durationS: 260,
      deviationMm: 0.21,
    });
    await bed(tiger, { kind: 'quick', started: day(27), durationS: 90, deviationMm: 0.5 });

    // Only quick meshes: no measurement time, the drift from them.
    await bed(luna, { kind: 'quick', started: day(25), durationS: 80, deviationMm: 0.3 });
    await bed(luna, { kind: 'quick', started: day(29), durationS: 80, deviationMm: 0.25 });

    // One controlled measurement in the period: no drift.
    await bed(mittens, { kind: 'controlled', started: day(26), durationS: 300, deviationMm: 0.1 });

    const beds = await stats.bed(day(24));

    // The last five done: 250, 240, 230, 220, 260.
    expect(beds.get(tiger)).toEqual({ measureS: 240, firstMm: 0.12, lastMm: 0.21 });
    expect(beds.get(luna)).toEqual({ measureS: null, firstMm: 0.3, lastMm: 0.25 });
    expect(beds.get(mittens)).toEqual({ measureS: 300, firstMm: null, lastMm: null });
  });
});
