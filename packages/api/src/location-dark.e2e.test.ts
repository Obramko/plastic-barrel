import { monitorEventLoopDelay } from 'node:perf_hooks';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { type PrintFarm, printFarm, until } from './print-test-support.ts';

/**
 * A whole location goes dark at once (public release plan, review focus 2): sixty printers of the
 * cat room drop off the network together, as a power cut there would take them. The farm tells it
 * once, keeps answering the farm page, and does not hammer the printers while they are away.
 */
const PRINTERS = 60;
let farm: PrintFarm;
let admin: string;

beforeAll(async () => {
  // A server's own reconnect timing: a second first, doubling up to half a minute.
  farm = await printFarm({ reconnect: { initialMs: 1_000, maxMs: 30_000 } });
  await farm.t.createUser('tabby', 'purr-purr-purr', ['admin']);
  admin = await farm.t.login('tabby', 'purr-purr-purr');
  for (let i = 1; i <= PRINTERS; i++) {
    await farm.addPrinter(`Cat ${String(i).padStart(2, '0')}`, {}, undefined, (sim) => {
      // Two in three print, as on a busy day.
      if (i % 3 === 0) return;
      sim.files.put('laser-mouse.gcode', new TextEncoder().encode('G28\n'));
      sim.setFileMetadata('laser-mouse.gcode', { estimated_time: 4 * 3600 });
      sim.startPrint('laser-mouse.gcode');
    });
  }
}, 180_000);

afterAll(async () => {
  await farm?.close();
});

const connected = () =>
  farm.t.farm.views().filter((view) => view.snapshot.connection === 'online').length;

async function noticeKinds(): Promise<string[]> {
  const rows = await farm.t.database.db
    .selectFrom('notifications')
    .select(['kind'])
    .where('kind', 'in', [
      'printer_offline',
      'printer_online',
      'printers_unreachable',
      'printers_reachable',
    ])
    .orderBy('created_at')
    .execute();
  return rows.map((row) => row.kind);
}

/** Loads the farm page and says how long that took, in milliseconds. */
async function farmPage(): Promise<number> {
  const started = performance.now();
  const response = await farm.t.app.inject({
    method: 'GET',
    url: '/api/printers',
    cookies: { pb_session: admin },
  });
  expect(response.statusCode).toBe(200);
  return performance.now() - started;
}

it('sixty printers going dark together: one notice, a quick farm page, no reconnect storm', async () => {
  expect(connected()).toBe(PRINTERS);
  // The first load compiles the schema of the answer, which takes longer than all the loads below.
  await farmPage();
  const loop = monitorEventLoopDelay({ resolution: 10 });
  loop.enable();

  for (const sim of farm.sims) sim.setOffline(true);
  await until('every printer seen gone', () => connected() === 0);

  // Six seconds of darkness: the farm page still loads quickly, every time.
  const pageMs: number[] = [];
  const darkUntil = Date.now() + 6_000;
  while (Date.now() < darkUntil) {
    pageMs.push(await farmPage());
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  loop.disable();
  expect(Math.max(...pageMs)).toBeLessThan(500);
  expect(loop.percentile(99) / 1e6).toBeLessThan(100);

  // Backing off: a printer away for six seconds is tried a few times, not dozens.
  const attempts = farm.sims.map((sim) => sim.offlineAttempts);
  expect(Math.max(...attempts)).toBeLessThanOrEqual(4);

  // Past the time a printer counts as offline: one notice for the location, none per printer.
  farm.t.clock.advance(10 * 60_000);
  await farm.t.farm.notifyOffline();
  await farm.t.farm.notifyOffline();
  expect(await noticeKinds()).toEqual(['printers_unreachable']);

  // The power comes back a minute later.
  farm.t.clock.advance(60_000);
  for (const sim of farm.sims) sim.setOffline(false);
  await until('every printer back', () => connected() === PRINTERS, 60_000);
  await farm.t.farm.notifyOffline();
  expect(await noticeKinds()).toEqual(['printers_unreachable', 'printers_reachable']);
}, 120_000);
