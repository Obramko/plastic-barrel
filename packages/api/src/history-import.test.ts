import { PrinterHistoryRepository } from '@plastic-barrel/db';
import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HistoryImport, RETRY_MS } from './history-import.ts';
import { createTestApp, type TestApp } from './test-app.ts';

let t: TestApp;
let history: PrinterHistoryRepository;
let viewer: string;
const sims: MoonrakerSim[] = [];
const errors: unknown[] = [];

const DAY = 24 * 3_600_000;

async function until(what: string, check: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/** A printer with months of prints in its own history, from before the farm knew it. */
async function newPrinter(name: string, options: { away?: boolean } = {}) {
  const sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
  sims.push(sim);
  sim.setTime(t.clock.now());
  const ago = (days: number) => new Date(t.clock.now().getTime() - days * DAY);
  sim.addHistoryJob({
    filename: 'laser-mouse.gcode',
    status: 'completed',
    startedAt: ago(90),
    endedAt: ago(89.9),
    printedS: 7200,
    filamentMm: 9000,
  });
  sim.addHistoryJob({
    filename: 'cat-wand-handle.gcode',
    status: 'klippy_shutdown',
    startedAt: ago(60),
    endedAt: ago(59.95),
    printedS: 1200,
    filamentMm: 1500,
  });
  const url = sim.url;
  if (options.away) await sim.stop();
  const printer = await t.printers.create({
    name,
    adapter: 'moonraker',
    baseUrl: url,
    apiKey: 'cat-key',
  });
  await t.farm.reload(printer.id);
  return { id: printer.id, url };
}

const imported = async (printerId: string) =>
  (
    await t.database.db
      .selectFrom('printer_job_history')
      .select(['job_id', 'status', 'printed_s', 'filament_mm'])
      .where('printer_id', '=', printerId)
      .orderBy('job_id')
      .execute()
  ).map((row) => [row.job_id, row.status, row.printed_s, row.filament_mm]);

beforeAll(async () => {
  t = await createTestApp();
  history = new PrinterHistoryRepository(t.database.db);
  await t.createUser('socks', 'meow-meow', ['viewer']);
  viewer = await t.login('socks', 'meow-meow');
});

afterAll(async () => {
  await t?.close();
  for (const sim of sims) await sim.stop();
});

describe('reading a printer’s own history into the farm', () => {
  it('reads a printer added to the farm once it is reachable, and marks it read', async () => {
    const { id } = await newPrinter('Tiger');

    await until('Tiger’s history', async () => !(await history.isDue(id)));
    expect(await imported(id)).toEqual([
      ['000001', 'completed', 7200, 9000],
      ['000002', 'klippy_shutdown', 1200, 1500],
    ]);

    // Its page shows the history in its mileage.
    const stats = await t.app.inject({
      method: 'GET',
      url: '/api/printer-stats',
      cookies: { pb_session: viewer },
    });
    const tiger = stats.json().items.find((item: { printerId: string }) => item.printerId === id);
    expect(tiger).toMatchObject({ prints: 1, printedS: 8400, filamentMm: 10500 });
  });

  it('waits for a printer that is away, and reads it when it comes back', async () => {
    const { id, url } = await newPrinter('Luna', { away: true });
    await until('Luna out of reach', () => t.farm.view(id)?.snapshot.connection !== 'connecting');
    expect(await history.isDue(id)).toBe(true);

    const back = await MoonrakerSim.start({
      apiKey: 'cat-key',
      port: Number(new URL(url).port),
    });
    sims.push(back);
    back.setTime(t.clock.now());
    back.addHistoryJob({
      filename: 'laser-mouse.gcode',
      status: 'cancelled',
      startedAt: new Date(t.clock.now().getTime() - 10 * DAY),
      endedAt: new Date(t.clock.now().getTime() - 10 * DAY + 600_000),
      printedS: 540,
    });
    await t.farm.reload(id);

    await until('Luna’s history', async () => !(await history.isDue(id)));
    expect(await imported(id)).toEqual([['000001', 'cancelled', 540, 0]]);
  });

  it('tries a history that cannot be read again later, and reads it once', async () => {
    const { id } = await newPrinter('Pumpkin');
    // Let the farm's own import finish first, then ask again as if the printer were new.
    await until('Pumpkin read by the farm', async () => !(await history.isDue(id)));
    await t.database.db
      .updateTable('printers')
      .set({ history_imported_at: null })
      .where('id', '=', id)
      .execute();
    const adapter = t.farm.adapter(id);
    if (adapter?.jobsSince === undefined) throw new Error('No history on the adapter');
    const real = adapter.jobsSince.bind(adapter);
    let asked = 0;
    adapter.jobsSince = async (since) => {
      asked += 1;
      if (asked === 1) throw new Error('Moonraker is slow');
      return real(since);
    };
    const job = new HistoryImport({
      farm: t.farm,
      hooks: t.hooks,
      printerHistory: history,
      clock: t.clock,
      onHookError: (error) => errors.push(error),
    });
    job.start();
    await job.whenIdle();
    expect(errors).toHaveLength(1);
    expect(await history.isDue(id)).toBe(true);

    // Too soon: a new snapshot does not ask again.
    await job.seen(id);
    expect(asked).toBe(1);

    t.clock.advance(RETRY_MS);
    await job.seen(id);
    expect(asked).toBe(2);
    expect(await history.isDue(id)).toBe(false);
    // Nothing twice, however often it is read.
    expect(await imported(id)).toEqual([
      ['000001', 'completed', 7200, 9000],
      ['000002', 'klippy_shutdown', 1200, 1500],
    ]);

    await job.seen(id);
    expect(asked).toBe(2);
    await job.stop();
  });
});
