import { type MoonrakerSim, SimSpoolmanServer } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type PrintFarm, printFarm, until } from './print-test-support.ts';

/**
 * Notifications design 5.7 on the simulator: "Cleared, repeat" on a spool that may run short starts
 * the print when the runout advice is to use the spool up, and stops only when the advice is to
 * change it first. The plate needs 41.3 g; Mittens's spool holds 20 g.
 */
let farm: PrintFarm;
let spoolman: SimSpoolmanServer;
let operator: string;
let admin: string;
let annId: string;
let locationId: string;
let mittens: { id: string; sim: MoonrakerSim };
let versionId: string;

function send(method: 'GET' | 'POST', url: string, payload?: unknown) {
  return farm.t.app.inject({
    method,
    url,
    cookies: { pb_session: operator },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
}

const view = () => {
  const found = farm.t.farm.view(mittens.id);
  if (found === null) throw new Error('No printer');
  return found;
};

/** Prints the plate once to the end; the plate waits to be cleared. */
async function printed(): Promise<string> {
  farm.t.clock.advance(1000);
  const started = await send('POST', `/api/printers/${mittens.id}/print`, {
    versionId,
    spool: null,
    overrideBlock: false,
    power: 'wait',
  });
  expect(started.statusCode).toBe(202);
  const runId: string = started.json().runId;
  await until('a bed target', () => (view().snapshot.heaters[0]?.target ?? 0) > 0);
  mittens.sim.tick(1000);
  await until('the print', async () => (await farm.t.runs.get(runId))?.state === 'printing');
  mittens.sim.finishPrint('complete');
  await until('the end', async () => (await farm.t.runs.get(runId))?.state === 'ended');
  // The plate printed for an hour, so its print time from history places a runout.
  await farm.t.runs.setPrintedS(runId, 3600);
  await until('the plate waits', () => view().state === 'awaiting_clear');
  farm.t.clock.advance(1000);
  return runId;
}

/** Sets Ann's week at the farm, as a person who manages presence does in the app. */
async function annWeek(weekly: Array<{ day: number; from: string; to: string }>) {
  const set = await farm.t.app.inject({
    method: 'PUT',
    url: `/api/schedules/users/${annId}/${locationId}`,
    cookies: { pb_session: admin },
    payload: { weekly },
  });
  expect(set.statusCode).toBe(200);
}

function clearAndRepeat(runId: string) {
  return send('POST', '/api/printers/plate-cleared', {
    printers: [{ id: mittens.id, runId, outcome: 'repeat' }],
  });
}

/** Lets the repeat print to the end and clears its plate. */
async function finish(): Promise<void> {
  const open = await farm.t.runs.open(mittens.id);
  if (open !== null) {
    await until('a bed target', () => (view().snapshot.heaters[0]?.target ?? 0) > 0);
    mittens.sim.tick(1000);
    await until('printing', async () => (await farm.t.runs.get(open.id))?.state === 'printing');
    mittens.sim.finishPrint('complete');
    await until('the end', async () => (await farm.t.runs.get(open.id))?.state === 'ended');
  }
  await until('the plate or idle', () => ['awaiting_clear', 'idle'].includes(view().state));
  if (view().state === 'awaiting_clear') {
    await farm.t.farm.clearPlates([mittens.id], { userId: null, via: 'web' });
  }
  await until('idle', () => view().state === 'idle');
}

beforeAll(async () => {
  spoolman = await new SimSpoolmanServer({
    filaments: [
      {
        id: 1,
        name: 'Cat PLA Black',
        vendor: 'Whisker Works',
        material: 'PLA',
        colourHex: '1A1A1A',
      },
    ],
    spools: [
      { id: 1, filamentId: 1, remainingG: 20, initialG: 1000, registered: '2026-10-01T10:00:00Z' },
    ],
  }).start();
  farm = await printFarm();
  const { t } = farm;
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  annId = (await t.createUser('ann', 'mew-mew-mew', ['operator'])).id;
  locationId = (await t.locations.list())[0]?.id ?? '';
  admin = await t.login('whiskers', 'purr-purr');
  operator = await t.login('ann', 'mew-mew-mew');
  const set = await t.app.inject({
    method: 'POST',
    url: '/api/external-services',
    cookies: { pb_session: admin },
    payload: { type: 'spoolman', name: 'Shelf Spoolman', url: spoolman.url },
  });
  expect(set.statusCode).toBeLessThan(300);
  await t.colours.linkProfile(farm.pla, ['1']);
  versionId = (await farm.plateOf('Wand handles')).versionId;
  mittens = await farm.addPrinter('Mittens', {}, undefined, undefined, {
    spoolman: spoolman.asPrinterSpoolman(1),
  });
  await until('the spool', () => view().spool?.id === '1');
});

afterAll(async () => {
  await farm?.close();
  await spoolman?.close();
});

describe('a repeat follows the runout advice', () => {
  it('with nobody to change the spool, the advice is to change it first and the repeat stops', async () => {
    const runId = await printed();
    const outlook = await farm.t.repeats.outlook(mittens.id);
    expect(outlook.obstacles).toEqual([]);
    expect(outlook.runouts).toMatchObject([{ slot: 0, advice: 'change_now', swapAt: null }]);
    const cleared = await clearAndRepeat(runId);
    expect(cleared.json().repeats).toMatchObject([{ started: false, reasons: ['may_run_short'] }]);
    await finish();
  });

  it('with Ann on shift to change it after it runs out, the repeat uses the spool up', async () => {
    await annWeek([{ day: 1, from: '00:00', to: '23:59' }]);
    const runId = await printed();
    const outlook = await farm.t.repeats.outlook(mittens.id);
    expect(outlook.runouts).toMatchObject([{ slot: 0, advice: 'leave_it' }]);
    const cleared = await clearAndRepeat(runId);
    expect(cleared.json().repeats).toMatchObject([{ started: true }]);
    await finish();
    await annWeek([]);
  });
});
