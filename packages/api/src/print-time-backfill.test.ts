import { type NewRun, SystemStateRepository } from '@plastic-barrel/db';
import { type SeededCatalog, seedCatalog } from '@plastic-barrel/db/testing';
import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrintTimeBackfill } from './print-time-backfill.ts';
import { createTestApp, type TestApp } from './test-app.ts';

let t: TestApp;
let seeded: SeededCatalog;
let versionId: string;
let system: SystemStateRepository;
const sims: MoonrakerSim[] = [];
const errors: unknown[] = [];

const PATH = 'Cat Café/Wand handles x4 v1.gcode';
const HOUR = 3_600_000;

async function until(what: string, check: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/**
 * A printer on a simulator of its own, in sight with Klipper not ready yet, so it has not come back:
 * `ready` brings it back, and its come-back work has run when that answers.
 */
async function newPrinter(name: string): Promise<{
  id: string;
  sim: MoonrakerSim;
  ready: () => Promise<void>;
}> {
  const sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
  sims.push(sim);
  sim.setTime(t.clock.now());
  sim.setKlippy('disconnected');
  const printer = await t.printers.create({
    name,
    adapter: 'moonraker',
    baseUrl: sim.url,
    apiKey: 'cat-key',
  });
  const id = printer.id;
  await t.farm.reload(id);
  await until(`${name} in sight`, () => t.farm.view(id)?.snapshot.connection === 'online');
  const ready = async () => {
    sim.setKlippy('ready');
    await until(`${name} ready`, () => t.farm.view(id)?.snapshot.klippy === 'ready');
    await t.reconciler.reconcile(id);
  };
  return { id, sim, ready };
}

const at = (ms: number) => new Date(t.clock.now().getTime() - 10 * HOUR + ms);

/** A run that ended complete before print times were kept, with the job id it printed as. */
async function oldRun(printerId: string, jobId: string, minute: number): Promise<string> {
  const run: NewRun = {
    printerId,
    printerName: 'Tiger',
    versionId,
    source: 'manager',
    startedBy: null,
    path: PATH,
    state: 'printing',
    yields: { [seeded.parts.handle]: 4 },
    allocation: [],
    slots: [],
    overrides: { block: null, overBudget: false },
    at: at(minute * 60_000),
    jobId,
    ended: { outcome: 'complete', at: at(minute * 60_000 + HOUR) },
  };
  return (await t.runs.create(run)).id;
}

const printedOf = async (id: string) => (await t.runs.get(id))?.printedS;

function backfill(): PrintTimeBackfill {
  return new PrintTimeBackfill({
    farm: t.farm,
    runs: t.runs,
    system,
    onHookError: (error) => errors.push(error),
  });
}

beforeAll(async () => {
  t = await createTestApp();
  seeded = await seedCatalog(t.database.db, t.files);
  system = new SystemStateRepository(t.database.db);
  const version = await t.database.db
    .selectFrom('plate_versions')
    .select('id')
    .where('plate_id', '=', seeded.plates.handles)
    .executeTakeFirstOrThrow();
  versionId = version.id;
});

afterAll(async () => {
  await t?.close();
  for (const sim of sims) await sim.stop();
});

describe('reading print times back from the printer’s history', () => {
  it('fills the complete runs whose job the printer still has when it comes back, once', async () => {
    const { id, sim, ready } = await newPrinter('Tiger');
    sim.addHistoryJob({
      filename: PATH,
      status: 'completed',
      startedAt: at(60_000),
      endedAt: at(60_000 + HOUR),
      printedS: 3240,
    });
    sim.addHistoryJob({
      filename: PATH,
      status: 'cancelled',
      startedAt: at(3 * HOUR),
      endedAt: at(3 * HOUR + 600_000),
      printedS: 590,
    });
    const kept = await oldRun(id, '000001', 1);
    const cut = await oldRun(id, '000002', 180);
    const lost = await oldRun(id, '0000ff', 300);

    await ready();

    await until('the print time', async () => (await printedOf(kept)) === 3240);
    expect(await printedOf(cut)).toBeNull();
    expect(await printedOf(lost)).toBeNull();
    expect(await system.printTimesBackfilled(id)).toBe(true);

    const adapter = t.farm.adapter(id);
    if (adapter === null) throw new Error('No adapter');
    let asked = 0;
    adapter.jobsSince = async () => {
      asked += 1;
      return [];
    };
    await backfill().fill(id);
    expect(asked).toBe(0);
  });

  it('skips a printer that is away', async () => {
    const { id, sim, ready } = await newPrinter('Ginger');
    sim.addHistoryJob({
      filename: PATH,
      status: 'completed',
      startedAt: at(60_000),
      endedAt: at(60_000 + HOUR),
      printedS: 3300,
    });
    const run = await oldRun(id, '000001', 1);

    await backfill().fill(id);
    expect(await printedOf(run)).toBeNull();
    expect(await system.printTimesBackfilled(id)).toBe(false);

    await ready();
    await until('the print time', async () => (await printedOf(run)) === 3300);
  });

  it('a history that cannot be read is tried again later and holds nothing up', async () => {
    const { id, sim, ready } = await newPrinter('Pumpkin');
    sim.addHistoryJob({
      filename: PATH,
      status: 'completed',
      startedAt: at(60_000),
      endedAt: at(60_000 + HOUR),
      printedS: 3120,
    });
    const run = await oldRun(id, '000001', 1);
    const adapter = t.farm.adapter(id);
    if (adapter === null) throw new Error('No adapter');
    const real = adapter.jobsSince?.bind(adapter);
    adapter.jobsSince = () => Promise.reject(new Error('Moonraker is slow'));
    await ready();
    expect(await system.printTimesBackfilled(id)).toBe(false);

    errors.length = 0;
    await backfill().fill(id);
    expect(errors).toHaveLength(1);
    expect(await printedOf(run)).toBeNull();

    if (real !== undefined) adapter.jobsSince = real;
    await backfill().fill(id);
    expect(await printedOf(run)).toBe(3120);
  });
});
