import { type MoonrakerSim, SimSpoolmanServer } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type PrintFarm, printFarm } from './print-test-support.ts';

/**
 * One number everywhere (corrected grams design): Luna takes 3.5 % more of the green PETG than
 * Spoolman counts, so the 118 g it shows on spool 57 are 15 g, whoever asks.
 */
let farm: PrintFarm;
let spoolman: SimSpoolmanServer;
let admin: string;
let luna: { id: string; sim: MoonrakerSim };

const spool = (id: number, usedG: number, change: object = {}) => ({
  id,
  filamentId: 1,
  usedG,
  initialG: 3000,
  remainingG: 3000 - usedG,
  registered: '2026-10-01T10:00:00Z',
  ...change,
});
/** A spool Luna used up, which Spoolman counted 2897 g of. */
const usedUp = (id: number) =>
  spool(id, 2897, {
    archived: true,
    firstUsed: '2026-10-02T08:00:00Z',
    lastUsed: '2026-10-20T18:00:00Z',
  });

async function ask(method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) {
  const cookies = { pb_session: admin };
  const body = payload === undefined ? {} : { payload };
  const answer = await farm.t.app.inject({ method, url, cookies, ...body });
  expect(answer.statusCode, answer.body).toBeLessThan(300);
  return answer.json();
}

beforeAll(async () => {
  spoolman = await new SimSpoolmanServer({
    filaments: [
      {
        id: 1,
        name: 'Catnip PETG Green',
        vendor: 'Whisker Works',
        material: 'PETG',
        colourHex: '33aa55',
        density: 1.213,
      },
    ],
    spools: [spool(57, 2882), spool(58, 0), usedUp(31), usedUp(32), usedUp(33)],
  }).start();
  farm = await printFarm();
  const { t } = farm;
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  admin = await t.login('whiskers', 'purr-purr');
  luna = await farm.addPrinter('Luna', {}, undefined, undefined, {
    spoolman: spoolman.asPrinterSpoolman(58),
  });
  // The used-up spools and 57 stood on Luna before the farm kept weights.
  for (const [index, id] of ['31', '32', '33', '57', '58'].entries()) {
    await t.spoolHistory.record(
      luna.id,
      [{ tool: null, spool: { id, filamentId: '1' } }],
      new Date(Date.UTC(2026, 9, 2 + index)),
      'printer',
    );
  }
  await ask('POST', '/api/external-services', {
    type: 'spoolman',
    name: 'Shelf Spoolman',
    url: spoolman.url,
  });
  await ask('GET', '/api/spools?limit=50');
  await ask('PUT', `/api/printers/${luna.id}/filament`, { spoolId: '57' });
  t.clock.advance(61_000);
  await t.farm.refreshSpoolWeights();
}, 60_000);

afterAll(async () => {
  await farm?.close();
  await spoolman?.close();
});

describe('the grams left on a spool', () => {
  const corrected = () => ({
    remainingG: expect.closeTo(3000 - (2882 * 3000) / 2897, 0),
    spoolmanG: 118,
    correction: {
      printerId: luna.id,
      printerName: 'Luna',
      share: expect.closeTo(3000 / 2897 - 1, 3),
    },
  });

  it('are the same on the printer, in the spool list and in a rule preview', async () => {
    const view = await ask('GET', `/api/printers/${luna.id}`);
    expect(view.spool).toMatchObject({ id: '57', initialG: 3000, ...corrected() });
    const list = await ask('GET', '/api/spools?limit=50');
    const rows = [...(list.linked?.spools ?? []), ...(list.other?.spools ?? [])];
    expect(rows.find((row: { id: string }) => row.id === '57')).toMatchObject(corrected());
    const rule = { materials: ['PETG'], mode: 'any', values: [] };
    const preview = await ask('POST', '/api/colour-rules/preview', rule);
    const spools = preview.groups[0].filaments[0].spools;
    expect(spools).toContainEqual({ id: '57', ...corrected() });
    expect(spools).toContainEqual({
      id: '58',
      remainingG: 3000,
      spoolmanG: 3000,
      correction: null,
    });
  });

  it('warn before a start that takes more than is left, though Spoolman has enough', async () => {
    const plate = await farm.plateOf('Wand handles');
    const preview = await ask(
      'GET',
      `/api/printers/${luna.id}/start-preview?versionId=${plate.versionId}`,
    );
    expect(preview.spool).toMatchObject(corrected());
    const short = preview.warnings.find((one: { kind: string }) => one.kind === 'may_run_short');
    expect(short?.neededG).toBeLessThan(118);
    expect(short?.remainingG).toBe(preview.spool.remainingG);
  });
});
