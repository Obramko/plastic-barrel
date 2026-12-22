import type { ChangePress, ChangeStep, FilamentChange } from '@plastic-barrel/core';
import { catSpoolStock, type MoonrakerSim, SimSpoolmanServer } from '@plastic-barrel/moonraker-sim';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FilamentChanges, type FilamentChangesDeps } from './filament-change.ts';
import { type PrintFarm, printFarm, until } from './print-test-support.ts';

/**
 * The guided filament change on simulated printers (filament change design). Luna has one head with
 * pink spool 1 on it and macros that take a temperature; pink spool 5 is on the shelf, and so are
 * grey PETG spools 2 and 6. Twins has two heads and macros that take a tool.
 */
let farm: PrintFarm;
let spoolman: SimSpoolmanServer;
let admin: string;
let luna: { id: string; sim: MoonrakerSim };
let twins: { id: string; sim: MoonrakerSim };

const FILE = 'laser-mouse.gcode';
const SENSOR = 'filament_switch_sensor runout';

function send(method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) {
  return farm.t.app.inject({
    method,
    url,
    cookies: { pb_session: admin },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
}

const view = (id = luna.id) => {
  const found = farm.t.farm.view(id);
  if (found === null) throw new Error('No printer');
  return found;
};
const change = (id = luna.id) => view(id).filamentChange ?? null;
const target = (id = luna.id) =>
  view(id).snapshot.heaters.find((heater) => heater.id === 'extruder')?.target;
const url = (rest = '', id = luna.id) => `/api/printers/${id}/filament-change${rest}`;
const press = (what: ChangePress, step: ChangeStep, id = luna.id) =>
  send('POST', url('/press', id), { press: what, step });
const at = (step: ChangeStep, id = luna.id) =>
  until(`the step ${step}`, () => {
    // What waits for a nozzle looks at it every second of the test clock.
    const sim = id === luna.id ? luna.sim : twins.sim;
    if ((target(id) ?? 0) > 0) sim.heatUp();
    void farm.t.lightSchedule.advance(1000);
    const now = change(id);
    return now?.step === step && (now.failure !== null || !working(now));
  });
const working = ({ step }: FilamentChange) => ['unload', 'load', 'feed'].includes(step);

async function begin(body: object = {}) {
  const answer = await send('POST', url(), {
    tool: 0,
    tempC: 220,
    spool: { spoolId: '5' },
    ...body,
  });
  expect(answer.statusCode, answer.body).toBe(204);
}

/** From the start to "Does it run clean?". */
async function loadedUp(body: object = {}) {
  await begin(body);
  await at('pull');
  expect((await press('pulled', 'pull')).statusCode).toBe(204);
  expect((await press('load', 'insert')).statusCode).toBe(204);
  await at('look');
}

beforeAll(async () => {
  spoolman = await new SimSpoolmanServer(catSpoolStock(8)).start();
  farm = await printFarm();
  const { t } = farm;
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  admin = await t.login('whiskers', 'purr-purr');
  await send('POST', '/api/external-services', {
    type: 'spoolman',
    name: 'Shelf Spoolman',
    url: spoolman.url,
  });
  const macros = (sim: MoonrakerSim) => sim.addMacros({ FILAMENT_IN: {}, FILAMENT_OUT: {} });
  luna = await farm.addPrinter('Luna', {}, undefined, macros, {
    spoolman: spoolman.asPrinterSpoolman(1),
  });
  twins = await farm.addPrinter('Twins', {}, undefined, (sim) => {
    macros(sim);
    sim.giveTools([{ spoolId: null }, { spoolId: null }]);
    sim.addSecondNozzle();
  });
  for (const [id, more] of [
    [luna.id, {}],
    [twins.id, { toolParam: 'TOOL' }],
  ] as const) {
    const bound = await send('PUT', `/api/printers/${id}/settings`, {
      loadFilamentMacro: { command: 'FILAMENT_IN', tempParam: 'TEMP', ...more },
      unloadFilamentMacro: { command: 'FILAMENT_OUT', tempParam: 'TEMP', ...more },
    });
    expect(bound.statusCode, bound.body).toBe(200);
  }
}, 60_000);

beforeEach(async () => {
  luna.sim.setFilament(true);
  luna.sim.setFilamentSensorEnabled(false);
  const put = await send('PUT', `/api/printers/${luna.id}/filament`, { spoolId: '1' });
  expect(put.statusCode, put.body).toBe(200);
  await farm.t.farm.setMode(luna.id, 'auto');
});

afterEach(async () => {
  luna.sim.fail('printer.gcode.script', null);
  for (const id of [luna.id, twins.id]) {
    await farm.t.filamentChange.whenIdle();
    if (change(id) !== null) await send('DELETE', url('', id));
  }
  if (view().snapshot.job.state !== 'standby') {
    luna.sim.finishPrint('complete');
    await until('no print', () => !['printing', 'paused'].includes(view().snapshot.job.state));
  }
  await farm.t.farm.clearPlates([luna.id], { userId: null, via: 'web' });
  await farm.t.farm.clearNeedsCheck([luna.id], { userId: null, via: 'web' });
});

afterAll(async () => {
  await farm?.close();
  await spoolman?.close();
});

describe('a filament change on an idle printer', () => {
  it('leads from unloading to the new spool on the printer and back to auto', async () => {
    const suggested = (await send('GET', url('/suggestion'))).json();
    expect(suggested).toMatchObject({
      tool: 0,
      tools: [0],
      reason: 'same_filament',
      spool: { id: '5' },
    });
    await begin();
    await at('pull');
    expect(luna.sim.macroRuns.at(-1)).toBe('FILAMENT_OUT TEMP=220');
    expect(change()).toMatchObject({ fromAuto: true, inPause: false, spool: { id: '5' } });
    expect(view().mode).toBe('manual');

    await press('pulled', 'pull');
    expect(change()?.step).toBe('insert');
    await press('load', 'insert');
    await at('look');
    expect(luna.sim.macroRuns.at(-1)).toBe('FILAMENT_IN TEMP=220');

    const fed = luna.sim.fedMm;
    await press('feed', 'look');
    await at('look');
    expect(luna.sim.fedMm - fed).toBe(50);
    expect(target()).toBe(220);

    // It caught somewhere: the person puts it in again.
    await press('retry', 'look');
    expect(change()).toMatchObject({ step: 'insert', attempt: 2 });
    await press('load', 'insert');
    await at('look');
    expect((await press('clean', 'look')).statusCode).toBe(204);
    expect(change()).toMatchObject({ step: 'done', recorded: true, failure: null });
    expect(view().spool?.id).toBe('5');
    await until('the nozzle off', () => target() === 0);

    expect((await send('POST', url('/finish'), { backToAuto: true })).statusCode).toBe(204);
    expect(change()).toBeNull();
    expect(view().mode).toBe('auto');
    expect(await farm.t.filamentChanges.list()).toEqual([]);
  });

  it('refuses a press on a step already left, and a second change', async () => {
    await begin();
    await at('pull');
    expect((await press('pulled', 'pull')).statusCode).toBe(204);
    expect((await press('pulled', 'pull')).json().code).toBe('change_moved_on');
    expect((await press('clean', 'insert')).json().code).toBe('change_moved_on');
    const again = await send('POST', url(), { tool: 0, tempC: 220, spool: null });
    expect(again.json().code).toBe('filament_change_open');
  });

  it('starts no print meanwhile', async () => {
    const plate = await farm.plateOf('Wand handles');
    await begin();
    await at('pull');
    const started = await send('POST', `/api/printers/${luna.id}/print`, {
      versionId: plate.versionId,
      spool: null,
      overrideBlock: false,
      power: 'wait',
    });
    expect(started.statusCode).toBe(409);
    expect(started.json().code).toBe('filament_change_open');
  });

  it('asks for the spool at the end when it was left for later', async () => {
    await loadedUp({ spool: null });
    await press('clean', 'look');
    expect(change()).toMatchObject({ step: 'done', recorded: false });
    const early = await send('POST', url('/finish'), { backToAuto: false });
    expect(early.json().code).toBe('spool_not_recorded');
    expect((await send('PUT', url('/spool'), { spoolId: '99' })).json().code).toBe(
      'spool_not_found',
    );
    expect((await send('PUT', url('/spool'), { spoolId: '2' })).statusCode).toBe(204);
    expect(change()).toMatchObject({ recorded: true, spool: { id: '2', material: 'PETG' } });
    expect(view().spool?.id).toBe('2');
    expect((await send('POST', url('/finish'), { backToAuto: false })).statusCode).toBe(204);
    expect(view().mode).toBe('manual');
  });

  it('keeps the step when the printer fails, with its answer, and tries again', async () => {
    await begin();
    await at('pull');
    await press('pulled', 'pull');
    luna.sim.fail('printer.gcode.script', 'The feeder slipped');
    await press('load', 'insert');
    await at('load');
    expect(change()?.failure).toContain('The feeder slipped');
    luna.sim.fail('printer.gcode.script', null);
    await press('load', 'load');
    await at('look');
    expect(change()?.failure).toBeNull();
  });

  it('stopped with the old filament out, leaves the printer empty and cold', async () => {
    await begin();
    await at('pull');
    await press('pulled', 'pull');
    expect((await send('DELETE', url())).statusCode).toBe(204);
    expect(change()).toBeNull();
    expect(view().empty).not.toBeNull();
    await until('the nozzle off', () => target() === 0);

    // An empty printer has nothing to unload.
    await begin();
    expect(change()?.step).toBe('insert');
  });

  it('switches the nozzle off after 15 minutes in which nobody acted, and keeps the step', async () => {
    await begin();
    // The macro of the simulator heats nothing, so the test does it for it.
    await at('pull');
    await send('PUT', `/api/printers/${luna.id}/heaters/extruder`, { targetC: 220 });
    await until('the heat', () => target() === 220);
    farm.t.clock.advance(14 * 60_000);
    farm.t.filamentChange.tick();
    await farm.t.filamentChange.whenIdle();
    expect(target()).toBe(220);
    farm.t.clock.advance(60_000);
    farm.t.filamentChange.tick();
    await until('the nozzle off', () => target() === 0);
    await until('the note', () => change()?.heatOff === true);
    expect(change()?.step).toBe('pull');
  });

  it('says the nozzle is off when the printer switched it off first', async () => {
    await begin();
    await at('pull');
    expect(target()).toBe(0);
    farm.t.clock.advance(15 * 60_000);
    farm.t.filamentChange.tick();
    await farm.t.filamentChange.whenIdle();
    expect(change()).toMatchObject({ step: 'pull', heatOff: true });
  });

  it('refuses a printer without the macros', async () => {
    await send('PUT', `/api/printers/${luna.id}/settings`, { unloadFilamentMacro: null });
    const refused = await send('POST', url(), { tool: 0, tempC: 220, spool: null });
    expect(refused.json().code).toBe('no_binding');
    await send('PUT', `/api/printers/${luna.id}/settings`, {
      unloadFilamentMacro: { command: 'FILAMENT_OUT', tempParam: 'TEMP' },
    });
  });
});

describe('the filament sensor in a change', () => {
  it('moves on the step that asks to pull, once the filament it read is gone', async () => {
    luna.sim.setFilamentSensorEnabled(true);
    await until('the sensor on', () =>
      view().snapshot.filamentSensors.some((sensor) => sensor.enabled),
    );
    await begin();
    await at('pull');
    luna.sim.setFilament(false);
    await at('insert');
    // New filament in the sensor feeds nothing before the press.
    luna.sim.setFilament(true);
    await until('filament', () => view().snapshot.filamentSensors[0]?.filamentDetected === true);
    await farm.t.filamentChange.whenIdle();
    expect(change()?.step).toBe('insert');
  });

  it('says nothing when it read no filament as the step began', async () => {
    luna.sim.setStatus({ [SENSOR]: { enabled: true, filament_detected: false } });
    await until('no filament', () =>
      view().snapshot.filamentSensors.some((one) => one.enabled && !one.filamentDetected),
    );
    await begin();
    await at('pull');
    luna.sim.setStatus({ [SENSOR]: { filament_detected: true } });
    luna.sim.setStatus({ [SENSOR]: { filament_detected: false } });
    await farm.t.filamentChange.whenIdle();
    expect(change()?.step).toBe('pull');
  });
});

describe('a filament change in a pause', () => {
  it('gives the nozzle its heat back and ends once the print goes on', async () => {
    luna.sim.files.put(FILE, new Uint8Array(1));
    luna.sim.startPrint(FILE);
    await until('printing', () => view().snapshot.job.state === 'printing');
    expect((await send('POST', url(), { tool: 0, tempC: 220, spool: null })).json().code).toBe(
      'printing',
    );
    await send('PUT', `/api/printers/${luna.id}/heaters/extruder`, { targetC: 205 });
    luna.sim.pausePrint();
    await until('paused', () => view().snapshot.job.state === 'paused' && target() === 205);
    await loadedUp({ tempC: 230 });
    expect(change()).toMatchObject({ inPause: true });
    await press('feed', 'look');
    await at('look');
    expect(target()).toBe(230);
    await press('clean', 'look');
    await until('the heat of the print', () => target() === 205);
    expect(change()).toMatchObject({ step: 'done', recorded: true });

    expect((await send('POST', `/api/printers/${luna.id}/resume`)).statusCode).toBe(204);
    await until('the change to end', () => change() === null);
    expect(view().spool?.id).toBe('5');
  });
});

describe('a printer with two heads', () => {
  it('changes the filament of the head asked for', async () => {
    const suggested = (await send('GET', url('/suggestion?tool=1', twins.id))).json();
    expect(suggested).toMatchObject({ tool: 1, tools: [0, 1] });
    const answer = await send('POST', url('', twins.id), { tool: 1, tempC: 240, spool: null });
    expect(answer.statusCode, answer.body).toBe(204);
    await at('pull', twins.id);
    expect(twins.sim.macroRuns.at(-1)).toBe('FILAMENT_OUT TEMP=240 TOOL=1');
    const none = await send('POST', url('', luna.id), { tool: 1, tempC: 240, spool: null });
    expect(none.json().code).toBe('unknown_tool');
  });
});

describe('what goes in', () => {
  it('is filament for the first queued plate that does not take what is loaded', async () => {
    const { t } = farm;
    await t.colours.linkProfile(farm.pla, ['1']);
    const plate = await farm.plateOf('Wand handles for the queue');
    const walk = await t.queues.forPrinter(luna.id);
    const manual = walk.location.find((queue) => queue.preset === 'manual');
    const row = await t.queues.addRow(
      manual?.id ?? '',
      { plateIds: [plate.id], targets: { [farm.handle]: 4 }, rules: { [farm.handle]: [] } },
      { newAt: 1 },
    );
    await send('PUT', `/api/printers/${luna.id}/filament`, { spoolId: '2' });
    const suggested = (await send('GET', url('/suggestion'))).json();
    expect(suggested).toMatchObject({
      reason: 'next_plate',
      plate: { name: 'Wand handles for the queue' },
      profileId: farm.pla,
      spool: { id: '8', filament: { name: 'Cat PLA Black' } },
    });
    expect(suggested.needsG).toBeGreaterThan(0);
    await t.queues.removeRow(row.id);
  });
});

it('a server that stopped while the printer worked says the step was interrupted', async () => {
  const now = farm.t.clock.now();
  const left: FilamentChange = {
    printerId: luna.id,
    tool: 0,
    step: 'load',
    failure: null,
    attempt: 1,
    tempC: 220,
    foundC: 0,
    inPause: false,
    fromAuto: false,
    spool: null,
    takeFromPrinterId: null,
    recorded: false,
    oldOut: true,
    sensorLoaded: false,
    heatOff: false,
    startedAt: now,
    startedBy: { userId: null, name: 'Ann', via: 'web' },
    actedAt: now,
  };
  await farm.t.filamentChanges.save(left);
  const after = new FilamentChanges({
    ...farm.t,
    hooks: { ...farm.t.hooks, printerUpdated: { tapPromise: () => {} } },
    onHookError: () => {},
  } as unknown as FilamentChangesDeps);
  await after.start();
  await after.stop();
  expect(change()).toMatchObject({ step: 'load', failure: 'interrupted' });
  await farm.t.farm.noteFilamentChange(luna.id, null);
  await farm.t.filamentChanges.remove(luna.id);
});
