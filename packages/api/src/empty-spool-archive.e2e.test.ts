import { SimSpoolmanServer } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './test-app.ts';

let t: TestApp;
let spoolman: SimSpoolmanServer;
let mittens: string;
let admin: string;

const at = (time: string) => new Date(`2026-11-13T${time}:00Z`);
const spool = (id: number, remainingG: number) => ({
  id,
  filamentId: 1,
  remainingG,
  initialG: 1000,
  registered: '2026-10-01T10:00:00Z',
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
      },
    ],
    spools: [spool(41, 0), spool(42, 1000), spool(43, 0), spool(44, 1000)],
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
});

afterAll(async () => {
  await t?.close();
  await spoolman?.close();
});

/** Replaces the spool on Mittens, as the farm does, and raises what the farm raises. */
async function replace(from: number, to: number, time: string) {
  const loaded = (id: number) => [{ tool: null, spool: { id: String(id), filamentId: '1' } }];
  await t.spoolHistory.record(mittens, loaded(from), at(time), 'printer');
  const { unloaded: spoolIds } = await t.spoolHistory.record(
    mittens,
    loaded(to),
    at(time),
    'replaced',
  );
  await t.hooks.spoolsUnloaded.promise({
    printerId: mittens,
    spoolIds,
    cause: 'replaced',
    at: at(time),
  });
}

describe('archiving an empty spool when it is replaced', () => {
  it('leaves Spoolman alone while the farm setting is off', async () => {
    await replace(41, 42, '09:00');
    expect(spoolman.spools.get(41)?.archived).toBeUndefined();
  });

  it('archives the empty spool and says so in the printer log once the setting is on', async () => {
    const saved = await t.app.inject({
      method: 'PUT',
      url: '/api/settings/farm',
      cookies: { pb_session: admin },
      payload: { spoolAutoArchive: 'on' },
    });
    expect(saved.statusCode).toBe(200);
    await replace(43, 44, '10:00');
    expect(spoolman.spools.get(43)?.archived).toBe(true);
    expect(spoolman.spools.get(44)?.archived).toBeUndefined();
    const log = await t.printerLog.list(mittens, { limit: 5 });
    expect(log).toContainEqual(
      expect.objectContaining({ condition: 'spool_archived', subject: '43' }),
    );
  });

  it('a Spoolman that is down fails nothing', async () => {
    spoolman.setDown(true);
    await expect(replace(44, 41, '11:00')).resolves.toBeUndefined();
    spoolman.setDown(false);
  });
});
