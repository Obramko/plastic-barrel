import { randomBytes } from 'node:crypto';
import { FakeClock } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OrderRepository } from './orders.ts';
import { PlateRepository } from './plates.ts';
import { type NewRun, OpenRunError, PrintRunRepository } from './print-runs.ts';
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
let plates: PlateRepository;
let printers: PrinterRepository;
let orders: OrderRepository;
let seeded: SeededCatalog;
let versionId: string;
const clock = new FakeClock(new Date('2026-11-06T10:00:00Z'));

async function printer(name: string): Promise<string> {
  const created = await printers.create({
    name,
    adapter: 'moonraker',
    baseUrl: 'http://127.0.0.1:1',
    apiKey: null,
  });
  return created.id;
}

async function order(name: string, partId: string): Promise<string> {
  const created = await orders.create(
    { name, deadline: null, target: { kind: 'part', partId, count: 4 }, parts: [] },
    null,
  );
  return created.id;
}

function newRun(printerId: string, change: Partial<NewRun> = {}): NewRun {
  return {
    printerId,
    printerName: 'Luna',
    versionId,
    source: 'manager',
    startedBy: null,
    path: 'Cat Café/Wand handles x4 v1.gcode',
    state: 'uploading',
    yields: { [seeded.parts.handle]: 4 },
    allocation: [],
    slots: [],
    overrides: { block: null, overBudget: false },
    at: clock.now(),
    ...change,
  };
}

beforeAll(async () => {
  test = await createTestDatabase();
  storage = await createTestFiles(test.db);
  orders = new OrderRepository(test.db, clock);
  runs = new PrintRunRepository(test.db);
  plates = new PlateRepository(test.db);
  printers = new PrinterRepository(test.db, randomBytes(32), storage.files);
  seeded = await seedCatalog(test.db, storage.files);
  const version = await test.db
    .selectFrom('plate_versions')
    .select('id')
    .where('plate_id', '=', seeded.plates.handles)
    .executeTakeFirstOrThrow();
  versionId = version.id;
});

afterAll(async () => {
  await storage?.remove();
  await test?.drop();
});

