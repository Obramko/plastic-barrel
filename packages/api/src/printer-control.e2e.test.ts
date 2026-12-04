import type { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type PrintFarm, printFarm, until } from './print-test-support.ts';

let farm: PrintFarm;
let operator: string;
let admin: string;
let tiger: { id: string; sim: MoonrakerSim };

const FILE = 'laser-mouse.gcode';

function send(
  cookie: string,
  method: 'GET' | 'POST' | 'PUT',
  url: string,
  payload?: Record<string, unknown>,
) {
  return farm.t.app.inject({
    method,
    url,
    cookies: { pb_session: cookie },
    ...(payload === undefined ? {} : { payload }),
  });
}

const view = () => farm.t.farm.view(tiger.id);
const log = async () =>
  (
    await farm.t.app.inject({
      method: 'GET',
      url: `/api/printers/${tiger.id}/log`,
      cookies: { pb_session: admin },
    })
  ).json() as Array<{
    condition: string;
    subject: string | null;
    message: string | null;
    value: number | null;
    via: string | null;
    failed: boolean;
  }>;

async function startPrint(): Promise<void> {
  tiger.sim.files.put(FILE, new Uint8Array(1));
  tiger.sim.startPrint(FILE);
  await until('printing', () => view()?.snapshot.job.state === 'printing');
}

/** Ends whatever runs, clears the plate and the check, and puts Tiger back in auto. */
async function settle(): Promise<void> {
  const state = view()?.snapshot.job.state;
  if (state === 'printing' || state === 'paused') tiger.sim.finishPrint('complete');
  if (view()?.snapshot.klippy !== 'ready') {
    tiger.sim.tick(60);
    await until('Klipper back', () => view()?.snapshot.klippy === 'ready');
  }
  await until('no print', () => {
    const job = view()?.snapshot.job.state;
    return job !== 'printing' && job !== 'paused';
  });
  const by = { userId: null, via: 'web' as const };
  await farm.t.farm.clearPlates([tiger.id], by);
  await farm.t.farm.clearNeedsCheck([tiger.id], by);
  await farm.t.farm.setMode(tiger.id, 'auto');
}

beforeAll(async () => {
  farm = await printFarm();
  await farm.t.createUser('bob', 'purr-purr-purr', ['operator']);
  await farm.t.createUser('alice', 'hiss-hiss-hiss', ['admin']);
  operator = await farm.t.login('bob', 'purr-purr-purr');
  admin = await farm.t.login('alice', 'hiss-hiss-hiss');
  tiger = await farm.addPrinter('Tiger', {}, undefined, (sim) => {
    sim.addMacros({
      FILAMENT_IN: { description: 'Loads filament at a temperature' },
      PURR_CLEAN_NOZZLE: { description: 'Wipes the nozzle on the brush' },
      PURR_SCREWS: {},
      _HELPER: {},
    });
    sim.addLevelling('z_tilt');
    sim.addScrewsTilt();
    sim.setScrewProbeMs(150);
    sim.addFans({ part: true, generic: ['exhaust'], auto: ['heater_fan hotend'] });
  });
}, 60_000);

afterAll(async () => {
  await farm?.close();
});

beforeEach(async () => {
  await settle();
});

