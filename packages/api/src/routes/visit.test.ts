import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
const sims: MoonrakerSim[] = [];
let viewer: string;
const ids: Record<string, string> = {};

async function waitFor(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Adds a printer behind its own simulator and waits until it is online and needs its first check. */
async function addPrinter(name: string): Promise<MoonrakerSim> {
  const sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
  sims.push(sim);
  const created = await t.printers.create({
    adapter: 'moonraker',
    name,
    baseUrl: sim.url,
    apiKey: 'cat-key',
  });
  ids[name] = created.id;
  await t.farm.reload(created.id);
  await waitFor(() => t.farm.view(created.id)?.needsCheck !== null, `${name} online`);
  return sim;
}

async function startPrint(sim: MoonrakerSim, name: string, remainingS: number): Promise<void> {
  await t.farm.clearNeedsCheck([ids[name] as string]);
  sim.setFileMetadata('laser-mouse.gcode', { estimated_time: remainingS + 60 });
  sim.setStatus({
    print_stats: { state: 'printing', filename: 'laser-mouse.gcode', print_duration: 60 },
    virtual_sdcard: { progress: 0.01 },
  });
  await waitFor(() => t.farm.view(ids[name] as string)?.remainingS === remainingS, `${name} ETA`);
}

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('socks', 'meow-meow', ['viewer']);
  await t.createUser('stray', 'hiss-hiss', []);
  viewer = await t.login('socks', 'meow-meow');
  await addPrinter('Mittens');
  await startPrint(await addPrinter('Socks'), 'Socks', 10 * 60);
  await startPrint(await addPrinter('Tiger'), 'Tiger', 60 * 60);
});

afterAll(async () => {
  await t?.close();
  await Promise.all(sims.map((sim) => sim.stop()));
});

describe('GET /api/visit', () => {
  it('groups printers that finish within the tolerance into one visit', async () => {
    const response = await t.app.inject({
      method: 'GET',
      url: '/api/visit',
      cookies: { pb_session: viewer },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      toleranceMin: 20,
      next: {
        at: '2026-10-26T03:10:00.000Z',
        printers: [
          { id: ids.Mittens, name: 'Mittens', readyAt: '2026-10-26T03:00:00.000Z' },
          { id: ids.Socks, name: 'Socks', readyAt: '2026-10-26T03:10:00.000Z' },
        ],
      },
      after: {
        at: '2026-10-26T04:00:00.000Z',
        printers: [{ id: ids.Tiger, name: 'Tiger', readyAt: '2026-10-26T04:00:00.000Z' }],
      },
    });
  });

  it('keeps a waiting printer at the time it began to wait as the clock moves on', async () => {
    t.clock.advance(5 * 60_000);
    const visit = await t.app.inject({
      method: 'GET',
      url: '/api/visit',
      cookies: { pb_session: viewer },
    });
    expect(visit.json().next.printers[0]).toEqual({
      id: ids.Mittens,
      name: 'Mittens',
      readyAt: '2026-10-26T03:00:00.000Z',
    });
    const printer = await t.app.inject({
      method: 'GET',
      url: `/api/printers/${ids.Mittens}`,
      cookies: { pb_session: viewer },
    });
    expect(printer.json().waitingSince).toBe('2026-10-26T03:00:00.000Z');
  });

  it('refuses a user without printers.view', async () => {
    const stray = await t.login('stray', 'hiss-hiss');
    const response = await t.app.inject({
      method: 'GET',
      url: '/api/visit',
      cookies: { pb_session: stray },
    });
    expect(response.statusCode).toBe(403);
  });
});