describe('PrintRunRepository', () => {
  it('a run is stored with its allocation, slots and yields', async () => {
    const luna = await printer('Luna 1');
    const orderId = await order('Stored wands', seeded.parts.handle);
    const created = await runs.create(
      newRun(luna, {
        allocation: [{ orderId, partId: seeded.parts.handle, count: 4 }],
        slots: [
          { slot: 0, spoolId: '7', filamentId: '12', manual: null },
          {
            slot: 1,
            spoolId: null,
            filamentId: null,
            manual: { material: 'PLA', colour: 'pink', remainingG: null, initialG: null },
          },
        ],
        overrides: { block: { id: 'b', note: 'cat nap' }, overBudget: true },
      }),
    );
    expect(await runs.get(created.id)).toMatchObject({
      printerId: luna,
      printerName: 'Luna',
      versionId,
      source: 'manager',
      state: 'uploading',
      outcome: null,
      yields: { [seeded.parts.handle]: 4 },
      allocation: [{ orderId, partId: seeded.parts.handle, count: 4 }],
      slots: [
        { slot: 0, spoolId: '7', filamentId: '12', manual: null },
        { slot: 1, spoolId: null, filamentId: null, manual: { colour: 'pink' } },
      ],
      overrides: { block: { id: 'b', note: 'cat nap' }, overBudget: true },
      reachedAt: { uploading: clock.now() },
      settledAt: null,
    });
    expect(await runs.get(created.id)).not.toHaveProperty('uploadId');
  });

  describe('a file that repeats its plate', () => {
    const at = (minutes: number) => new Date(clock.now().getTime() + minutes * 60_000);
    const first = { pass: 1, markMm: 0, markS: 0 };

    it('is the first of its loop, and any other run has none', async () => {
      const looped = await runs.create(newRun(await printer('Loop 1'), { loop: first }));
      expect(looped.loop).toEqual({ ...first, id: looped.id, auto: true });
      const plain = await runs.create(newRun(await printer('Loop 2')));
      expect(plain).not.toHaveProperty('loop');
      const byHand = await runs.create(
        newRun(await printer('Loop 3'), { loop: first, startedVia: 'web' }),
      );
      expect(byHand.loop?.auto).toBe(false);
    });

    it('ends and settles a pass and opens the next one on the same job', async () => {
      const luna = await printer('Loop 4');
      const slot = { slot: 0, spoolId: '7', filamentId: '12', manual: null };
      const run = await runs.create(
        newRun(luna, {
          state: 'printing',
          loop: first,
          slots: [slot],
          allocation: [{ orderId: null, partId: seeded.parts.handle, count: 4 }],
        }),
      );
      await runs.setJobId(run.id, '000042');
      const loop = { id: run.id, pass: 2, markMm: 1000, markS: 3600 };
      const step = await runs.nextPass(run, {
        at: at(60),
        printedS: 3600,
        loop,
        row: null,
        settle: async () => ({ rejects: { [seeded.parts.handle]: 1 } }),
      });
      expect(step?.ended).toMatchObject({
        id: run.id,
        state: 'ended',
        outcome: 'complete',
        settledAt: at(60),
        rejects: { [seeded.parts.handle]: 1 },
      });
      expect(step?.opened).toMatchObject({
        printerId: luna,
        versionId,
        state: 'printing',
        outcome: null,
        jobId: '000042',
        yields: { [seeded.parts.handle]: 4 },
        slots: [slot],
        allocation: [{ orderId: null, partId: seeded.parts.handle, count: 4 }],
        createdAt: at(60),
        reachedAt: { printing: at(60) },
        settledAt: null,
        loop: { ...loop, auto: true },
      });
      expect(step?.opened.rejects).toEqual({});
      expect((await runs.ofLoop(run.id)).map((one) => one.loop?.pass)).toEqual([1, 2]);
      expect((await runs.open(luna))?.id).toBe(step?.opened.id);
    });

    it('is found only later: a run under way joins the loop, one that ended does not', async () => {
      const repeat = { passes: 5, from: 0.1, to: 0.9, filamentMm: 1000, inner: [] };
      const version = { id: versionId, yields: {}, slots: [{ slot: 0 }], repeat };
      const unknown = { versionId: null, source: 'external' as const, state: 'printing' as const };
      const live = await runs.create(newRun(await printer('Loop 6'), unknown));
      await runs.identify(live.id, version);
      expect((await runs.get(live.id))?.loop).toEqual({ ...first, id: live.id, auto: false });
      const over = await runs.create(
        newRun(await printer('Loop 7'), { ...unknown, ended: { outcome: 'complete', at: at(5) } }),
      );
      await runs.identify(over.id, version);
      expect(await runs.get(over.id)).not.toHaveProperty('loop');
    });

    it('changes nothing for a run that ended already', async () => {
      const luna = await printer('Loop 5');
      const run = await runs.create(newRun(luna, { state: 'printing', loop: first }));
      const next = {
        at: at(60),
        loop: { id: run.id, pass: 2, markMm: 0, markS: 0 },
        row: null,
        settle: async () => ({}),
      };
      expect(await runs.nextPass(run, next)).not.toBeNull();
      expect(await runs.nextPass(run, next)).toBeNull();
      expect(await runs.ofLoop(run.id)).toHaveLength(2);
    });
  });

  describe('a run of a one-off upload', () => {
    async function oneOffUpload(): Promise<string> {
      const row = await test.db
        .insertInto('plate_uploads')
        .values({
          original_name: 'Keychain cat.gcode',
          source: 'browser',
          sent_by: null,
          slicer_endpoint_id: null,
          source_printer_id: null,
          source_path: null,
          sha256: 'c'.repeat(64),
          thumbnail_sha256: null,
          analysis: '{}',
          proposal: '{}',
          reasons: [],
          version_id: null,
          decided_at: null,
          decided_by: null,
          slicer_plate: null,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      return row.id;
    }

    it('keeps the upload and no version, and names the uploads of open runs only', async () => {
      const [luna, mittens] = [await printer('Luna one-off'), await printer('Mittens one-off')];
      const open = await oneOffUpload();
      const done = await oneOffUpload();
      const run = await runs.create(
        newRun(luna, { versionId: null, uploadId: open, path: 'One-off/Keychain cat.gcode' }),
      );
      const ended = await runs.create(
        newRun(mittens, { versionId: null, uploadId: done, path: 'One-off/Keychain cat.gcode' }),
      );
      await runs.setState(ended.id, 'ended', clock.now(), { outcome: 'complete' });
      const stored = await test.db
        .selectFrom('print_runs')
        .select(['version_id', 'upload_id'])
        .where('id', '=', run.id)
        .executeTakeFirstOrThrow();
      expect(stored).toEqual({ version_id: null, upload_id: open });
      expect((await runs.get(run.id))?.uploadId).toBe(open);
      expect(await runs.get(ended.id)).toMatchObject({ uploadId: done, versionId: null });
      expect(await runs.openUploadIds([luna, mittens])).toEqual(new Set([open]));
      expect(await runs.openUploadIds([mittens])).toEqual(new Set());
      expect(await runs.openUploadIds([])).toEqual(new Set());
    });
  });

  it('tells when a run on each path last started on the printers asked', async () => {
    const [mittens, socks, tiger] = [
      await printer('Mittens starts'),
      await printer('Socks starts'),
      await printer('Tiger starts'),
    ];
    const at = (iso: string) => new Date(iso);
    const wand = 'Cat Café/Wand handles x4 v1.gcode';
    const mouse = 'Shared/Laser mouse shell v5.gcode';
    const start = async (printerId: string, path: string | null, iso: string) => {
      const run = await runs.create(newRun(printerId, { path, at: at(iso) }));
      await runs.setState(run.id, 'ended', at(iso), { outcome: 'complete' });
    };
    await start(mittens, wand, '2026-11-01T08:00:00Z');
    await start(mittens, wand, '2026-11-03T08:00:00Z');
    await start(socks, mouse, '2026-11-02T08:00:00Z');
    await start(socks, null, '2026-11-04T08:00:00Z');
    await start(tiger, mouse, '2026-11-05T08:00:00Z');
    expect(await runs.lastStarts([mittens, socks])).toEqual(
      new Map([
        [wand, at('2026-11-03T08:00:00Z')],
        [mouse, at('2026-11-02T08:00:00Z')],
      ]),
    );
    expect(await runs.lastStarts([])).toEqual(new Map());
  });

  it("tells the bed temperature of the printer's last print from a plate", async () => {
    const tiger = await printer('Tiger 1');
    expect(await runs.lastBedTemp(tiger)).toBeNull();
    await test.db
      .updateTable('plate_versions')
      .set({ bed_temp_c: 60 })
      .where('id', '=', versionId)
      .execute();
    await runs.create(newRun(tiger));
    expect(await runs.lastBedTemp(tiger)).toBe(60);
  });

  it('a one-off run is stored with its path and no version, yields or allocation', async () => {
    const luna = await printer('Luna 2');
    const created = await runs.create(
      newRun(luna, { versionId: null, yields: {}, path: 'calibration-cube.gcode' }),
    );
    expect(await runs.get(created.id)).toMatchObject({
      versionId: null,
      path: 'calibration-cube.gcode',
      yields: {},
      allocation: [],
    });
  });

  it('a second open run on one printer is refused', async () => {
    const luna = await printer('Luna 3');
    const first = await runs.create(newRun(luna));
    await expect(runs.create(newRun(luna))).rejects.toBeInstanceOf(OpenRunError);
    await runs.setState(first.id, 'unclear', clock.now());
    await expect(runs.create(newRun(luna))).rejects.toBeInstanceOf(OpenRunError);
    await runs.setState(first.id, 'ended', clock.now(), { outcome: 'error', reason: 'cat' });
    expect((await runs.create(newRun(luna))).state).toBe('uploading');
  });

  it('a run made from a job that has ended is never open, and keeps the job id', async () => {
    const luna = await printer('Luna 3b');
    const open = await runs.create(newRun(luna));
    const ended = new Date('2026-11-06T11:00:00Z');
    const made = await runs.create(
      newRun(luna, {
        state: 'printing',
        jobId: '0000a1',
        ended: { outcome: 'error', reason: 'Klipper shut down', at: ended },
      }),
    );
    expect(made).toMatchObject({
      state: 'ended',
      outcome: 'error',
      reason: 'Klipper shut down',
      jobId: '0000a1',
      createdAt: clock.now(),
    });
    expect(made.reachedAt).toEqual({ printing: clock.now(), ended });
    expect((await runs.open(luna))?.id).toBe(open.id);
  });

  it('an ended run keeps how long it printed, as does one made from a job that has ended', async () => {
    const luna = await printer('Luna 3c');
    const run = await runs.create(newRun(luna, { state: 'printing' }));
    expect(run.printedS).toBeNull();
    const ended = await runs.setState(run.id, 'ended', clock.now(), {
      outcome: 'complete',
      printedS: 8050,
    });
    expect(ended?.printedS).toBe(8050);
    const made = await runs.create(
      newRun(luna, {
        state: 'printing',
        jobId: '0000b2',
        ended: { outcome: 'complete', at: clock.now(), printedS: 7900 },
      }),
    );
    expect(made.printedS).toBe(7900);
  });

  it('lists complete runs of a printer whose print time is missing, and fills one', async () => {
    const mittens = await printer('Mittens 1');
    const at = (minute: number) => new Date(Date.UTC(2026, 10, 6, 10, minute));
    const ended = { outcome: 'complete' as const, at: at(30) };
    const missing = await runs.create(newRun(mittens, { at: at(1), jobId: '0000c1', ended }));
    await runs.create(
      newRun(mittens, { at: at(2), jobId: '0000c2', ended: { ...ended, printedS: 600 } }),
    );
    await runs.create(newRun(mittens, { at: at(3), ended }));
    await runs.create(
      newRun(mittens, { at: at(4), jobId: '0000c4', ended: { ...ended, outcome: 'cancelled' } }),
    );
    await runs.create(newRun(mittens, { at: at(5), jobId: '0000c5', versionId: null, ended }));
    expect(await runs.missingPrintTimes(mittens)).toEqual([
      { id: missing.id, jobId: '0000c1', createdAt: at(1) },
    ]);
    await runs.setPrintedS(missing.id, 640);
    expect((await runs.get(missing.id))?.printedS).toBe(640);
    expect(await runs.missingPrintTimes(mittens)).toEqual([]);
  });

  it("a version's print time from history is the median of its last five complete runs that skipped nothing", async () => {
    const clipsVersion = await test.db
      .selectFrom('plate_versions')
      .select('id')
      .where('plate_id', '=', seeded.plates.clips)
      .executeTakeFirstOrThrow();
    const historyS = async () => (await plates.version(clipsVersion.id))?.historyS;
    expect(await historyS()).toBeNull();

    const socks = await printer('Socks 1');
    let minute = 0;
    const finished = async (
      printedS: number,
      change: { outcome?: 'complete' | 'cancelled' | 'error'; excluded?: string[] } = {},
    ) => {
      minute += 1;
      const at = new Date(Date.UTC(2026, 10, 7, 10, minute));
      const run = await runs.create(
        newRun(socks, {
          versionId: clipsVersion.id,
          at,
          ended: { outcome: change.outcome ?? 'complete', at, printedS },
        }),
      );
      if (change.excluded !== undefined) await runs.setExcluded(run.id, change.excluded);
    };
    await finished(3600);
    expect(await historyS()).toBe(3600);
    await finished(9000);
    expect(await historyS()).toBe(6300);
    // Failed, cancelled and skipped-object prints do not count.
    await finished(100, { outcome: 'error' });
    await finished(200, { outcome: 'cancelled' });
    await finished(300, { excluded: ['feather_clip_2'] });
    expect(await historyS()).toBe(6300);
    // Only the last five count: the 9000 s print drops out.
    for (const printedS of [3000, 3100, 3200, 3300]) await finished(printedS);
    expect(await historyS()).toBe(3200);
    await finished(2900);
    expect(await historyS()).toBe(3100);
    const listed = (await plates.list()).find((plate) => plate.id === seeded.plates.clips);
    expect(listed?.versions.find((v) => v.id === clipsVersion.id)?.historyS).toBe(3100);
  });

  it('a plate was last printed when its newest complete run started', async () => {
    const mice = await test.db
      .selectFrom('plate_versions')
      .select('id')
      .where('plate_id', '=', seeded.plates.mice)
      .executeTakeFirstOrThrow();
    const lastPrintedAt = async () => (await plates.get(seeded.plates.mice))?.lastPrintedAt;
    expect(await lastPrintedAt()).toBeNull();
    const tom = await printer('Tom 1');
    const run = async (day: number, outcome: 'complete' | 'cancelled' | null) => {
      const at = new Date(Date.UTC(2026, 10, day, 9));
      await runs.create(
        newRun(tom, {
          versionId: mice.id,
          at,
          ...(outcome === null ? {} : { ended: { outcome, at, printedS: 600 } }),
        }),
      );
    };
    await run(3, 'complete');
    await run(5, 'cancelled');
    await run(6, null);
    expect(await lastPrintedAt()).toEqual(new Date(Date.UTC(2026, 10, 3, 9)));
    const listed = (await plates.list()).find((plate) => plate.id === seeded.plates.mice);
    expect(listed?.lastPrintedAt).toEqual(new Date(Date.UTC(2026, 10, 3, 9)));
  });

  it('a state records its time, and an ended run does not move again', async () => {
    const luna = await printer('Luna 4');
    const run = await runs.create(newRun(luna));
    const later = new Date('2026-11-06T10:05:00Z');
    const printing = await runs.setState(run.id, 'printing', later);
    expect(printing?.reachedAt).toEqual({ uploading: clock.now(), printing: later });
    await runs.setState(run.id, 'ended', later, { outcome: 'cancelled' });
    expect(await runs.setState(run.id, 'printing', later)).toBeNull();
    expect((await runs.get(run.id))?.state).toBe('ended');
  });

  it('a resume keeps the first printing time; paused is the latest pause', async () => {
    const tiger = await printer('Tiger Stripe');
    const run = await runs.create(newRun(tiger));
    const at = (hhmm: string) => new Date(`2026-11-06T${hhmm}:00Z`);
    await runs.setState(run.id, 'printing', at('15:28'));
    await runs.setState(run.id, 'paused', at('16:27'));
    const resumed = await runs.setState(run.id, 'printing', at('16:48'));
    expect(resumed?.reachedAt.printing).toEqual(at('15:28'));
    expect(resumed?.reachedAt.paused).toEqual(at('16:27'));
    await runs.setState(run.id, 'paused', at('17:10'));
    await runs.setState(run.id, 'printing', at('17:20'));
    const ended = await runs.setState(run.id, 'ended', at('17:30'), { outcome: 'complete' });
    expect(ended?.reachedAt).toEqual({
      uploading: clock.now(),
      printing: at('15:28'),
      paused: at('17:10'),
      ended: at('17:30'),
    });
  });

  it('open finds the printer’s open run, an unclear one too', async () => {
    const luna = await printer('Luna 5');
    expect(await runs.open(luna)).toBeNull();
    const run = await runs.create(newRun(luna));
    await runs.setState(run.id, 'unclear', clock.now());
    expect((await runs.open(luna))?.id).toBe(run.id);
    expect((await runs.openRuns()).map((open) => open.id)).toContain(run.id);
  });

  it('deleting an archived printer keeps its runs with the name', async () => {
    const luna = await printer('Luna 6');
    const run = await runs.create(newRun(luna, { printerName: 'Luna 6' }));
    await runs.setState(run.id, 'ended', clock.now(), { outcome: 'complete' });
    await printers.archive(luna, { at: clock.now() });
    await printers.deleteArchived(luna, clock.now());
    expect(await runs.get(run.id)).toMatchObject({ printerId: null, printerName: 'Luna 6' });
  });

  it('a settled run leaves the unsettled ones', async () => {
    const luna = await printer('Luna 9');
    const run = await runs.create(newRun(luna));
    await runs.setState(run.id, 'ended', clock.now(), { outcome: 'complete' });
    expect((await runs.unsettled(luna)).map((found) => found.id)).toEqual([run.id]);
    await runs.markSettled(run.id, clock.now());
    expect(await runs.unsettled(luna)).toEqual([]);
  });

  it('two settles of one run at once settle it once', async () => {
    const luna = await printer('Luna 31');
    const run = await runs.create(newRun(luna));
    await runs.setState(run.id, 'ended', clock.now(), { outcome: 'complete' });
    const both = await Promise.all([
      runs.settle(run.id, clock.now(), { rejects: { [seeded.parts.handle]: 1 } }),
      runs.settle(run.id, clock.now(), { rejects: { [seeded.parts.handle]: 2 } }),
    ]);
    expect(both.filter((settled) => settled).length).toBe(1);
  });

  it('identify leaves a run that has a version alone', async () => {
    const luna = await printer('Luna 95');
    const run = await runs.create(
      newRun(luna, { versionId: null, source: 'external', yields: {}, slots: [] }),
    );
    const bound = { id: versionId, yields: { [seeded.parts.handle]: 4 }, slots: [{ slot: 0 }] };
    await test.db.transaction().execute((trx) => runs.bind(run.id, bound, [], trx));
    await runs.identify(run.id, { id: versionId, yields: { [seeded.parts.handle]: 1 }, slots: [] });
    expect(await runs.get(run.id)).toMatchObject({
      source: 'external',
      yields: { [seeded.parts.handle]: 4 },
    });
  });

  it('the run waiting for a clear is the printer’s newest ended run, while it is unsettled', async () => {
    const luna = await printer('Luna 32');
    const complete = await runs.create(newRun(luna));
    await runs.setState(complete.id, 'ended', clock.now(), { outcome: 'complete' });
    clock.advance(60_000);
    const cancelled = await runs.create(newRun(luna));
    await runs.setState(cancelled.id, 'ended', clock.now(), { outcome: 'cancelled' });
    expect((await runs.waitingRun(luna))?.id).toBe(cancelled.id);
    expect((await runs.waitingForClear()).filter((run) => run.printerId === luna)).toEqual([
      expect.objectContaining({ id: cancelled.id }),
    ]);
    expect((await runs.unsettled(luna)).map((run) => run.id)).toEqual([complete.id, cancelled.id]);
    await runs.markSettled(cancelled.id, clock.now());
    expect(await runs.waitingRun(luna)).toBeNull();
    expect((await runs.waitingForClear()).filter((run) => run.printerId === luna)).toEqual([]);
  });

  it('a spool change is kept in order with its time', async () => {
    const luna = await printer('Luna 21');
    const run = await runs.create(newRun(luna));
    const at = new Date('2026-11-06T11:00:00Z');
    await runs.recordSpoolChange(run.id, {
      slot: 0,
      at,
      spoolId: '9',
      filamentId: '3',
      manual: null,
    });
    await runs.recordSpoolChange(run.id, {
      slot: 0,
      at,
      spoolId: '10',
      filamentId: '4',
      manual: null,
    });
    expect((await runs.get(run.id))?.spoolChanges.map((change) => change.spoolId)).toEqual([
      '9',
      '10',
    ]);
  });

  it('list filters by printer and takes the newest first', async () => {
    const luna = await printer('Luna 12');
    const first = await runs.create(newRun(luna));
    await runs.setState(first.id, 'ended', clock.now(), { outcome: 'error' });
    clock.advance(1000);
    const second = await runs.create(newRun(luna));
    expect((await runs.list({ printerId: luna, limit: 10 })).map((run) => run.id)).toEqual([
      second.id,
      first.id,
    ]);
    expect(await runs.list({ printerId: luna, limit: 1 })).toHaveLength(1);
  });

  it('since: runs of the printers that ended after the moment or still print, oldest first', async () => {
    const whiskers = await printer('Whiskers 21');
    const mittens = await printer('Mittens 21');
    const morning = new Date('2026-11-06T00:00:00Z');
    const yesterday = await runs.create(newRun(whiskers, { at: new Date('2026-11-05T12:00:00Z') }));
    await runs.setState(yesterday.id, 'ended', new Date('2026-11-05T16:00:00Z'), {
      outcome: 'complete',
    });
    const early = await runs.create(newRun(whiskers, { at: new Date('2026-11-05T22:00:00Z') }));
    await runs.setState(early.id, 'ended', new Date('2026-11-06T06:00:00Z'), {
      outcome: 'complete',
    });
    const printing = await runs.create(
      newRun(whiskers, { state: 'printing', at: new Date('2026-11-06T08:00:00Z') }),
    );
    await runs.create(newRun(mittens, { at: new Date('2026-11-06T08:00:00Z') }));
    expect((await runs.since([whiskers], morning)).map((run) => run.id)).toEqual([
      early.id,
      printing.id,
    ]);
    expect(await runs.since([], morning)).toEqual([]);
  });

  it('past: the ended runs whose print or wait to be cleared reaches into a range', async () => {
    const whiskers = await printer('Whiskers 22');
    const day = (time: string) => new Date(`2026-11-05T${time}:00Z`);
    const ended = async (from: Date, to: Date, settled: Date | null, change = {}) => {
      const run = await runs.create(newRun(whiskers, { state: 'printing', at: from, ...change }));
      await runs.setState(run.id, 'ended', to, { outcome: 'complete' });
      await test.db
        .updateTable('print_runs')
        .set({ settled_at: settled })
        .where('id', '=', run.id)
        .execute();
      return run.id;
    };
    const early = new Date('2026-11-03T08:00:00Z');
    const before = await ended(early, new Date('2026-11-03T09:00:00Z'), day('00:30'));
    // Nobody cleared it, but another print came after it: it waits no more.
    await ended(new Date('2026-11-04T08:00:00Z'), new Date('2026-11-04T09:00:00Z'), null);
    const changed = await ended(day('08:00'), day('12:00'), day('13:00'), {
      loop: { pass: 3, markMm: 0, markS: 0 },
      slots: [{ slot: 0, spoolId: '9', filamentId: '3', manual: null }],
    });
    for (const [time, spoolId] of [
      ['09:00', '14'],
      ['10:00', '15'],
    ] as const) {
      await runs.recordSpoolChange(changed, {
        slot: 0,
        at: day(time),
        spoolId,
        filamentId: '3',
        manual: null,
      });
    }
    const waits = await ended(day('14:00'), day('15:00'), null, { versionId: null });
    await runs.create(newRun(whiskers, { state: 'printing', at: day('16:00') }));

    const past = await runs.past([whiskers], day('00:00'), new Date('2026-11-06T00:00:00Z'));
    expect(past.map((run) => [run.id, run.waiting])).toEqual([
      [before, false],
      [changed, false],
      [waits, true],
    ]);
    expect(past[1]).toMatchObject({
      plateName: expect.any(String),
      startedAt: day('08:00'),
      loop: { pass: 3 },
      printed: true,
      endedAt: day('12:00'),
      yielded: 4,
      rejected: 0,
      counted: true,
      spoolChanges: [
        { slot: 0, at: day('09:00'), from: { spoolId: '9' }, to: { spoolId: '14' } },
        { slot: 0, at: day('10:00'), from: { spoolId: '14' }, to: { spoolId: '15' } },
      ],
    });
    expect(past[2]).toMatchObject({ plateName: null, slicedS: null, counted: false, loop: null });
    // The plate that waits reaches into every later range.
    const later = await runs.past([whiskers], clock.now(), new Date('2026-12-01T00:00:00Z'));
    expect(later.map((run) => run.id)).toEqual([waits]);
    expect(await runs.oldestAt([whiskers])).toEqual(early);
    expect(await runs.oldestAt([await printer('Whiskers 23')])).toBeNull();
  });

  it('a new run has no rejects, no excluded objects and no details', async () => {
    const luna = await printer('Luna 13');
    const created = await runs.create(newRun(luna));
    expect(created.rejects).toEqual({});
    expect(created).toMatchObject({ excludedObjects: null, details: null });
  });

  it('reads the outcome columns the way they are stored', async () => {
    const luna = await printer('Luna 14');
    const created = await runs.create(newRun(luna));
    await test.db
      .updateTable('print_runs')
      .set({
        rejects: JSON.stringify({ [seeded.parts.handle]: 2 }),
        excluded_objects: JSON.stringify(['handle_1', 'handle_2']),
        details: 'needs_details',
      })
      .where('id', '=', created.id)
      .execute();
    expect(await runs.get(created.id)).toMatchObject({
      rejects: { [seeded.parts.handle]: 2 },
      excludedObjects: ['handle_1', 'handle_2'],
      details: 'needs_details',
    });
  });

  it('labels a run with the parts its printer skipped', async () => {
    const luna = await printer('Luna 14b');
    const created = await runs.create(newRun(luna));
    await test.db
      .insertInto('plate_version_objects')
      .values(
        ['handle_1', 'handle_2', 'purge_line'].map((name, position) => ({
          version_id: versionId,
          position,
          name,
          outline: null,
          part_id: name === 'purge_line' ? null : seeded.parts.handle,
        })),
      )
      .execute();
    expect((await runs.labelled([created]))[0]?.excludedParts).toEqual({});
    await runs.setExcluded(created.id, ['handle_2', 'purge_line', 'laser_mouse']);
    const [labelled] = await runs.labelled([(await runs.get(created.id)) ?? created]);
    expect(labelled?.excludedParts).toEqual({ [seeded.parts.handle]: 1 });
  });

  it('reads a locked run with the transaction that holds it', async () => {
    const luna = await printer('Luna 16');
    const created = await runs.create(newRun(luna));
    const seen = await runs.locked(created.id, async (run, trx) => {
      await runs.setRejects(run.id, { [seeded.parts.handle]: 1 }, trx);
      return {
        inside: (await runs.get(run.id, trx))?.rejects,
        outside: (await runs.get(run.id))?.rejects,
      };
    });
    // The pool sees the old row until the commit; the transaction sees its own write.
    expect(seen).toEqual({ inside: { [seeded.parts.handle]: 1 }, outside: {} });
  });

  it('refuses details other than needs_details and check_rejects', async () => {
    const luna = await printer('Luna 15');
    const created = await runs.create(newRun(luna));
    await expect(
      test.db
        .updateTable('print_runs')
        .set({ details: 'purring' })
        .where('id', '=', created.id)
        .execute(),
    ).rejects.toThrow();
  });

  describe('external runs of one file', () => {
    /** A run that began as a file unknown and ended, as the manager adopts one. */
    async function external(printerId: string, path: string, change: Partial<NewRun> = {}) {
      clock.advance(1_000);
      const created = await runs.create(
        newRun(printerId, {
          versionId: null,
          source: 'external',
          path,
          state: 'printing',
          yields: {},
          ...change,
        }),
      );
      await runs.setState(created.id, 'ended', clock.now(), { outcome: 'complete' });
      return created.id;
    }

    it('sameFile lists the other ended runs of the path with no version, oldest first', async () => {
      const luna = await printer('Luna same file');
      const socks = await printer('Socks same file');
      const first = await external(luna, 'mouse_v2.gcode');
      const second = await external(luna, 'mouse_v2.gcode');
      const third = await external(luna, 'mouse_v2.gcode');
      await external(luna, 'cube.gcode');
      await external(socks, 'mouse_v2.gcode');
      const known = await external(luna, 'mouse_v2.gcode', { versionId, source: 'printer' });
      expect((await runs.sameFile(third)).map((run) => run.id)).toEqual([first, second]);
      expect((await runs.sameFile(known)).map((run) => run.id)).toEqual([first, second, third]);
    });

    it('bind gives a run its version, yields, slots and lines once, in a transaction', async () => {
      const luna = await printer('Luna bound');
      const orderId = await order('Bound wands', seeded.parts.handle);
      const id = await external(luna, 'mouse_v2.gcode', {
        slots: [{ slot: 0, spoolId: '7', filamentId: '12', manual: null }],
      });
      const version = {
        id: versionId,
        yields: { [seeded.parts.handle]: 4 },
        slots: [{ slot: 0 }, { slot: 1 }],
      };
      const lines = [{ orderId, partId: seeded.parts.handle, count: 4 }];
      const bound = await test.db
        .transaction()
        .execute((trx) => runs.bind(id, version, lines, trx));
      expect(bound).toBe(true);
      expect(await runs.get(id)).toMatchObject({
        versionId,
        source: 'external',
        yields: version.yields,
        allocation: lines,
        slots: [
          { slot: 0, spoolId: '7', filamentId: '12' },
          { slot: 1, spoolId: null },
        ],
      });
      const again = await test.db.transaction().execute((trx) => runs.bind(id, version, [], trx));
      expect(again).toBe(false);
      expect((await runs.get(id))?.allocation).toEqual(lines);
    });
  });
});
