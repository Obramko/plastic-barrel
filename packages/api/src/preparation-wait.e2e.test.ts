import {
  FORGET_PREPARATION,
  FORGET_PREPARATION_S,
  K1_PREPARATION_MACROS,
  type PrinterView,
  type SchedulerPlate,
} from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type PrintFarm, printFarm, until } from './print-test-support.ts';

const FILE = 'feather-clips.gcode';
const MINUTE_MS = 60_000;

let farm: PrintFarm;
let plate: SchedulerPlate;
let clips: SchedulerPlate;
let admin: string;

type Cat = Awaited<ReturnType<PrintFarm['addPrinter']>>;

async function send(method: 'GET' | 'PUT' | 'POST', path: string, body?: Record<string, unknown>) {
  return farm.t.app.inject({
    method,
    url: path,
    cookies: { pb_session: admin },
    ...(body === undefined ? {} : { payload: body }),
  });
}

const view = (cat: Cat): PrinterView => {
  const found = farm.t.farm.view(cat.id);
  if (found === null) throw new Error('No printer');
  return found;
};

/** What each heater of the printer is set to, the bed first. */
const targets = (cat: Cat) => [
  cat.sim.status().heater_bed?.target,
  cat.sim.status().extruder?.target,
];

const decisionFor = async (cat: Cat) =>
  (await send('GET', '/api/scheduler/decisions'))
    .json()
    .decisions.find((one: { printerId: string }) => one.printerId === cat.id);

/**
 * A printer in auto whose screen prepares every file started on it, with the farm's three-minute
 * forget in its Klipper config, and a finished plate on its bed.
 */
async function cat(name: string, powerSourceId: string | null = null): Promise<Cat> {
  const added = await farm.addPrinter(name, { powerSourceId }, undefined, (sim) => {
    sim.setKlipperSections(
      { printer: { kinematics: 'corexy' } },
      {
        'gcode_macro PRINT_PREPARED': {
          gcode: `\n${K1_PREPARATION_MACROS.printPrepared}\nUPDATE_DELAYED_GCODE ID=${FORGET_PREPARATION} DURATION=${FORGET_PREPARATION_S}`,
        },
        [`delayed_gcode ${FORGET_PREPARATION}`]: { gcode: '\nPRINT_PREPARE_CLEAR' },
      },
    );
    sim.addPrintPreparation();
  });
  await send('PUT', `/api/printers/${added.id}/settings`, { quirkScreenPrepares: 'on' });
  await farm.t.farm.setMode(added.id, 'auto');
  added.sim.files.put(FILE, new Uint8Array(1));
  added.sim.startPrint(FILE);
  await until(`${name} prints`, () => view(added).state === 'printing');
  added.sim.finishPrint('complete');
  await until(`${name} waits to be cleared`, () => view(added).state === 'awaiting_clear');
  return added;
}

/** Puts two plates to choose from on the farm's Manual queue, which the printer serves. */
async function queuePlates(added: Cat): Promise<void> {
  const walk = await farm.t.queues.forPrinter(added.id);
  const manual = walk.location.find((queue) => queue.preset === 'manual');
  if (manual === undefined) throw new Error('No Manual queue');
  for (const [i, { id }] of [plate, clips].entries()) {
    await farm.t.queues.addRow(
      manual.id,
      { plateIds: [id], targets: { [farm.handle]: 400 }, rules: {} },
      i === 0 ? { newAt: 1 } : { join: 1 },
    );
  }
}

/** A person starts "Cleared" on the printer's screen, which first prepares a print. */
async function clearedAtScreen(added: Cat): Promise<void> {
  added.sim.prepareAtScreen();
  await until('the preparation', () => farm.t.farm.preparation(added.id) !== null);
  await until('the heat', () => view(added).snapshot.heaters.some(({ target }) => target > 0));
  await farm.t.clearing.clear([{ printerId: added.id }], null, 'printer');
}

/** Time goes by on the farm and on the printers, a minute at a time, the scheduler's step. */
async function pass(minutes: number, cats: Cat[]): Promise<void> {
  for (let minute = 0; minute < minutes; minute += 1) {
    for (const { sim } of cats) sim.tick(60);
    await farm.t.lightSchedule.advance(MINUTE_MS);
    await farm.t.farm.whenIdle();
    const now = farm.t.clock.now().toISOString();
    await until('the run of the minute', async () => {
      const { at } = (await send('GET', '/api/scheduler/decisions')).json();
      return at !== null && at >= now;
    });
  }
}

/** The start waits for a person, because the plate's filament is linked to none; they confirm it. */
async function takesItsPlate(added: Cat): Promise<void> {
  await until('its plate chosen', async () => (await decisionFor(added))?.outcome === 'waiting');
  const confirmed = await send('POST', `/api/printers/${added.id}/start-confirmation`, {});
  expect(confirmed.statusCode).toBe(200);
  await until('the print', async () => {
    added.sim.heatUp();
    return (await farm.t.runs.open(added.id))?.state === 'printing';
  });
}

