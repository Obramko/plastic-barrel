import type { SchedulerPlate } from '@plastic-barrel/core';
import type { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type PrintFarm, printFarm, until } from './print-test-support.ts';

/**
 * The mornings of rethink spec 7.3a on the simulator: a person clears the printers of a visit one
 * after another while auto starts are on. The clock stands still, so nothing here waits for the
 * player's minute timer.
 */

let farm: PrintFarm;
let handles: SchedulerPlate;
let clips: SchedulerPlate;
let admin: string;
let queueId: string;

interface Cat {
  id: string;
  name: string;
  sim: MoonrakerSim;
}

const LAST_NIGHT = 'Scratching post.gcode';
const by = { userId: null, via: 'web' } as const;
const view = (cat: Cat) => farm.t.farm.view(cat.id);

function send(method: 'GET' | 'PUT', url: string, payload?: Record<string, unknown>) {
  return farm.t.app.inject({
    method,
    url,
    cookies: { pb_session: admin },
    ...(payload === undefined ? {} : { payload }),
  });
}

const decisionFor = async (cat: Cat) =>
  (await send('GET', '/api/scheduler/decisions'))
    .json()
    .decisions.find((one: { printerId: string }) => one.printerId === cat.id);

/** A printer in auto whose print of last night ended as `outcome` and still lies on its bed. */
async function withPlate(name: string, outcome: 'complete' | 'error' = 'complete'): Promise<Cat> {
  const { id, sim } = await farm.addPrinter(name, {}, undefined, (one) => {
    one.files.put(LAST_NIGHT, new Uint8Array(Buffer.from('G1 X1\n')));
  });
  const cat = { id, name, sim };
  sim.startPrint(LAST_NIGHT);
  await until(`${name} to print`, () => view(cat)?.state === 'printing');
  sim.finishPrint(outcome);
  await until(`${name} to end its print`, () => view(cat)?.state === 'awaiting_clear');
  await farm.t.farm.setMode(id, 'auto');
  return cat;
}

const plateOn = async (cat: Cat) => {
  const run = await farm.t.runs.open(cat.id);
  return run === null ? null : run.versionId;
};

/** Rows of one group, one for each plate. */
async function rows(...plates: SchedulerPlate[]): Promise<void> {
  for (const [i, plate] of plates.entries()) {
    await farm.t.queues.addRow(
      queueId,
      { plateIds: [plate.id], targets: { [farm.handle]: 400 }, rules: {} },
      i === 0 ? { newAt: 1 } : { join: 1 },
    );
  }
}

beforeAll(async () => {
  farm = await printFarm();
  await farm.t.createUser('tabby', 'purr-purr-purr', ['admin']);
  admin = await farm.t.login('tabby', 'purr-purr-purr');
  handles = await farm.plateOf('Wand handles x4');
  clips = await farm.plateOf('Feather clips x4');
  await farm.t.colours.linkProfile(farm.pla, ['7']);
  const locationId = (await farm.t.locations.default()).id;
  // Tabby is at the farm on Monday from 02:00 to 12:00; the clock stands at 03:00.
  await send('PUT', `/api/schedules/me/${locationId}`, {
    weekly: [{ day: 1, from: '02:00', to: '12:00' }],
  });
});

afterAll(async () => {
  await farm?.close();
});

beforeEach(async () => {
  // A queue of its own for each morning, and the printers of the one before out of the way.
  await send('PUT', '/api/scheduler/mode', { mode: 'off' });
  await farm.t.player.idle();
  for (const { id } of farm.t.farm.views()) await farm.t.farm.setMode(id, 'out_of_service');
});

describe('printers of one visit, cleared one after another (rethink spec 7.3a)', {
  timeout: 60_000,
}, () => {
  async function morning(prefix: string) {
    const whiskers = await withPlate(`${prefix} Whiskers`);
    const mittens = await withPlate(`${prefix} Mittens`);
    // Tom printed badly yesterday; a person took it to work on by hand and left its check open.
    const tom = await withPlate(`${prefix} Tom`, 'error');
    await farm.t.farm.setMode(tom.id, 'manual');
    const walk = await farm.t.queues.forPrinter(whiskers.id);
    const manual = walk.location.find((queue) => queue.preset === 'manual');
    if (manual === undefined) throw new Error('No Manual queue');
    for (const row of manual.rows) await farm.t.queues.removeRow(row.id);
    queueId = manual.id;
    return { whiskers, mittens, tom };
  }

  it('with one plate in the queue, a cleared printer starts it at once', async () => {
    const { whiskers, mittens } = await morning('First');
    await rows(handles);
    expect((await send('PUT', '/api/scheduler/mode', { mode: 'on' })).statusCode).toBe(200);
    await farm.t.farm.clearPlates([whiskers.id], by);
    await until('Whiskers to start', async () => (await plateOn(whiskers)) === handles.versionId);
    expect(view(mittens)?.state).toBe('awaiting_clear');
  });

  it('with a choice, waits for the printer in auto, and the two choose together', async () => {
    const { whiskers, mittens } = await morning('Second');
    await rows(handles, clips);
    expect((await send('PUT', '/api/scheduler/mode', { mode: 'on' })).statusCode).toBe(200);
    await farm.t.farm.clearPlates([whiskers.id], by);
    await until(
      'Whiskers to wait',
      async () => (await decisionFor(whiskers))?.nothing?.why === 'together',
    );
    const { together } = (await decisionFor(whiskers)).nothing;
    expect(together.withPrinters.map((one: { id: string }) => one.id)).toEqual([mittens.id]);
    expect(await plateOn(whiskers)).toBeNull();
    await farm.t.farm.clearPlates([mittens.id], by);
    await until('both to start', async () =>
      (await Promise.all([whiskers, mittens].map(plateOn))).every((one) => one !== null),
    );
    expect(await plateOn(whiskers)).toBe(await plateOn(mittens));
  });

  it('stops waiting the moment the printer it waits for goes into repair', async () => {
    const { whiskers, mittens } = await morning('Third');
    await rows(handles, clips);
    expect((await send('PUT', '/api/scheduler/mode', { mode: 'on' })).statusCode).toBe(200);
    await farm.t.farm.clearPlates([whiskers.id], by);
    await until(
      'Whiskers to wait',
      async () => (await decisionFor(whiskers))?.nothing?.why === 'together',
    );
    await farm.t.farm.setMode(mittens.id, 'out_of_service');
    await until('Whiskers to start', async () => (await plateOn(whiskers)) !== null);
  });

  it('waits for nobody when only a manual printer is left', async () => {
    const { whiskers, mittens, tom } = await morning('Fourth');
    await rows(handles, clips);
    expect((await send('PUT', '/api/scheduler/mode', { mode: 'on' })).statusCode).toBe(200);
    // One press for the whole visit; Tom's check stays open.
    await farm.t.farm.clearPlates([whiskers.id, mittens.id, tom.id], by);
    await until('both to start', async () =>
      (await Promise.all([whiskers, mittens].map(plateOn))).every((one) => one !== null),
    );
    expect(view(tom)?.needsCheck).not.toBeNull();
  });
});
