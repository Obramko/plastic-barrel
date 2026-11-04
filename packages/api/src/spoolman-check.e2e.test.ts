import { MoonrakerSim, SimSpoolmanServer } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './test-app.ts';

let t: TestApp;
let admin: string;
let farmSpoolman: SimSpoolmanServer;
let otherSpoolman: SimSpoolmanServer;
const sims: MoonrakerSim[] = [];

const FILAMENTS = [{ id: 1, name: 'Cat PLA Black', material: 'PLA', colourHex: '000000' }];
const spools = (registered: string) => [
  { id: 11, filamentId: 1, remainingG: 800, initialG: 1000, registered },
];

async function until(what: string, check: () => boolean): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

async function addPrinter(name: string, spoolman: SimSpoolmanServer): Promise<string> {
  const sim = await MoonrakerSim.start({
    apiKey: 'cat-key',
    spoolman: spoolman.asPrinterSpoolman(11),
  });
  sims.push(sim);
  const created = await t.app.inject({
    method: 'POST',
    url: '/api/printers',
    cookies: { pb_session: admin },
    payload: { name, baseUrl: sim.url, apiKey: 'cat-key' },
  });
  const id = created.json().id as string;
  await until(`${name} online with its spool`, () => t.farm.view(id)?.spool?.id === '11');
  return id;
}

const services = async () =>
  (
    await t.app.inject({
      method: 'GET',
      url: '/api/external-services',
      cookies: { pb_session: admin },
    })
  ).json();

beforeAll(async () => {
  farmSpoolman = await new SimSpoolmanServer({
    filaments: FILAMENTS,
    spools: spools('2026-10-01T10:00:00Z'),
  }).start();
  // Another Spoolman instance: the same numbers, registered at another time.
  otherSpoolman = await new SimSpoolmanServer({
    filaments: FILAMENTS,
    spools: spools('2026-10-15T10:00:00Z'),
  }).start();
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  admin = await t.login('whiskers', 'purr-purr');
});

afterAll(async () => {
  await t?.close();
  for (const sim of sims) await sim.stop();
  await farmSpoolman?.close();
  await otherSpoolman?.close();
});

describe('a farm whose Spoolman was configured before the printers connected', () => {
  it('checks each printer as it connects, as after a restart', async () => {
    const fresh = await createTestApp();
    try {
      await fresh.externalServices.create({
        type: 'spoolman',
        name: 'Shelf Spoolman',
        url: farmSpoolman.url,
      });
      const sim = await MoonrakerSim.start({
        apiKey: 'cat-key',
        spoolman: otherSpoolman.asPrinterSpoolman(11),
      });
      sims.push(sim);
      const id = (
        await fresh.printers.create({
          name: 'Tiger',
          adapter: 'moonraker',
          baseUrl: sim.url,
          apiKey: 'cat-key',
        })
      ).id;
      await fresh.farm.reload(id);
      await until('Tiger checked', () =>
        fresh.farm.spoolmanChecks().some((c) => c.printerId === id && c.check === 'other'),
      );
      await until('Tiger’s spool', () => fresh.farm.view(id)?.spool?.id === '11');
      expect(fresh.farm.view(id)?.spool?.filamentId).toBeNull();
    } finally {
      await fresh.close();
    }
  }, 30_000);
});

describe('printers and the farm’s Spoolman, on the simulator', () => {
  let luna: string;
  let mittens: string;

  it('a farm without a Spoolman checks nothing', async () => {
    luna = await addPrinter('Luna', farmSpoolman);
    mittens = await addPrinter('Mittens', otherSpoolman);
    await t.farm.whenIdle();
    expect((await services()).printers).toEqual([
      { id: luna, name: 'Luna', check: 'unknown' },
      { id: mittens, name: 'Mittens', check: 'unknown' },
    ]);
    expect(t.farm.view(mittens)?.spool?.filamentId).toBe('1');
  });

  it('adding the farm’s Spoolman checks every printer', async () => {
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/external-services',
      cookies: { pb_session: admin },
      payload: { type: 'spoolman', name: 'Shelf Spoolman', url: farmSpoolman.url },
    });
    expect(created.statusCode).toBe(201);
    expect((await services()).printers).toEqual([
      { id: luna, name: 'Luna', check: 'same' },
      { id: mittens, name: 'Mittens', check: 'other' },
    ]);
    const warnings = t.farm.view(mittens)?.warnings.map((warning) => warning.condition);
    expect(warnings).toContain('spoolman_mismatch');
    expect(t.farm.view(mittens)?.spool?.filamentId).toBeNull();
    expect(t.farm.view(luna)?.spool?.filamentId).toBe('1');
    const notified = await t.database.db
      .selectFrom('notifications')
      .select(['kind', 'reason', 'printer_id'])
      .where('reason', '=', 'spoolman_mismatch')
      .execute();
    expect(notified).toEqual([
      { kind: 'printer_warning', reason: 'spoolman_mismatch', printer_id: mittens },
    ]);
  });
});