describe('printer control from the API', () => {
  it('homing an idle auto printer switches it to manual and logs the person', async () => {
    const homed = await send(operator, 'POST', `/api/printers/${tiger.id}/home`);
    expect(homed.statusCode).toBe(204);
    expect(tiger.sim.toolhead.homedAxes).toBe('xyz');
    expect(view()?.mode).toBe('manual');
    tiger.sim.setSavePending(true);
    const control = (await send(operator, 'GET', `/api/printers/${tiger.id}/control`)).json();
    expect(control).toMatchObject({
      position: { X: 220, Y: 220, Z: 0 },
      homedAxes: 'xyz',
      saveSections: ['probe'],
      autoFans: ['heater_fan hotend'],
      spoolBedC: null,
    });
    tiger.sim.setSavePending(false);
    const listed = (await send(operator, 'GET', '/api/printers')).json() as Array<{
      id: string;
      manualBy: unknown;
    }>;
    expect(listed.find((printer) => printer.id === tiger.id)?.manualBy).toMatchObject({
      name: 'bob',
      via: 'web',
      action: 'home',
    });
    expect((await log()).find((entry) => entry.condition === 'homed')).toMatchObject({
      subject: 'bob',
      via: 'web',
      failed: false,
    });
  });

  it('pauses, resumes and cancels a print, and leaves the mode alone', async () => {
    await startPrint();
    expect((await send(operator, 'POST', `/api/printers/${tiger.id}/pause`)).statusCode).toBe(204);
    await until('paused', () => view()?.snapshot.job.state === 'paused');
    // Any pause, not only a filament change: the operator holds prints.pause.
    expect((await send(operator, 'POST', `/api/printers/${tiger.id}/resume`)).statusCode).toBe(204);
    await until('printing again', () => view()?.snapshot.job.state === 'printing');
    const cancelled = await send(operator, 'POST', `/api/printers/${tiger.id}/cancel-print`);
    expect(cancelled.statusCode).toBe(204);
    await until('cancelled', () => view()?.snapshot.job.state === 'cancelled');
    expect(view()?.mode).toBe('auto');
    const conditions = (await log()).map((entry) => entry.condition);
    expect(conditions).toEqual(
      expect.arrayContaining(['print_paused', 'print_resumed', 'print_cancelled']),
    );
  });

  it('refuses a move while printing, and a resume of a print that is not paused', async () => {
    await startPrint();
    const moved = await send(operator, 'POST', `/api/printers/${tiger.id}/move`, {
      axis: 'X',
      distanceMm: 10,
    });
    expect(moved.statusCode).toBe(409);
    expect(moved.json().code).toBe('printing');
    const resumed = await send(operator, 'POST', `/api/printers/${tiger.id}/resume`);
    expect(resumed.json().code).toBe('not_paused');
  });

  it('logs a move Klipper refuses with its answer, and merges repeated moves', async () => {
    await send(operator, 'POST', `/api/printers/${tiger.id}/motors-off`);
    const refused = await send(operator, 'POST', `/api/printers/${tiger.id}/move`, {
      axis: 'X',
      distanceMm: 10,
    });
    expect(refused.statusCode).toBe(502);
    expect(refused.json().code).toBe('command_failed');
    expect(
      (await log()).find((entry) => entry.condition === 'moved' && entry.failed),
    ).toMatchObject({
      message: expect.stringContaining('Must home axis first'),
    });
    await send(operator, 'POST', `/api/printers/${tiger.id}/home`);
    for (const distanceMm of [-10, -10, -1]) {
      const moved = await send(operator, 'POST', `/api/printers/${tiger.id}/move`, {
        axis: 'Y',
        distanceMm,
      });
      expect(moved.statusCode).toBe(204);
    }
    const moves = (await log()).filter((entry) => entry.condition === 'moved' && !entry.failed);
    expect(moves.map((entry) => entry.message)).toEqual(['Y -21']);
  });

  it('loads filament through a binding that takes the temperature and the tool', async () => {
    const bound = await send(admin, 'PUT', `/api/printers/${tiger.id}/settings`, {
      loadFilamentMacro: { command: 'FILAMENT_IN', tempParam: 'EXTRUDER_TEMP', toolParam: 'TOOL' },
    });
    expect(bound.statusCode).toBe(200);
    const control = (await send(operator, 'GET', `/api/printers/${tiger.id}/control`)).json();
    expect(control.bindings.load_filament).toMatchObject({ command: 'FILAMENT_IN', present: true });
    expect(control.bindings.level).toMatchObject({ command: 'Z_TILT_ADJUST', from: 'printer' });
    const without = await send(
      operator,
      'POST',
      `/api/printers/${tiger.id}/maintenance/load_filament`,
      {},
    );
    expect(without.json().code).toBe('temperature_needed');
    const loaded = await send(
      operator,
      'POST',
      `/api/printers/${tiger.id}/maintenance/load_filament`,
      { tempC: 215 },
    );
    expect(loaded.statusCode).toBe(204);
    expect(tiger.sim.macroRuns.at(-1)).toBe('FILAMENT_IN EXTRUDER_TEMP=215 TOOL=0');
    expect((await log()).find((entry) => entry.condition === 'filament_loaded')).toMatchObject({
      message: 'FILAMENT_IN 215 °C',
    });
  });

  it('shows the objects of a print on the bed and excludes one', async () => {
    const wand = [
      'EXCLUDE_OBJECT_DEFINE NAME=handle_1 CENTER=70,80 POLYGON=[[60,70],[80,70],[80,90],[60,90]]',
      'EXCLUDE_OBJECT_DEFINE NAME=handle_2 CENTER=100,80 POLYGON=[[90,70],[110,70],[110,90],[90,90]]',
      'EXCLUDE_OBJECT_DEFINE NAME=handle_3 CENTER=130,80',
    ].join('\n');
    tiger.sim.files.put('wand.gcode', new TextEncoder().encode(wand));
    tiger.sim.startPrint('wand.gcode');
    await until('printing', () => view()?.snapshot.job.state === 'printing');
    tiger.sim.setCurrentObject('handle_1');

    const objects = await send(operator, 'GET', `/api/printers/${tiger.id}/print-objects`);
    expect(objects.statusCode).toBe(200);
    expect(objects.json()).toEqual({
      bed: view()?.snapshot.axisLimits,
      objects: [
        {
          name: 'HANDLE_1',
          center: [70, 80],
          polygon: [
            [60, 70],
            [80, 70],
            [80, 90],
            [60, 90],
          ],
        },
        {
          name: 'HANDLE_2',
          center: [100, 80],
          polygon: [
            [90, 70],
            [110, 70],
            [110, 90],
            [90, 90],
          ],
        },
        { name: 'HANDLE_3', center: [130, 80], polygon: null },
      ],
      excluded: [],
      current: 'HANDLE_1',
    });

    const unknown = await send(operator, 'POST', `/api/printers/${tiger.id}/exclude-object`, {
      name: 'laser_mouse',
    });
    expect(unknown.statusCode).toBe(409);
    expect(unknown.json()).toMatchObject({ code: 'unknown_object' });

    const excluded = await send(operator, 'POST', `/api/printers/${tiger.id}/exclude-object`, {
      name: 'handle_2',
    });
    expect(excluded.statusCode).toBe(204);
    expect(tiger.sim.sentScripts.at(-1)).toBe('EXCLUDE_OBJECT NAME="HANDLE_2"');
    expect(view()?.mode).toBe('auto');
    expect((await log()).find((entry) => entry.condition === 'object_excluded')).toMatchObject({
      subject: 'bob',
      message: 'HANDLE_2',
      failed: false,
    });

    // Pressed twice, or by two people at once: done, and nothing more reaches the printer.
    const sent = tiger.sim.sentScripts.length;
    const again = await send(operator, 'POST', `/api/printers/${tiger.id}/exclude-object`, {
      name: 'HANDLE_2',
    });
    expect(again.statusCode).toBe(204);
    expect(tiger.sim.sentScripts).toHaveLength(sent);

    await send(operator, 'POST', `/api/printers/${tiger.id}/exclude-object`, { name: 'HANDLE_1' });
    const last = await send(operator, 'POST', `/api/printers/${tiger.id}/exclude-object`, {
      name: 'HANDLE_3',
    });
    expect(last.statusCode).toBe(409);
    expect(last.json()).toMatchObject({ code: 'last_object' });
    expect(
      (
        (await send(operator, 'GET', `/api/printers/${tiger.id}/print-objects`)).json() as {
          excluded: string[];
        }
      ).excluded,
    ).toEqual(['HANDLE_2', 'HANDLE_1']);
  });

  it('excludes nothing on a printer with no print', async () => {
    const refused = await send(operator, 'POST', `/api/printers/${tiger.id}/exclude-object`, {
      name: 'HANDLE_1',
    });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ code: 'no_print' });
  });

  it('babysteps a print, then saves the offset and Klipper restarts without a check', async () => {
    await startPrint();
    for (const adjustMm of [-0.025, -0.025]) {
      const step = await send(operator, 'POST', `/api/printers/${tiger.id}/babystep`, { adjustMm });
      expect(step.statusCode).toBe(204);
    }
    const babysteps = (await log()).filter((entry) => entry.condition === 'babystep');
    expect(babysteps).toHaveLength(1);
    expect(babysteps[0]?.value).toBeCloseTo(-0.05);
    expect(view()?.mode).toBe('auto');
    tiger.sim.finishPrint('complete');
    await until('done', () => view()?.snapshot.job.state === 'complete');
    const control = (await send(operator, 'GET', `/api/printers/${tiger.id}/control`)).json();
    expect(control.unsavedZOffsetMm).toBeCloseTo(-0.05);
    expect(control.actions.save_config).toBeNull();
    const saved = await send(operator, 'POST', `/api/printers/${tiger.id}/save-config`);
    expect(saved.statusCode).toBe(204);
    expect(tiger.sim.sentScripts.slice(-2)).toEqual(['Z_OFFSET_APPLY_PROBE', 'SAVE_CONFIG']);
    await until('Klipper away', () => view()?.snapshot.klippy !== 'ready');
    tiger.sim.tick(60);
    await until('Klipper back', () => view()?.snapshot.klippy === 'ready');
    expect(view()?.needsCheck).toBeNull();
    const again = await send(operator, 'POST', `/api/printers/${tiger.id}/save-config`);
    expect(again.json().code).toBe('nothing_to_save');
  });

  it('runs an allowed macro for an admin only, and refuses one off the list', async () => {
    await send(admin, 'PUT', `/api/printers/${tiger.id}/settings`, {
      allowedMacros: ['PURR_CLEAN_NOZZLE', 'HISS'],
    });
    const listed = (await send(admin, 'GET', `/api/printers/${tiger.id}/macros`)).json();
    expect(listed).toEqual([
      { name: 'PURR_CLEAN_NOZZLE', description: 'Wipes the nozzle on the brush', present: true },
      { name: 'HISS', description: null, present: false },
    ]);
    const candidates = (
      await send(admin, 'GET', `/api/printers/${tiger.id}/macro-candidates`)
    ).json();
    expect(candidates.map((macro: { name: string }) => macro.name)).not.toContain('_HELPER');
    expect(
      (await send(operator, 'POST', `/api/printers/${tiger.id}/macros/PURR_CLEAN_NOZZLE`))
        .statusCode,
    ).toBe(403);
    expect(
      (await send(admin, 'POST', `/api/printers/${tiger.id}/macros/PURR_CLEAN_NOZZLE`)).statusCode,
    ).toBe(204);
    expect(tiger.sim.macroRuns.at(-1)).toBe('PURR_CLEAN_NOZZLE');
    const off = await send(admin, 'POST', `/api/printers/${tiger.id}/macros/FILAMENT_IN`);
    expect(off.json().code).toBe('macro_not_allowed');
  });

  it('heats a nozzle a person switched off during a pause before the resume', async () => {
    await startPrint();
    await send(operator, 'PUT', `/api/printers/${tiger.id}/heaters/extruder`, { targetC: 210 });
    await until(
      'the target',
      () =>
        view()?.snapshot.heaters.some(
          (heater) => heater.id === 'extruder' && heater.target === 210,
        ) === true,
    );
    await send(operator, 'POST', `/api/printers/${tiger.id}/pause`);
    await until('paused', () => view()?.snapshot.job.state === 'paused');
    await send(operator, 'PUT', `/api/printers/${tiger.id}/heaters/extruder`, { targetC: 0 });
    await until(
      'off',
      () =>
        view()?.snapshot.heaters.some(
          (heater) => heater.id === 'extruder' && heater.target === 0,
        ) === true,
    );
    const resumed = send(operator, 'POST', `/api/printers/${tiger.id}/resume`);
    await until(
      'heating back',
      () =>
        view()?.snapshot.heaters.some(
          (heater) => heater.id === 'extruder' && heater.target === 210,
        ) === true,
    );
    expect(view()?.snapshot.job.state).toBe('paused');
    tiger.sim.tick(600);
    // The resume looks at the nozzle again each second on the farm's scheduler, which only the test
    // moves. It may have looked before the tick, so the scheduler moves until the resume answers.
    let answered = false;
    void resumed.finally(() => {
      answered = true;
    });
    await until('the resume', async () => {
      await farm.t.lightSchedule.advance(1000);
      return answered;
    });
    expect((await resumed).statusCode).toBe(204);
    await until('printing again', () => view()?.snapshot.job.state === 'printing');
  });

  it('sets the part fan and a generic fan while printing, and merges the presses', async () => {
    await startPrint();
    for (const [fan, speedPct] of [
      ['fan', 40],
      ['fan', 60],
      ['fan_generic exhaust', 100],
    ] as const) {
      const set = await send(operator, 'PUT', `/api/printers/${tiger.id}/fans/${fan}`, {
        speedPct,
      });
      expect(set.statusCode).toBe(204);
    }
    expect(tiger.sim.sentScripts.slice(-3)).toEqual([
      'M106 S102',
      'M106 S153',
      'SET_FAN_SPEED FAN=exhaust SPEED=1',
    ]);
    const control = (await send(operator, 'GET', `/api/printers/${tiger.id}/control`)).json();
    expect(control.fans).toEqual([
      { id: 'fan', kind: 'part', speedPct: 60 },
      { id: 'fan_generic exhaust', kind: 'generic', speedPct: 100 },
    ]);
    expect(control.actions.set_fan).toBeNull();
    const entries = (await log()).filter((entry) => entry.condition === 'fan_set');
    expect(entries.map((entry) => entry.message)).toEqual(['fan 60%, fan_generic exhaust 100%']);
    const hotend = await send(operator, 'PUT', `/api/printers/${tiger.id}/fans/heater_fan hotend`, {
      speedPct: 50,
    });
    expect(hotend.json().code).toBe('unknown_fan');
    expect(view()?.mode).toBe('auto');
    expect(view()?.manualBy).toBeNull();
  });

  it('measures the bed screws at a bed temperature until every screw is level', async () => {
    const control = async () =>
      (await send(operator, 'GET', `/api/printers/${tiger.id}/control`)).json();
    const before = await control();
    expect(before.bindings.screws_tilt).toMatchObject({
      command: 'SCREWS_TILT_CALCULATE',
      from: 'printer',
    });
    expect(before.actions.screws_tilt).toBeNull();
    expect(before.screwsTilt).toEqual({
      screws: [
        { id: 'screw1', x: 30, y: 30 },
        { id: 'screw2', x: 190, y: 30 },
        { id: 'screw3', x: 190, y: 190 },
        { id: 'screw4', x: 30, y: 190 },
      ],
      thread: 'CW-M3',
      bed: { minX: 0, minY: 0, maxX: 220, maxY: 220 },
      toleranceMm: 0.05,
      run: null,
      last: null,
    });
    const path = `/api/printers/${tiger.id}/maintenance/screws_tilt`;
    expect((await send(operator, 'POST', path, {})).json().code).toBe('temperature_needed');

    tiger.sim.setScrewHeights([2.36, 2.43, 2.29, 2.37]);
    const measured = send(operator, 'POST', path, { bedC: 60 });
    let answered = false;
    void measured.finally(() => {
      answered = true;
    });
    await until('heating', async () => (await control()).screwsTilt.run?.stage === 'heating');
    expect((await control()).screwsTilt.run).toEqual({
      stage: 'heating',
      bedC: 60,
      screw: null,
      of: 4,
    });
    tiger.sim.tick(600);
    const seen: Array<{ stage: string; screw: number | null }> = [];
    await until('measured', async () => {
      await farm.t.lightSchedule.advance(1000);
      const run = (await control()).screwsTilt.run;
      if (run !== null) seen.push({ stage: run.stage, screw: run.screw });
      return answered;
    });
    expect((await measured).statusCode).toBe(204);
    expect(seen).toContainEqual({ stage: 'measuring', screw: 2 });
    expect(tiger.sim.sentScripts.slice(-2)).toEqual(['G28', 'SCREWS_TILT_CALCULATE']);
    expect(view()?.mode).toBe('manual');

    const after = (await control()).screwsTilt;
    expect(after.run).toBeNull();
    expect(after.last).toMatchObject({
      bedC: 60,
      out: 2,
      of: 3,
      screws: [
        {
          id: 'screw1',
          z: 2.36,
          sign: 'CW',
          adjust: '00:00',
          base: true,
          state: 'base',
          diffMm: 0,
        },
        { id: 'screw2', sign: 'CCW', adjust: '00:08', state: 'turn', diffMm: 0.07 },
        { id: 'screw3', sign: 'CW', adjust: '00:08', state: 'turn', diffMm: -0.07 },
        { id: 'screw4', state: 'level', diffMm: 0.01 },
      ],
    });
    expect(typeof after.last.at).toBe('string');
    expect((await log()).find((entry) => entry.condition === 'screws_measured')).toMatchObject({
      subject: 'bob',
      message: 'front right CCW 00:08, back right CW 00:08; 2 of 3 out of 0.05 mm; bed 60 °C',
      value: 0.07,
      failed: false,
    });
    // The bed stays hot for the next measurement.
    expect(view()?.snapshot.heaters.find((heater) => heater.id === 'heater_bed')?.target).toBe(60);

    tiger.sim.setScrewHeights([2.36, 2.38, 2.34, 2.37]);
    // Two real measurements are seconds apart. On the test's clock they can share a time, and the
    // log orders entries of one time by their random ids, so the newest might not come first.
    await farm.t.lightSchedule.advance(1000);
    expect((await send(operator, 'POST', path, { bedC: 0 })).statusCode).toBe(204);
    expect((await control()).screwsTilt.last).toMatchObject({ bedC: 0, out: 0, of: 3 });
    expect((await log()).find((entry) => entry.condition === 'screws_measured')?.message).toBe(
      'all level within 0.05 mm; bed not heated',
    );
    await send(operator, 'PUT', `/api/printers/${tiger.id}/heaters/heater_bed`, { targetC: 0 });
  });

  it('a bound macro that measures nothing answers no_result and is logged', async () => {
    await send(admin, 'PUT', `/api/printers/${tiger.id}/settings`, {
      screwsTiltMacro: { command: 'PURR_SCREWS' },
    });
    try {
      const answer = await send(
        operator,
        'POST',
        `/api/printers/${tiger.id}/maintenance/screws_tilt`,
        { bedC: 0 },
      );
      expect(answer.json().code).toBe('no_result');
      expect(tiger.sim.macroRuns.at(-1)).toBe('PURR_SCREWS');
      expect(
        (await log()).find((entry) => entry.condition === 'screws_measured' && entry.failed),
      ).toMatchObject({ message: 'PURR_SCREWS measured nothing' });
    } finally {
      await send(admin, 'PUT', `/api/printers/${tiger.id}/settings`, { screwsTiltMacro: null });
    }
  });
});
