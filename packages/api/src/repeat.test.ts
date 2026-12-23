import { PREPARATION_HEAT_MS, type SchedulerPlate } from '@plastic-barrel/core';
import type { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PlateClearing } from './clearing.ts';
import { type PrintFarm, printFarm, until } from './print-test-support.ts';

let farm: PrintFarm;
let admin: string;
let operator: string;
let clearer: string;
let plate: SchedulerPlate;

type Cat = { id: string; sim: MoonrakerSim };

function send(method: 'GET' | 'POST' | 'PUT', url: string, session: string, payload?: unknown) {
  return farm.t.app.inject({
    method,
    url,
    cookies: { pb_session: session },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
}

const view = (id: string) => {
  const found = farm.t.farm.view(id);
  if (found === null) throw new Error('No printer');
  return found;
};

/** Prints the plate once on the cat, to the end; the plate waits to be cleared. */
async function printed(cat: Cat, result: 'complete' | 'cancelled' = 'complete'): Promise<string> {
  // Runs are told apart by the second they were made in, which the test clock must keep moving.
  farm.t.clock.advance(1000);
  const started = await send('POST', `/api/printers/${cat.id}/print`, operator, {
    versionId: plate.versionId,
    spool: null,
    overrideBlock: false,
    power: 'wait',
  });
  expect(started.statusCode).toBe(202);
  const runId: string = started.json().runId;
  await until('a bed target', () => (view(cat.id).snapshot.heaters[0]?.target ?? 0) > 0);
  cat.sim.heatUp();
  await until('the print', async () => (await farm.t.runs.get(runId))?.state === 'printing');
  cat.sim.finishPrint(result);
  await until('the end', async () => (await farm.t.runs.get(runId))?.state === 'ended');
  await until('the plate waits', () => view(cat.id).state === 'awaiting_clear');
  farm.t.clock.advance(1000);
  return runId;
}

/** The repeat's run, once it exists, heated and printing. */
async function repeatPrinting(cat: Cat, runId: string) {
  await until('a bed target', () => (view(cat.id).snapshot.heaters[0]?.target ?? 0) > 0);
  cat.sim.heatUp();
  await until('the repeat', async () => (await farm.t.runs.get(runId))?.state === 'printing');
  return farm.t.runs.get(runId);
}

/** Lets the cat's print end and its plate be cleared, so the next test starts clean. */
async function reset(cat: Cat): Promise<void> {
  const open = await farm.t.runs.open(cat.id);
  if (open !== null) {
    // A test that stopped early can leave its start heating the bed: warm it up to the print.
    await until('the print', async () => {
      const state = (await farm.t.runs.get(open.id))?.state;
      if (state === 'preheating') cat.sim.heatUp();
      return state === 'printing' || state === 'paused' || state === 'ended';
    });
    cat.sim.finishPrint('complete');
    await until('the end', async () => (await farm.t.runs.get(open.id))?.state === 'ended');
  }
  // Heat a test set with nothing behind it, such as a printer's own preparation, goes off.
  cat.sim.setStatus({ heater_bed: { target: 0 }, extruder: { target: 0 } });
  if (cat === pounce) cat.sim.setStatus({ 'gcode_macro START_PRINT': { prepare: 0 } });
  await until('the plate or idle', () => ['awaiting_clear', 'idle'].includes(view(cat.id).state));
  await farm.t.farm.clearNeedsCheck([cat.id], { userId: null, via: 'web' });
  if (view(cat.id).state === 'awaiting_clear')
    await farm.t.farm.clearPlates([cat.id], { userId: null, via: 'web' });
  await until('idle', () => view(cat.id).state === 'idle');
}

/** A spool of 800 g on the printer, which is more than the plate needs. */
const LOADED = { filament: { material: 'PLA', colour: 'black', remainingG: 800 } };

/** A file already on the printer, printed once to the end: a run with no version. */
async function cubePrinted(cat: Cat): Promise<string> {
  farm.t.clock.advance(1000);
  cat.sim.files.put('calibration-cube.gcode', new Uint8Array(8));
  const listed = (await send('GET', `/api/printers/${cat.id}/gcode-files?dir=`, operator)).json();
  const cube = listed.files.find(
    (file: { path: string }) => file.path === 'calibration-cube.gcode',
  );
  const once = await send('POST', `/api/printers/${cat.id}/print`, operator, {
    path: cube.path,
    sizeBytes: cube.sizeBytes,
    modifiedAt: cube.modifiedAt,
    spool: null,
    overrideBlock: false,
    power: 'wait',
  });
  expect(once.statusCode).toBe(202);
  const runId: string = once.json().runId;
  await until('the print', async () => (await farm.t.runs.get(runId))?.state === 'printing');
  cat.sim.finishPrint('complete');
  await until('the end', async () => (await farm.t.runs.get(runId))?.state === 'ended');
  await until('the plate waits', () => view(cat.id).state === 'awaiting_clear');
  farm.t.clock.advance(1000);
  return runId;
}

const repeatNotifications = async (printerId: string) =>
  farm.t.database.db
    .selectFrom('notifications')
    .selectAll()
    .where('printer_id', '=', printerId)
    .where('kind', '=', 'repeat_not_started')
    .execute();

/**
 * The cat starts a service file from its own screen, as a Creality firmware does: it homes, heats the bed
 * to 50 °C and the nozzle to 150 °C, wipes the nozzle and writes "print prepared" before the file
 * runs, and the file, which prints nothing, leaves that heat on (F139).
 */
async function preparedAtScreen(cat: Cat): Promise<void> {
  cat.sim.setStatus({ heater_bed: { target: 50 }, extruder: { target: 150 } });
  cat.sim.emitConsole('// print prepared');
  await until('the preparation', () => farm.t.farm.preparation(cat.id) !== null);
  await until('the heat', () => view(cat.id).snapshot.heaters.some(({ target }) => target > 0));
}

const logged = (printerId: string, condition: string) =>
  farm.t.database.db
    .selectFrom('printer_log')
    .selectAll()
    .where('printer_id', '=', printerId)
    .where('condition', '=', condition)
    .execute();

function clearAndRepeat(cat: Cat, runId: string, session = operator) {
  return send('POST', '/api/printers/plate-cleared', session, {
    printers: [{ id: cat.id, runId, outcome: 'repeat' }],
  });
}

let mittens: Cat;
let whiskers: Cat;
/** A cat with the stock K1-series macros that prepare a print at its screen (F139). */
let pounce: Cat;
/** The cats every test gets back free, whatever it left: see `afterEach`. */
const cats: Cat[] = [];

beforeAll(async () => {
  farm = await printFarm();
  plate = await farm.plateOf('Wand handles');
  await farm.t.createUser('whiskers', 'purr-purr', ['admin']);
  await farm.t.createUser('mittens', 'mew-mew-mew', ['operator']);
  await farm.t.accounts.createRole('clearer', {
    labels: { en: 'Clearer' },
    permissions: ['printers.view', 'printers.operate'],
  });
  await farm.t.createUser('socks', 'mew-mew-mew', ['clearer']);
  admin = await farm.t.login('whiskers', 'purr-purr');
  operator = await farm.t.login('mittens', 'mew-mew-mew');
  clearer = await farm.t.login('socks', 'mew-mew-mew');
  mittens = await farm.addPrinter('Mittens');
  whiskers = await farm.addPrinter('Whiskers');
  pounce = await farm.addPrinter('Pounce', {}, undefined, (sim) => sim.addPrintPreparation());
  cats.push(mittens, whiskers, pounce);
  // Whiskers and Pounce prepare a print at their screens by themselves (F213 design 7.10).
  for (const cat of [whiskers, pounce]) {
    await send('PUT', `/api/printers/${cat.id}/settings`, admin, { quirkScreenPrepares: 'on' });
  }
  // A repeat starts only on a spool the manager knows.
  for (const cat of cats) {
    await send('PUT', `/api/printers/${cat.id}/filament`, operator, LOADED);
  }
});

// The clean-up runs here, not at the end of a test, so a test that fails or times out halfway
// cannot leave a print, a waiting plate, a block or a short spool to the tests after it.
afterEach(async () => {
  const open = (await send('GET', '/api/print-blocks', admin)).json().blocks;
  for (const block of open as Array<{ id: string }>) {
    await send('DELETE' as 'GET', `/api/print-blocks/${block.id}`, admin);
  }
  for (const cat of cats) {
    await reset(cat);
    await send('PUT', `/api/printers/${cat.id}/filament`, operator, LOADED);
    await send('PUT', `/api/printers/${cat.id}/settings`, admin, {
      repeatStopsOnShortSpool: null,
    });
  }
}, 30_000);

afterAll(async () => {
  await farm?.close();
});

describe('repeating a plate', { timeout: 20_000 }, () => {
  it('a repeat prints the plate again with its yields for no order', async () => {
    const runId = await printed(mittens);
    const cleared = await clearAndRepeat(mittens, runId);
    expect(cleared.statusCode).toBe(200);
    const [repeat] = cleared.json().repeats;
    expect(repeat).toMatchObject({ started: true });
    const run = await repeatPrinting(mittens, repeat.runId);
    expect(run?.allocation).toEqual([{ orderId: null, partId: farm.handle, count: 4 }]);
    expect(run?.versionId).toBe(plate.versionId);
    expect((await farm.t.runs.get(runId))?.settledAt).not.toBeNull();
  });

  it('a repeat prints the version that just printed, not a newer one', async () => {
    const runId = await printed(mittens);
    const newer = await farm.versionAdded(plate.id);
    const cleared = await clearAndRepeat(mittens, runId);
    const [repeat] = cleared.json().repeats;
    expect(repeat).toMatchObject({ started: true });
    const run = await repeatPrinting(mittens, repeat.runId);
    expect(run?.versionId).toBe(plate.versionId);
    expect(run?.versionId).not.toBe(newer);
  });

  it('too little filament clears the plate and does not start', async () => {
    const runId = await printed(mittens);
    await send('PUT', `/api/printers/${mittens.id}/filament`, operator, {
      filament: { material: 'PLA', colour: 'black', remainingG: 20 },
    });
    const cleared = await clearAndRepeat(mittens, runId);
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json().repeats).toEqual([
      {
        started: false,
        printerId: mittens.id,
        reasons: ['may_run_short'],
        versionId: plate.versionId,
      },
    ]);
    const printers: Array<{ id: string; state: string }> = cleared.json().printers;
    expect(printers.find((printer) => printer.id === mittens.id)?.state).toBe('idle');
    expect(await farm.t.runs.open(mittens.id)).toBeNull();
    expect((await farm.t.runs.get(runId))?.settledAt).not.toBeNull();
    // The web opens the start dialog itself, so it is told nothing by a notification.
    expect(await repeatNotifications(mittens.id)).toEqual([]);
  });

  it('with the spool switch off, a repeat goes ahead on a spool that may run short', async () => {
    const off = await send('PUT', `/api/printers/${mittens.id}/settings`, admin, {
      repeatStopsOnShortSpool: 'off',
    });
    expect(off.statusCode).toBe(200);
    const runId = await printed(mittens);
    await send('PUT', `/api/printers/${mittens.id}/filament`, operator, {
      filament: { material: 'PLA', colour: 'black', remainingG: 20 },
    });
    const cleared = await clearAndRepeat(mittens, runId);
    const [repeat] = cleared.json().repeats;
    expect(repeat).toMatchObject({ started: true });
    await repeatPrinting(mittens, repeat.runId);
  });

  it('with the spool switch off, the other reasons still stop a repeat', async () => {
    await send('PUT', `/api/printers/${mittens.id}/settings`, admin, {
      repeatStopsOnShortSpool: 'off',
    });
    const runId = await printed(mittens);
    await send('PUT', `/api/printers/${mittens.id}/filament`, operator, {
      filament: { material: 'PLA', colour: 'black', remainingG: 20 },
    });
    await send('POST', '/api/print-blocks', admin, {
      scope: { kind: 'printer', id: mittens.id },
      note: 'cat nap',
      timing: { kind: 'once', until: null },
    });
    const cleared = await clearAndRepeat(mittens, runId);
    expect(cleared.json().repeats).toMatchObject([{ started: false, reasons: ['print_blocked'] }]);
  });

  it('a repeat after a cancelled print is refused until Checked', async () => {
    const runId = await printed(mittens, 'cancelled');
    expect(view(mittens.id).needsCheck).not.toBeNull();
    const cleared = await clearAndRepeat(mittens, runId);
    expect(cleared.json().repeats).toEqual([
      {
        started: false,
        printerId: mittens.id,
        reasons: ['needs_check'],
        versionId: plate.versionId,
      },
    ]);
    const refused = await send('POST', `/api/printers/${mittens.id}/repeat`, operator);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().code).toBe('repeat_needs_check');
    expect(await farm.t.runs.open(mittens.id)).toBeNull();

    await send('POST', '/api/printers/needs-check/clear', operator, { ids: [mittens.id] });
    const again = await send('POST', `/api/printers/${mittens.id}/repeat`, operator);
    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({ started: true });
    await repeatPrinting(mittens, again.json().runId);
  });

  it('clear and repeat from the printer raises repeat_not_started with the reason', async () => {
    const runId = await printed(whiskers);
    await send('PUT', `/api/printers/${whiskers.id}/filament`, operator, {
      filament: { material: 'PLA', colour: 'black', remainingG: 20 },
    });
    const { repeats } = await farm.t.clearing.clear(
      [{ printerId: whiskers.id, runId, outcome: 'repeat' }],
      null,
      'printer',
    );
    expect(repeats).toEqual([
      {
        started: false,
        printerId: whiskers.id,
        reasons: ['may_run_short'],
        versionId: plate.versionId,
      },
    ]);
    const raised = await repeatNotifications(whiskers.id);
    expect(raised).toHaveLength(1);
    expect(raised[0]).toMatchObject({ reason: 'may_run_short', printer_name: 'Whiskers' });
  });

  it("clear and repeat from the printer goes on over the heat of the printer's own preparation", async () => {
    const runId = await printed(whiskers);
    await preparedAtScreen(whiskers);
    expect(view(whiskers.id).state).toBe('awaiting_clear');
    const told = (await repeatNotifications(whiskers.id)).length;
    const { repeats } = await farm.t.clearing.clear(
      [{ printerId: whiskers.id, runId, outcome: 'repeat' }],
      null,
      'printer',
    );
    expect(repeats).toMatchObject([{ started: true }]);
    const [repeat] = repeats;
    if (repeat?.started !== true) throw new Error('No repeat');
    // The bed is warm already: the farm's own target comes after it, so warm it up until it prints.
    await until('the repeat', async () => {
      whiskers.sim.heatUp();
      return (await farm.t.runs.get(repeat.runId))?.state === 'printing';
    });
    const run = await farm.t.runs.get(repeat.runId);
    // The preparation is nobody's decision: the run records no override, the log says what it was.
    expect(run?.overrides.strayHeat).toBeUndefined();
    expect(await logged(whiskers.id, 'start_over_preparation_heat')).toHaveLength(1);
    expect(await logged(whiskers.id, 'start_over_heat')).toEqual([]);
    expect(await repeatNotifications(whiskers.id)).toHaveLength(told);
  });

  it('says in the printer’s view until when the heat is its own preparation, with the quirk only', async () => {
    const quirk = (value: 'on' | 'off') =>
      send('PUT', `/api/printers/${whiskers.id}/settings`, admin, { quirkScreenPrepares: value });
    const shown = async () =>
      (await send('GET', `/api/printers/${whiskers.id}`, admin)).json().preparedUntil;
    await preparedAtScreen(whiskers);
    const preparedAt = farm.t.farm.preparation(whiskers.id)?.at as Date;
    expect(await shown()).toBe(new Date(preparedAt.getTime() + PREPARATION_HEAT_MS).toISOString());
    try {
      await quirk('off');
      expect(await shown()).toBeNull();
    } finally {
      await quirk('on');
    }
  });

  it('a repeat over the preparation uses it: that print skips the homing and the wipe done', async () => {
    const runId = await printed(pounce);
    pounce.sim.prepareAtScreen();
    await until('the preparation', () => farm.t.farm.preparation(pounce.id) !== null);
    await until('the heat', () =>
      view(pounce.id).snapshot.heaters.some(({ target }) => target > 0),
    );
    const { repeats } = await farm.t.clearing.clear(
      [{ printerId: pounce.id, runId, outcome: 'repeat' }],
      null,
      'printer',
    );
    const [repeat] = repeats;
    if (repeat?.started !== true) throw new Error(`No repeat: ${JSON.stringify(repeats)}`);
    await until('the repeat', async () => {
      pounce.sim.heatUp();
      return (await farm.t.runs.get(repeat.runId))?.state === 'printing';
    });
    expect(pounce.sim.startPrintPreparations.at(-1)).toBe('skipped');
    expect(pounce.sim.prepared).toBe(false);
  });

  it('without the quirk, the same preparation line proves nothing and its heat stops a repeat', async () => {
    const quirk = (value: 'on' | 'off') =>
      send('PUT', `/api/printers/${whiskers.id}/settings`, admin, { quirkScreenPrepares: value });
    await quirk('off');
    try {
      const runId = await printed(whiskers);
      await preparedAtScreen(whiskers);
      const { repeats } = await farm.t.clearing.clear(
        [{ printerId: whiskers.id, runId, outcome: 'repeat' }],
        null,
        'printer',
      );
      expect(repeats).toMatchObject([{ started: false, reasons: ['heating'] }]);
      expect(await farm.t.runs.open(whiskers.id)).toBeNull();
    } finally {
      await quirk('on');
    }
  });

  it('a preparation serves one print: the heat after the print it prepared is stray again', async () => {
    await preparedAtScreen(whiskers);
    whiskers.sim.setStatus({ heater_bed: { target: 0 }, extruder: { target: 0 } });
    await until('idle', () => view(whiskers.id).state === 'idle');
    const runId = await printed(whiskers);
    whiskers.sim.setStatus({ heater_bed: { target: 50 }, extruder: { target: 150 } });
    await until('the heat', () =>
      view(whiskers.id).snapshot.heaters.some(({ target }) => target > 0),
    );
    const { repeats } = await farm.t.clearing.clear(
      [{ printerId: whiskers.id, runId, outcome: 'repeat' }],
      null,
      'printer',
    );
    expect(repeats).toMatchObject([{ started: false, reasons: ['heating'] }]);
  });

  it('the same heat with no preparation behind it stops a repeat from the printer', async () => {
    const runId = await printed(whiskers);
    whiskers.sim.setStatus({ heater_bed: { target: 50 }, extruder: { target: 150 } });
    await until('the heat', () =>
      view(whiskers.id).snapshot.heaters.some(({ target }) => target > 0),
    );
    const { repeats } = await farm.t.clearing.clear(
      [{ printerId: whiskers.id, runId, outcome: 'repeat' }],
      null,
      'printer',
    );
    expect(repeats).toMatchObject([{ started: false, reasons: ['heating'] }]);
    expect(await farm.t.runs.open(whiskers.id)).toBeNull();
  });

  it('a repeat long after the preparation goes on over its heat, which nobody has touched', async () => {
    const runId = await printed(whiskers);
    await preparedAtScreen(whiskers);
    farm.t.clock.advance(PREPARATION_HEAT_MS + 1000);
    const { repeats } = await farm.t.clearing.clear(
      [{ printerId: whiskers.id, runId, outcome: 'repeat' }],
      null,
      'printer',
    );
    const [repeat] = repeats;
    if (repeat?.started !== true) throw new Error(`No repeat: ${JSON.stringify(repeats)}`);
    await until('the repeat', async () => {
      whiskers.sim.heatUp();
      return (await farm.t.runs.get(repeat.runId))?.state === 'printing';
    });
    whiskers.sim.finishPrint('complete');
    await until('the end', async () => (await farm.t.runs.get(repeat.runId))?.state === 'ended');
    await until('the plate waits', () => view(whiskers.id).state === 'awaiting_clear');
    await farm.t.clearing.clear([{ printerId: whiskers.id, runId: repeat.runId }], null);
  });

  it('a target a person changed long after the preparation stops a repeat', async () => {
    const runId = await printed(whiskers);
    await preparedAtScreen(whiskers);
    farm.t.clock.advance(PREPARATION_HEAT_MS + 1000);
    whiskers.sim.setStatus({ heater_bed: { target: 80 } });
    await until('the new target', () =>
      view(whiskers.id).snapshot.heaters.some(({ target }) => target === 80),
    );
    const { repeats } = await farm.t.clearing.clear(
      [{ printerId: whiskers.id, runId, outcome: 'repeat' }],
      null,
      'printer',
    );
    expect(repeats).toMatchObject([{ started: false, reasons: ['heating'] }]);
    expect(await farm.t.runs.open(whiskers.id)).toBeNull();
  });

  it('a repeat from the printer repeats only a plate this request cleared', async () => {
    const runId = await printed(whiskers);
    // The tile won the race: the plate is cleared before the printer's request is looked at.
    await farm.t.clearing.clear([{ printerId: whiskers.id, runId }], null);
    const runsBefore = (await farm.t.runs.list({ printerId: whiskers.id, limit: 50 })).length;
    const noticesBefore = (await repeatNotifications(whiskers.id)).length;
    const { repeats } = await farm.t.clearing.clear(
      [{ printerId: whiskers.id, outcome: 'repeat' }],
      null,
      'printer',
    );
    expect(repeats).toEqual([]);
    expect(await farm.t.runs.open(whiskers.id)).toBeNull();
    expect((await farm.t.runs.list({ printerId: whiskers.id, limit: 50 })).length).toBe(runsBefore);
    expect(await repeatNotifications(whiskers.id)).toHaveLength(noticesBefore);
    expect(view(whiskers.id).state).toBe('idle');
  });

  it('a bot press tells the person who pressed, with every reason', async () => {
    const runId = await printed(whiskers);
    await send('PUT', `/api/printers/${whiskers.id}/filament`, operator, {
      filament: { material: 'PLA', colour: 'black', remainingG: 20 },
    });
    const block = await send('POST', '/api/print-blocks', admin, {
      scope: { kind: 'printer', id: whiskers.id },
      note: 'cat nap',
      timing: { kind: 'once', until: null },
    });
    expect(block.statusCode).toBe(201);
    const user = await farm.t.accounts.findUserByUsername('mittens');
    const { repeats } = await farm.t.clearing.clear(
      [{ printerId: whiskers.id, runId, outcome: 'repeat' }],
      user?.id ?? null,
      'bot',
    );
    expect(repeats).toMatchObject([
      { started: false, reasons: expect.arrayContaining(['may_run_short', 'print_blocked']) },
    ]);
    const raised = await repeatNotifications(whiskers.id);
    const last = raised.at(-1);
    // The admin is a dispatcher, so hears of it too (notifications plan R7).
    const boss = await farm.t.accounts.findUserByUsername('whiskers');
    expect(last?.recipient_ids).toEqual([user?.id, boss?.id]);
    expect(last?.private_chat_ids?.sort()).toEqual([user?.id, boss?.id].sort());
    expect(last?.reason?.split(',').sort()).toEqual(['may_run_short', 'print_blocked']);
  });

  it('a print block stops the repeat and is never overridden', async () => {
    const runId = await printed(mittens);
    await send('POST', '/api/print-blocks', admin, {
      scope: { kind: 'printer', id: mittens.id },
      note: 'cat nap',
      timing: { kind: 'once', until: null },
    });
    const cleared = await clearAndRepeat(mittens, runId);
    expect(cleared.json().repeats).toMatchObject([{ started: false, reasons: ['print_blocked'] }]);
    expect(await farm.t.runs.open(mittens.id)).toBeNull();
  });

  it('a power budget with no slot now does not stop the repeat: it waits for power like any start', async () => {
    const location = await farm.t.locations.default();
    const source = await farm.t.powerSources.create({
      locationId: location.id,
      name: 'Socket',
      capacity: 1,
    });
    await farm.t.farm.announcePowerChanged(source.id);
    const luna = await farm.addPrinter('Luna', { powerSourceId: source.id });
    await send('PUT', `/api/printers/${luna.id}/filament`, operator, LOADED);
    const runId = await printed(luna);
    // The farm's own pre-heat on another printer holds the socket's only unit: its bed never warms.
    const heater = await farm.addPrinter('Heater', { powerSourceId: source.id });
    heater.sim.setHeatRate('heater_bed', 0);
    const heating = await farm.t.printStarts.start({
      printerId: heater.id,
      target: { kind: 'version', versionId: plate.versionId },
      slots: [{ slot: 0, spoolId: null, filamentId: null, manual: null }],
      by: null,
      power: 'wait',
      overrideBlock: false,
    });
    await until(
      'the pre-heat',
      async () => (await farm.t.runs.get(heating))?.state === 'preheating',
    );
    const cleared = await clearAndRepeat(luna, runId);
    const [repeat] = cleared.json().repeats;
    expect(repeat).toMatchObject({ started: true });
    await until(
      'the wait for power',
      async () => (await farm.t.runs.get(repeat.runId))?.state === 'waiting_for_power',
    );
    // The other bed reaches its target, the unit comes free, and the repeat goes on by itself. Luna's
    // bed is still warm from the print before, so its pre-heat is over in a moment: wait for the print.
    heater.sim.setHeatRate('heater_bed', 100);
    heater.sim.tick(1000);
    await repeatPrinting(luna, repeat.runId);
    expect(await repeatNotifications(luna.id)).toEqual([]);
  });

  it('a plate with no version is cleared all the same, and the others in the request with it', async () => {
    const cubeId = await cubePrinted(mittens);
    const wandId = await printed(whiskers);
    const cleared = await send('POST', '/api/printers/plate-cleared', operator, {
      printers: [
        { id: mittens.id, runId: cubeId, outcome: 'repeat' },
        { id: whiskers.id, runId: wandId, outcome: 'repeat' },
      ],
    });
    expect(cleared.statusCode).toBe(200);
    const [first, second] = cleared.json().repeats;
    expect(first).toEqual({
      started: false,
      printerId: mittens.id,
      reasons: ['no_version'],
      versionId: null,
    });
    expect(second).toMatchObject({ started: true });
    expect(view(mittens.id).state).toBe('idle');
    expect((await farm.t.runs.get(cubeId))?.settledAt).not.toBeNull();
    // The web opens the start dialog itself.
    expect(await repeatNotifications(mittens.id)).toEqual([]);
    await repeatPrinting(whiskers, second.runId);
    await reset(whiskers);

    // From the printer it is told.
    const again = await cubePrinted(mittens);
    const { repeats } = await farm.t.clearing.clear(
      [{ printerId: mittens.id, runId: again, outcome: 'repeat' }],
      null,
      'printer',
    );
    expect(repeats).toMatchObject([{ started: false, reasons: ['no_version'], versionId: null }]);
    expect((await repeatNotifications(mittens.id)).map((row) => row.reason)).toEqual([
      'no_version',
    ]);
  });

  it('the repeat route refuses a last print with no version', async () => {
    const refused = await send('POST', `/api/printers/${mittens.id}/repeat`, operator);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().code).toBe('repeat_no_version');
  });

  it('a printer with no known spool does not repeat', async () => {
    const runId = await printed(whiskers);
    await send('PUT', `/api/printers/${whiskers.id}/filament`, operator, { filament: null });
    expect(view(whiskers.id).spool).toBeNull();
    const cleared = await clearAndRepeat(whiskers, runId);
    expect(cleared.json().repeats).toEqual([
      {
        started: false,
        printerId: whiskers.id,
        reasons: ['spool_unknown'],
        versionId: plate.versionId,
      },
    ]);
  });

  it('a printer without tracking repeats a plate whose profile is on its list', async () => {
    const runId = await printed(mittens);
    await farm.t.farm.unlinkSpool(mittens.id, {
      kind: 'untracked',
      entries: [{ filamentProfileId: farm.pla, namedColourIds: [] }],
    });
    const [repeat] = (await clearAndRepeat(mittens, runId)).json().repeats;
    expect(repeat).toMatchObject({ started: true });
    await repeatPrinting(mittens, repeat.runId);
  });

  it('a printer without tracking does not repeat a plate whose profile is not on its list', async () => {
    const runId = await printed(whiskers);
    const other = await farm.t.colours.createProfile({
      name: 'Cat PETG Tabby',
      printerProfileId: (await farm.t.colours.getProfile(farm.pla))?.printerProfileId ?? '',
      material: 'PETG',
    });
    await farm.t.farm.unlinkSpool(whiskers.id, {
      kind: 'untracked',
      entries: [{ filamentProfileId: other.id, namedColourIds: [] }],
    });
    const cleared = await clearAndRepeat(whiskers, runId);
    expect(cleared.json().repeats).toMatchObject([{ started: false, reasons: ['not_on_list'] }]);
  });

  it('an empty printer does not repeat', async () => {
    const runId = await printed(whiskers);
    await farm.t.farm.unlinkSpool(whiskers.id, { kind: 'empty' });
    const cleared = await clearAndRepeat(whiskers, runId);
    expect(cleared.json().repeats).toMatchObject([{ started: false, reasons: ['no_filament'] }]);
  });

  it('a plate for several tools never repeats in one tap on a printer that keeps one spool', async () => {
    const _runId = await printed(mittens);
    // Same plate, a version that feeds two tools.
    const roleId = (await farm.t.parts.get(farm.handle))?.roles[0]?.id ?? '';
    const two = await farm.t.plates.addVersion(plate.id, {
      yields: { [farm.handle]: 4 },
      slots: [
        { slot: 0, filamentProfileId: farm.pla, grams: 20, feed: 'tool' },
        { slot: 1, filamentProfileId: farm.pla, grams: 20, feed: 'tool' },
      ],
      roles: [{ partId: farm.handle, roleId, slot: 0 }],
      bedTempC: 60,
      durationS: 3600,
    });
    farm.t.clock.advance(1000);
    const made = await farm.t.runs.create({
      printerId: mittens.id,
      printerName: 'Mittens',
      versionId: two.id,
      source: 'manager',
      startedBy: null,
      path: null,
      state: 'starting',
      yields: {},
      allocation: [],
      slots: [],
      overrides: { block: null, overBudget: false },
      at: farm.t.clock.now(),
    });
    await farm.t.runs.setState(made.id, 'printing', farm.t.clock.now());
    await farm.t.runs.setState(made.id, 'ended', farm.t.clock.now(), { outcome: 'complete' });
    farm.t.clock.advance(1000);
    await farm.t.farm.clearPlates([mittens.id], { userId: null, via: 'web' });
    const answer = await send('POST', `/api/printers/${mittens.id}/repeat`, operator);
    expect(answer.statusCode).toBe(200);
    expect(answer.json()).toMatchObject({ started: false, versionId: two.id });
    expect(answer.json().reasons).toContain('several_tools');
    expect(await farm.t.runs.open(mittens.id)).toBeNull();
  });

  it('a start that failed before printing is not the print to repeat', async () => {
    const runId = await printed(mittens);
    await farm.t.farm.clearPlates([mittens.id], { userId: null, via: 'web' });
    await until('idle', () => view(mittens.id).state === 'idle');
    farm.t.clock.advance(1000);
    const newer = await farm.versionAdded(plate.id);
    const failed = await farm.t.runs.create({
      printerId: mittens.id,
      printerName: 'Mittens',
      versionId: newer,
      source: 'manager',
      startedBy: null,
      path: null,
      state: 'starting',
      yields: {},
      allocation: [],
      slots: [],
      overrides: { block: null, overBudget: false },
      at: farm.t.clock.now(),
    });
    await farm.t.runs.setState(failed.id, 'ended', farm.t.clock.now(), { outcome: 'error' });
    const again = await send('POST', `/api/printers/${mittens.id}/repeat`, operator);
    expect(again.json()).toMatchObject({ started: true });
    const run = await repeatPrinting(mittens, again.json().runId);
    expect(run?.versionId).toBe(plate.versionId);
    expect(runId).not.toBe(run?.id);
  });

  it('an unexpected error in one repeat does not lose the others', async () => {
    const errors: unknown[] = [];
    const [mittensRun, whiskersRun] = [await printed(mittens), await printed(whiskers)];
    const clearing = new PlateClearing({
      farm: farm.t.farm,
      runs: farm.t.runs,
      rejectReasons: { offers: async () => true },
      onHookError: (error) => errors.push(error),
      repeats: {
        afterClear: async (printerId) => {
          if (printerId === whiskers.id) throw new Error('the cat unplugged it');
          return { started: true, runId: mittensRun };
        },
        notStarted: async (printerId, versionId, reasons) => ({
          started: false,
          printerId,
          reasons,
          versionId,
        }),
      },
    });
    const { repeats, views } = await clearing.clear(
      [
        { printerId: mittens.id, runId: mittensRun, outcome: 'repeat' },
        { printerId: whiskers.id, runId: whiskersRun, outcome: 'repeat' },
      ],
      null,
    );
    expect(repeats).toEqual([
      { started: true, runId: mittensRun },
      { started: false, printerId: whiskers.id, reasons: ['start_failed'], versionId: null },
    ]);
    expect(errors).toHaveLength(1);
    expect(views.map((v) => v.state)).toEqual(['idle', 'idle']);
  });

  it('the repeat route needs prints.start, and so does clear and repeat', async () => {
    const runId = await printed(whiskers);
    const noRepeat = await send('POST', `/api/printers/${whiskers.id}/repeat`, clearer);
    expect(noRepeat.statusCode).toBe(403);
    // Someone who may clear but not start can clear, and cannot clear and repeat: nothing clears.
    const noClear = await clearAndRepeat(whiskers, runId, clearer);
    expect(noClear.statusCode).toBe(403);
    expect(noClear.json().code).toBe('missing_permission');
    expect(view(whiskers.id).state).toBe('awaiting_clear');
    const plain = await send('POST', '/api/printers/plate-cleared', clearer, {
      printers: [{ id: whiskers.id, runId }],
    });
    expect(plain.statusCode).toBe(200);
    expect(plain.json().repeats).toEqual([]);
  });

  it('a plate that still waits is not repeated', async () => {
    await printed(mittens);
    const answer = await send('POST', `/api/printers/${mittens.id}/repeat`, operator);
    expect(answer.statusCode).toBe(200);
    expect(answer.json()).toMatchObject({ started: false, reasons: ['not_cleared'] });
  });
});

