import { SimSpoolmanServer } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './test-app.ts';

let t: TestApp;
let spoolman: SimSpoolmanServer;
let mittens: string;
let admin: string;

const spool = (id: number, remainingG: number) => ({
  id,
  filamentId: 1,
  remainingG,
  initialG: 1000,
  registered: '2026-10-01T10:00:00Z',
});
/** A used-up spool Mittens really took 1000 g from, by which its density comes to 1.302. */
const usedUp = (id: number) => ({
  ...spool(id, 0),
  archived: true,
  usedG: 952.4,
  firstUsed: '2026-10-02T08:00:00Z',
  lastUsed: '2026-10-20T18:00:00Z',
});

beforeAll(async () => {
  spoolman = await new SimSpoolmanServer({
    filaments: [
      {
        id: 1,
        name: 'Cat PLA Black',
        vendor: 'Whisker Works',
        material: 'PLA',
        colourHex: '000000',
        density: 1.24,
      },
    ],
    spools: [spool(41, 1000), spool(42, 1000), spool(43, 1000), usedUp(31), usedUp(32), usedUp(33)],
  }).start();
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  admin = await t.login('whiskers', 'purr-purr');
  await t.app.inject({
    method: 'POST',
    url: '/api/external-services',
    cookies: { pb_session: admin },
    payload: { type: 'spoolman', name: 'Shelf Spoolman', url: spoolman.url },
  });
  mittens = (
    await t.printers.create({
      adapter: 'moonraker',
      name: 'Mittens',
      baseUrl: 'http://mittens.local',
      apiKey: null,
    })
  ).id;
  for (const id of [31, 32, 33]) await load(id);
});

afterAll(async () => {
  await t?.close();
  await spoolman?.close();
});

/** Puts a spool on Mittens in place of what it held, as the farm does, and raises what it raises. */
async function load(id: number) {
  t.clock.advance(60_000);
  const at = t.clock.now();
  const { unloaded, loaded } = await t.spoolHistory.record(
    mittens,
    [{ tool: null, spool: { id: String(id), filamentId: '1' } }],
    at,
    'replaced',
  );
  const change = { printerId: mittens, cause: 'replaced' as const, at };
  if (unloaded.length > 0) await t.hooks.spoolsUnloaded.promise({ ...change, spoolIds: unloaded });
  await t.hooks.spoolsLoaded.promise({ ...change, spoolIds: loaded });
  await t.spools().weights.whenIdle();
}

/** Counts use the way Moonraker does while it prints. */
function use(id: number, grams: number) {
  const one = spoolman.spools.get(id);
  if (one === undefined) throw new Error(`No spool ${id}`);
  one.usedG = (one.usedG ?? 0) + grams;
  one.remainingG = one.initialG - one.usedG;
}

async function settle() {
  t.clock.advance(61_000);
  await t.spools().settling.settleDue();
}

const save = async (payload: Record<string, string>) => {
  const saved = await t.app.inject({
    method: 'PUT',
    url: '/api/settings/farm',
    cookies: { pb_session: admin },
    payload,
  });
  expect(saved.statusCode).toBe(200);
};

describe('settling a spool that left a printer', () => {
  it('leaves Spoolman alone while the farm settings are off', async () => {
    await load(41);
    use(41, 960);
    await load(42);
    await settle();
    expect(spoolman.requests.filter(({ method }) => method === 'PATCH')).toEqual([]);
  });

  it('writes the weight really used and says so in the printer log', async () => {
    await save({ spoolWeightWrite: 'on' });
    use(42, 500);
    await load(43);
    await settle();
    expect(spoolman.spools.get(42)?.usedG).toBeCloseTo(525, 0);
    expect(await t.printerLog.list(mittens, { limit: 5 })).toContainEqual(
      expect.objectContaining({
        condition: 'spool_corrected',
        subject: '42',
        message: '500',
        value: 475,
      }),
    );
  });

  it('archives a spool that is empty by the corrected grams', async () => {
    await save({ spoolAutoArchive: 'on' });
    use(43, 960);
    await load(42);
    await settle();
    expect(spoolman.spools.get(43)?.archived).toBe(true);
    expect(spoolman.spools.get(43)?.usedG).toBe(960);
    expect(await t.printerLog.list(mittens, { limit: 5 })).toContainEqual(
      expect.objectContaining({ condition: 'spool_archived', subject: '43' }),
    );
  });

  it('a Spoolman that is down fails nothing', async () => {
    spoolman.setDown(true);
    await load(41);
    await expect(settle()).resolves.toBeUndefined();
    spoolman.setDown(false);
  });
});