beforeAll(async () => {
  farm = await printFarm();
  await farm.t.createUser('tabby', 'purr-purr-purr', ['admin']);
  admin = await farm.t.login('tabby', 'purr-purr-purr');
  plate = await farm.plateOf('Wand handles x4');
  clips = await farm.plateOf('Feather clips x4');
  // Someone is on site all day, so a finished plate belongs to the visit under way.
  const { id: locationId } = await farm.t.locations.default();
  const weekly = [1, 2].map((day) => ({ day, from: '00:00', to: '23:59' }));
  const set = await send('PUT', `/api/schedules/me/${locationId}`, { weekly });
  expect(set.statusCode).toBe(200);
  expect((await send('PUT', '/api/scheduler/mode', { mode: 'on' })).statusCode).toBe(200);
}, 30_000);

afterAll(async () => {
  await farm?.close();
});

describe('a printer that prepared a print at its screen and waits longer than Klipper keeps it', {
  timeout: 40_000,
}, () => {
  it('Pepper, whose bed a person set, starts nothing until it is off, and the farm says why', async () => {
    const pepper = await cat('Pepper');
    await clearedAtScreen(pepper);
    await pass(5, [pepper]);
    expect((await decisionFor(pepper))?.nothing?.why).toBe('empty');

    pepper.sim.setStatus({ heater_bed: { target: 80 } });
    await until('the new target', () =>
      view(pepper).snapshot.heaters.some(({ target }) => target === 80),
    );
    await pass(1, [pepper]);
    expect((await decisionFor(pepper))?.nothing?.why).toBe('heat');
    const next = (await send('GET', '/api/scheduler/next')).json().decisions;
    expect(next).toMatchObject([{ printerName: 'Pepper', nothing: { why: 'heat' } }]);

    pepper.sim.setStatus({ heater_bed: { target: 0 }, extruder: { target: 0 } });
    await until(
      'Pepper ready again',
      async () => (await decisionFor(pepper))?.nothing?.why === 'empty',
    );
    await farm.t.farm.setMode(pepper.id, 'manual');
  });

  it('Smokey, with nothing to print for five minutes, takes the plate that is queued then', async () => {
    const smokey = await cat('Smokey');
    await clearedAtScreen(smokey);
    await pass(5, [smokey]);
    // Nothing waits for it, so the farm leaves its heat alone and says there is nothing to print.
    expect(smokey.sim.prepared).toBe(false);
    expect(targets(smokey)).toEqual([50, 150]);
    expect((await decisionFor(smokey))?.nothing?.why).toBe('empty');

    await queuePlates(smokey);
    await pass(1, [smokey]);
    await takesItsPlate(smokey);
    expect(smokey.sim.startPrintPreparations.at(-1)).toBe('full');
  });

  it('Tiger, with no power for the heat of its wait, keeps its own and still gets its plate', async () => {
    const { id: locationId } = await farm.t.locations.default();
    const wall = await farm.t.powerSources.create({ locationId, name: 'Wall', capacity: 1 });
    await farm.t.farm.announcePowerChanged(wall.id);
    const tiger = await cat('Tiger', wall.id);
    const luna = await cat('Luna');
    const socks = await cat('Socks', wall.id);
    // Socks heats its bed for a start of its own, which takes all the power of the wall.
    await farm.t.farm.setMode(socks.id, 'manual');
    await farm.t.clearing.clear([{ printerId: socks.id }], null);
    socks.sim.setHeatRate('heater_bed', 0);
    const started = await send('POST', `/api/printers/${socks.id}/print`, {
      versionId: plate.versionId,
      spool: null,
      overrideBlock: false,
      power: 'wait',
    });
    expect(started.statusCode).toBe(202);
    await until(
      'Socks to heat',
      async () => (await farm.t.runs.open(socks.id))?.state === 'preheating',
    );

    await clearedAtScreen(tiger);
    await until(
      'Tiger to wait for Luna',
      async () => (await decisionFor(tiger))?.nothing?.why === 'together',
    );
    await pass(4, [tiger, luna]);
    expect(targets(tiger)).toEqual([50, 150]);
    expect((await decisionFor(tiger))?.nothing?.why).toBe('together');

    await clearedAtScreen(luna);
    await until('its plate chosen', async () => (await decisionFor(tiger))?.outcome === 'waiting');
    for (const one of [tiger, luna]) await farm.t.farm.setMode(one.id, 'manual');
  });

  it('Ginger, cleared four minutes before Mittens, gets its plate when the visit ends', async () => {
    const ginger = await cat('Ginger');
    const mittens = await cat('Mittens');
    await clearedAtScreen(ginger);
    await until(
      'Ginger to wait for Mittens',
      async () => (await decisionFor(ginger))?.nothing?.why === 'together',
    );
    // The wait takes the preparation's heat over: the bed goes to its plate's temperature and the
    // nozzle, hot only for the wipe, goes off.
    await until('the heat to be the farm’s', () => targets(ginger).join() === '60,0');

    await pass(4, [ginger, mittens]);
    expect(ginger.sim.prepared).toBe(false);
    expect((await decisionFor(ginger))?.nothing?.why).toBe('together');

    await clearedAtScreen(mittens);
    await takesItsPlate(ginger);
    // Klipper forgot the preparation, so the print does all of it again.
    expect(ginger.sim.startPrintPreparations.at(-1)).toBe('full');
  });
});
