import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './test-app.ts';

let t: TestApp;
const sims: MoonrakerSim[] = [];
const DAY = 24 * 3_600_000;

async function until(what: string, check: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

beforeAll(async () => {
  t = await createTestApp();
});

afterAll(async () => {
  await t?.close();
  for (const sim of sims) await sim.stop();
});

describe('the spool history before the farm recorded it', () => {
  it('is built from the printer’s own job history once that is read', async () => {
    const sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
    sims.push(sim);
    sim.setTime(t.clock.now());
    const ago = (days: number) => new Date(t.clock.now().getTime() - days * DAY);
    const print = (days: number, spoolIds: number[]) =>
      sim.addHistoryJob({
        filename: 'laser-mouse.gcode',
        status: 'completed',
        startedAt: ago(days),
        endedAt: ago(days - 0.1),
        printedS: 7200,
        filamentMm: 9000,
        spoolIds,
      });
    print(30, [41]);
    print(29, [41]);
    print(20, [52]);
    const printer = await t.printers.create({
      name: 'Marmalade',
      adapter: 'moonraker',
      baseUrl: sim.url,
      apiKey: 'cat-key',
    });
    await t.farm.reload(printer.id);

    const past = async () =>
      (await t.spoolHistory.list({ printerId: printer.id })).filter(
        (stretch) => stretch.loadedBy === 'history',
      );
    await until('Marmalade’s past', async () => (await past()).length > 0);
    expect(await past()).toMatchObject([
      {
        spoolId: '41',
        tool: null,
        loadedAt: ago(30),
        unloadedAt: ago(28.9),
        unloadedBy: 'history',
      },
      {
        spoolId: '52',
        tool: null,
        loadedAt: ago(20),
        unloadedAt: ago(19.9),
        unloadedBy: 'history',
      },
    ]);
  });
});