describe('what a repeat would meet', { timeout: 20_000 }, () => {
  it('a plate that waits on a printer with no known spool names it', async () => {
    await printed(whiskers);
    await send('PUT', `/api/printers/${whiskers.id}/filament`, operator, { filament: null });
    expect(await farm.t.repeats.outlook(whiskers.id)).toEqual({
      obstacles: ['spool_unknown'],
      runouts: [],
    });
  });

  it('a plate whose profile is not on the list of a printer without tracking names it', async () => {
    await printed(whiskers);
    const other = await farm.t.colours.createProfile({
      name: 'Cat ASA Ginger',
      printerProfileId: (await farm.t.colours.getProfile(farm.pla))?.printerProfileId ?? '',
      material: 'ASA',
    });
    await farm.t.farm.unlinkSpool(whiskers.id, {
      kind: 'untracked',
      entries: [{ filamentProfileId: other.id, namedColourIds: [] }],
    });
    expect(await farm.t.repeats.outlook(whiskers.id)).toEqual({
      obstacles: ['not_on_list'],
      runouts: [],
    });
  });

  it('a spool that lasts and a print block say nothing', async () => {
    await printed(whiskers);
    await send('POST', '/api/print-blocks', admin, {
      scope: { kind: 'printer', id: whiskers.id },
      note: 'cat nap',
      timing: { kind: 'once', until: null },
    });
    expect(await farm.t.repeats.outlook(whiskers.id)).toEqual({ obstacles: [], runouts: [] });
  });

  it('a spool entered by hand that may run short is no obstacle and has no advice', async () => {
    await printed(whiskers);
    await send('PUT', `/api/printers/${whiskers.id}/filament`, operator, {
      filament: { material: 'PLA', colour: 'black', remainingG: 20 },
    });
    // A runout is placed only on a Spoolman spool (repeat-advice.e2e.test.ts).
    expect(await farm.t.repeats.outlook(whiskers.id)).toEqual({ obstacles: [], runouts: [] });
  });

  it('a printer whose last print has no version says so', async () => {
    await cubePrinted(whiskers);
    expect(await farm.t.repeats.outlook(whiskers.id)).toEqual({
      obstacles: ['no_version'],
      runouts: [],
    });
  });
});

