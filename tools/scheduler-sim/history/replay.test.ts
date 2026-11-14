import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Clock } from '@plastic-barrel/core';
import { type Database, OrderBookStore, OrderRepository } from '@plastic-barrel/db';
import {
  createTestDatabase,
  createTestFiles,
  type SeededCatalog,
  seedCatalog,
  type TestDatabase,
  type TestFiles,
} from '@plastic-barrel/db/testing';
import type { Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { judge, type Moment, type Replay, replayStarts } from './compare.ts';
import { Farm } from './farm-at.ts';
import { type History, readExport, readHistory, writeExport } from './history.ts';
import { matchRate, writeReport } from './report.ts';

/** Monday 2 November 2026, 08:00 UTC: the first start that counts. */
const T0 = Date.parse('2026-11-02T08:00:00Z');
const at = (minutes: number) => new Date(T0 + minutes * 60_000);
const iso = (minutes: number) => at(minutes).toISOString();
const hhmm = (d: Date) => d.toISOString().slice(11, 16);
/** The id of run `n`, a uuid as the table wants. */
const runId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

interface CatRun {
  id: string;
  printer: string;
  plate: string | null;
  source: string;
  /** Minutes from T0. */
  start: number;
  end: number;
  settled: number;
  yields: Record<string, number>;
}

/**
 * A small cat farm: two printers, Tabby and Whiskers, the wand catalog of the development seed, an
 * order for feather clips at priority 1 and one for wand handles at priority 2, both made at 07:00.
 */
async function catFarm(db: Kysely<Database>, files: TestFiles['files']) {
  const seeded: SeededCatalog = await seedCatalog(db, files);
  // The catalog was made two days before the first start.
  await db
    .updateTable('plates')
    .set({ created_at: at(-48 * 60) })
    .execute();
  await db
    .updateTable('plate_versions')
    .set({ created_at: at(-48 * 60) })
    .execute();
  const clock: Clock = { now: () => at(-60) };
  const orders = new OrderRepository(db, new OrderBookStore(db, { clock }));
  for (const [name, partId, priority] of [
    ['Feather clips', seeded.parts.clipA, 1],
    ['Wand handles', seeded.parts.handle, 2],
  ] as const) {
    await orders.create(
      {
        name,
        priority,
        deadline: null,
        target: { kind: 'part', partId, count: 24 },
        batchSize: 24,
        parts: [],
      },
      { userId: null },
    );
  }
  await db
    .updateTable('orders')
    .set({ created_at: at(-60) })
    .execute();
  await db
    .updateTable('batches')
    .set({ opened_at: at(-60) })
    .execute();

  const location = await db
    .selectFrom('locations')
    .select('id')
    .where('is_default', '=', true)
    .executeTakeFirstOrThrow();
  const days = [1, 2, 3, 4, 5, 6, 7] as const;
  await db
    .insertInto('location_hours')
    .values({
      location_id: location.id,
      weekly: JSON.stringify(days.map((day) => ({ day, from: '06:00', to: '22:00' }))),
      updated_at: at(-24 * 60),
    })
    .execute();
  await db
    .insertInto('filament_profile_filaments')
    .values({ profile_id: seeded.profiles.pla, filament_id: 'cat-pla-grey' })
    .execute();

  const printers: Record<string, string> = {};
  for (const name of ['Tabby', 'Whiskers']) {
    const row = await db
      .insertInto('printers')
      .values({
        name,
        adapter: 'moonraker',
        base_url: `http://${name.toLowerCase()}.cat`,
        profile_id: seeded.printerProfileId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    printers[name] = row.id;
  }
  const queue = await db.selectFrom('queues').select('id').executeTakeFirstOrThrow();
  await db
    .insertInto('queue_printers')
    .values(Object.values(printers).map((printer_id) => ({ queue_id: queue.id, printer_id })))
    .execute();

  const versionOf = async (plateId: string) =>
    (
      await db
        .selectFrom('plate_versions')
        .select('id')
        .where('plate_id', '=', plateId)
        .orderBy('number')
        .executeTakeFirstOrThrow()
    ).id;
  const plates = seeded.plates;
  const handles = { [seeded.parts.handle]: 4 };
  const clips = { [seeded.parts.clipA]: 6, [seeded.parts.clipB]: 6 };
  const runs: CatRun[] = [
    // A test file started on the printer itself: the catalog does not know it.
    {
      id: runId(0),
      printer: 'Tabby',
      plate: null,
      source: 'printer',
      start: -180,
      end: -150,
      settled: -50,
      yields: {},
    },
    // Before any order existed.
    {
      id: runId(1),
      printer: 'Whiskers',
      plate: plates.handles,
      source: 'manager',
      start: -120,
      end: -70,
      settled: -40,
      yields: handles,
    },
    // Handles while the clips order ranks first.
    {
      id: runId(2),
      printer: 'Tabby',
      plate: plates.handles,
      source: 'manager',
      start: 0,
      end: 125,
      settled: 140,
      yields: handles,
    },
    // Clips, as the engine would.
    {
      id: runId(3),
      printer: 'Whiskers',
      plate: plates.clips,
      source: 'printer',
      start: 30,
      end: 95,
      settled: 110,
      yields: clips,
    },
  ];
  for (const run of runs) {
    const version = run.plate === null ? null : await versionOf(run.plate);
    await db
      .insertInto('print_runs')
      .values({
        id: run.id,
        printer_id: printers[run.printer] as string,
        printer_name: run.printer,
        version_id: version,
        source: run.source,
        started_by: null,
        path: run.plate === null ? 'whisker-test.gcode' : null,
        state: 'ended',
        outcome: 'complete',
        yields: JSON.stringify(run.yields),
        reached_at: JSON.stringify({
          preheating: iso(run.start),
          starting: iso(run.start + 5),
          printing: iso(run.start + 5),
          ended: iso(run.end),
        }),
        settled_at: at(run.settled),
        created_at: at(run.start),
      })
      .execute();
    await db
      .insertInto('print_run_slots')
      .values({
        run_id: run.id,
        slot: 0,
        spool_id: `spool-${run.printer}`,
        filament_id: 'cat-pla-grey',
      })
      .execute();
  }
  return { seeded, printers };
}

let test: TestDatabase;
let storage: TestFiles;
let dir: string;
let farm: Awaited<ReturnType<typeof catFarm>>;
let history: History;
let replay: Replay;

beforeAll(async () => {
  test = await createTestDatabase();
  storage = await createTestFiles(test.db);
  dir = await mkdtemp(join(tmpdir(), 'pb-replay-'));
  farm = await catFarm(test.db, storage.files);
  history = await readHistory(test.db);
  writeExport(history, dir);
  replay = replayStarts(new Farm(readExport(dir)), hhmm);
}, 60_000);

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
  await storage?.remove();
  await test?.drop();
});

const start = (id: string) => {
  const found = replay.starts.find((s) => s.runId === id);
  if (found === undefined) throw new Error(`no start ${id}`);
  return found;
};

describe('the history export', () => {
  it('reads back what the database gave, times as dates', () => {
    const back = readExport(dir);
    expect(back.runs).toEqual(history.runs);
    expect(back.runs[0]?.created_at).toBeInstanceOf(Date);
    expect(back.orders.map((o) => o.name)).toEqual(['Feather clips', 'Wand handles']);
  });

  it('reads a table the export lacks as empty', () => {
    const back = readExport(dir);
    expect(back.blocks).toEqual([]);
  });
});

describe('the replay of real starts', () => {
  it('takes every start on a printer, from the manager and from the printer itself', () => {
    expect(replay.starts.map((s) => [s.runId, s.source])).toEqual([
      [runId(0), 'printer'],
      [runId(1), 'manager'],
      [runId(2), 'manager'],
      [runId(3), 'printer'],
    ]);
  });

  it('agrees when the engine picks the plate the person started', () => {
    expect(start(runId(3))).toMatchObject({ verdict: 'agree', reason: null });
  });

  it('says the engine picks the higher-priority plate instead', () => {
    const handles = start(runId(2));
    expect(handles.verdict).toBe('other_plate');
    expect(handles.reason).toBe('priority');
    const choice = handles.moments.at(-1)?.choice;
    expect(choice?.kind === 'start' && choice.plateId).toBe(farm.seeded.plates.clips);
  });

  it("says why the person's plate was not offered", () => {
    expect(start(runId(1))).toMatchObject({ verdict: 'not_offered', reason: 'no_orders' });
  });

  it('leaves a file the catalog does not know uncompared', () => {
    expect(start(runId(0))).toMatchObject({ verdict: 'no_plate', plateName: 'whisker-test.gcode' });
  });

  it('decides again when the printer became free, and measures how late the start came', () => {
    const handles = start(runId(2));
    expect(handles.freeAt).toBe(iso(-50));
    expect(handles.moments.map((m) => m.label)).toEqual(['free', 'start']);
    const first = handles.moments[0]?.choice;
    expect(first?.kind).toBe('start');
    if (first?.kind === 'start') expect(first.heatAt).toBe(iso(-50));
    expect(handles.lateS).toBe(50 * 60);
  });

  it('counts the match over starts with a known plate', () => {
    expect(matchRate(replay.starts)).toEqual({ agree: 1, judged: 3 });
  });
});

describe('the verdict', () => {
  const moment = (over: Partial<Moment>): Moment => ({
    label: 'start',
    at: iso(0),
    choice: { kind: 'none' },
    explanation: [],
    personsOption: null,
    missing: null,
    plateElsewhere: null,
    ...over,
  });
  const started = (plateId: string): Moment['choice'] => ({
    kind: 'start',
    plateId,
    orderId: 'wands',
    rule: 'priority',
    heatAt: iso(0),
    printAt: iso(5),
    endsAt: iso(60),
    idleS: 0,
  });
  const parts = (plateId: string) => (plateId === 'mice-b' ? ['mouse'] : [plateId]);

  it('counts a plate with the same parts apart', () => {
    expect(judge('mouse', moment({ choice: started('mice-b') }), parts)).toEqual({
      verdict: 'same_parts',
      reason: null,
    });
  });

  it('tells a tie-break from idle time by the saving', () => {
    const lost = (savedS: number) =>
      moment({
        choice: started('clips'),
        personsOption: { idleS: 0, costS: 0, passed: 'same_priority', savedS },
      });
    expect(judge('handles', lost(600), parts).reason).toBe('tie_break');
    expect(judge('handles', lost(3600), parts).reason).toBe('idle');
  });

  it('names what the engine waits for', () => {
    const waits = moment({ choice: { kind: 'wait', reason: 'no_filament' } });
    expect(judge('handles', waits, parts)).toEqual({
      verdict: 'engine_waits',
      reason: 'no_filament',
    });
  });
});

describe('the report', () => {
  it('gives the match, the verdicts and a row per start', () => {
    const report = writeReport(replay, { source: 'cat farm', marks: null, timeZone: 'UTC' });
    expect(report).toContain(
      "The engine picks the person's plate for 1 of 3 starts with a known plate (33 %).",
    );
    expect(report).toContain('| `other_plate`: another plate | 1 | 25 % | priority 1 |');
    expect(report).toContain(
      '| 02/11/2026 08:00 | Tabby | manager | Wand handles x4 | Feather clips for Feather clips (priority) | other_plate: priority |',
    );
  });
});