describe('repeating a one-off file', { timeout: 20_000 }, () => {
  let tiger: Cat;

  /** Prints the one-off file once on the cat, to the end; the plate waits to be cleared. */
  async function oneOffPrinted(cat: Cat, uploadId: string): Promise<string> {
    farm.t.clock.advance(1000);
    const started = await send('POST', `/api/printers/${cat.id}/print`, operator, {
      uploadId,
      spool: null,
      overrideBlock: false,
      power: 'wait',
    });
    expect(started.statusCode).toBe(202);
    const runId: string = started.json().runId;
    await until('a bed target', () => (view(cat.id).snapshot.heaters[0]?.target ?? 0) > 0);
    cat.sim.heatUp();
    await until('the print', async () => (await farm.t.runs.get(runId))?.state === 'printing');
    cat.sim.finishPrint('complete');
    await until('the end', async () => (await farm.t.runs.get(runId))?.state === 'ended');
    await until('the plate waits', () => view(cat.id).state === 'awaiting_clear');
    farm.t.clock.advance(1000);
    return runId;
  }

  beforeAll(async () => {
    tiger = await farm.addPrinter('Tiger');
    cats.push(tiger);
    await send('PUT', `/api/printers/${tiger.id}/settings`, admin, { quirkScreenPrepares: 'on' });
    await send('PUT', `/api/printers/${tiger.id}/filament`, operator, LOADED);
  });

  it('starts the same file again while the farm keeps it', async () => {
    const uploadId = await farm.oneOffOf('Keychain cat.gcode');
    const runId = await oneOffPrinted(tiger, uploadId);
    const cleared = await clearAndRepeat(tiger, runId);
    const [repeat] = cleared.json().repeats;
    expect(repeat).toMatchObject({ started: true });
    const run = await repeatPrinting(tiger, repeat.runId);
    expect(run).toMatchObject({ uploadId, versionId: null, allocation: [] });
    expect(run?.path).toBe((await farm.t.runs.get(runId))?.path);
  });

  it("goes on over the heat of the printer's own preparation, as a version does", async () => {
    const uploadId = await farm.oneOffOf('Prepared cat.gcode');
    const runId = await oneOffPrinted(tiger, uploadId);
    await preparedAtScreen(tiger);
    const { repeats } = await farm.t.clearing.clear(
      [{ printerId: tiger.id, runId, outcome: 'repeat' }],
      null,
      'printer',
    );
    expect(repeats).toMatchObject([{ started: true }]);
    await until(
      'the log',
      async () => (await logged(tiger.id, 'start_over_preparation_heat')).length === 1,
    );
  });

  it('says why a one-off file does not repeat, naming the file for the start dialog', async () => {
    const uploadId = await farm.oneOffOf('Short cat.gcode');
    const runId = await oneOffPrinted(tiger, uploadId);
    await send('PUT', `/api/printers/${tiger.id}/filament`, operator, {
      filament: { material: 'PLA', colour: 'black', remainingG: 20 },
    });
    const cleared = await clearAndRepeat(tiger, runId);
    expect(cleared.json().repeats).toEqual([
      {
        started: false,
        printerId: tiger.id,
        reasons: ['may_run_short'],
        versionId: null,
        uploadId,
      },
    ]);
  });

  it('a discarded file is gone: the route refuses and clear and repeat says so', async () => {
    const uploadId = await farm.oneOffOf('Gone cat.gcode');
    const runId = await oneOffPrinted(tiger, uploadId);
    await farm.t.uploads.markDiscarded(uploadId, null);
    const refused = await send('POST', `/api/printers/${tiger.id}/repeat`, operator);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().code).toBe('repeat_file_gone');
    const cleared = await clearAndRepeat(tiger, runId);
    expect(cleared.json().repeats).toEqual([
      {
        started: false,
        printerId: tiger.id,
        reasons: ['file_gone'],
        versionId: null,
        uploadId,
      },
    ]);
    expect(await farm.t.runs.open(tiger.id)).toBeNull();
  });
});
