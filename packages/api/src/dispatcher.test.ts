import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import {
  markerLine,
  type RunOpening,
  type SchedulerPlate,
  StartRefused,
} from '@plastic-barrel/core';
import { GCODE_KIND, MARKED_COPY_RECIPE } from '@plastic-barrel/db';
import type { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  KLIPPER_SETTLE_MAX_MS,
  KLIPPER_SETTLE_MS,
  klipperSettleMs,
  type MoonrakerDispatcher,
  PrinterAwayError,
  STARTUP_GCODE_MARGIN_MS,
} from './dispatcher.ts';
import { fixture, type PrintFarm, printFarm, until } from './print-test-support.ts';

let farm: PrintFarm;
let luna: string;
let sim: MoonrakerSim;
let dispatcher: MoonrakerDispatcher;
let plate: SchedulerPlate;

const NEVER = new AbortController().signal;

function opening(): RunOpening {
  return {
    slots: [],
    startedBy: null,
    overrides: { block: null, overBudget: false },
  };
}

const bedTarget = () => farm.t.farm.view(luna)?.snapshot.heaters[0]?.target;

beforeAll(async () => {
  farm = await printFarm();
  ({ id: luna, sim } = await farm.addPrinter('Luna'));
  ({ dispatcher } = farm.services());
  plate = await farm.plateOf('Wand handles x4');
});

afterEach(async () => {
  const open = await farm.t.runs.open(luna);
  if (open !== null) await dispatcher.endRun(luna, 'cancelled', 'the test ended');
  sim.setStatus({ heater_bed: { target: 0 } });
  if (farm.t.farm.view(luna)?.snapshot.job.state === 'printing') {
    sim.finishPrint('cancelled');
    await until(
      'the print to end',
      () => farm.t.farm.view(luna)?.snapshot.job.state !== 'printing',
    );
  }
  // A test that failed while Klipper was away must not leave the next tests without it.
  if (farm.t.farm.view(luna)?.snapshot.klippy !== 'ready') {
    // The dispatcher notes Klipper's return when the farm publishes it, after the view shows it;
    // moving the clock before that would leave its hold to the tests that follow.
    const back = farm.published(luna, (view) => view.snapshot.klippy === 'ready');
    sim.setKlippy('ready');
    await back;
    // Klipper is back from a start: the farm holds its heat until it settles.
    farm.t.clock.advance(KLIPPER_SETTLE_MS);
  }
  await farm.t.farm.clearPlates([luna], { userId: null, via: 'web' });
  await farm.t.farm.clearNeedsCheck([luna], { userId: null, via: 'web' });
  sim.setStatus({ heater_bed: { target: 0 }, extruder: { target: 0 } });
  sim.tick(1000);
  await until('Luna idle', () => farm.t.farm.view(luna)?.state === 'idle');
});

afterAll(async () => {
  await farm?.close();
});

describe('klipperSettleMs', () => {
  it('holds the heat until the last start-up G-code has had time to run', () => {
    expect(klipperSettleMs(45)).toBe(45_000 + STARTUP_GCODE_MARGIN_MS);
  });

  it('holds it 30 seconds at least, and as long when the config is not known', () => {
    expect(klipperSettleMs(5)).toBe(KLIPPER_SETTLE_MS);
    expect(klipperSettleMs(0)).toBe(KLIPPER_SETTLE_MS);
    expect(klipperSettleMs(null)).toBe(KLIPPER_SETTLE_MS);
  });

  it('never holds it longer than five minutes', () => {
    expect(klipperSettleMs(3600)).toBe(KLIPPER_SETTLE_MAX_MS);
  });
});

describe('a run the dispatcher opens', () => {
  it('has the plate’s yields as its lines, for no order', async () => {
    const opened = await dispatcher.openRun(luna, plate, opening());
    expect(opened?.allocation).toEqual([{ orderId: null, partId: farm.handle, count: 4 }]);
    const run = await farm.t.runs.open(luna);
    expect(run?.allocation).toEqual(opened?.allocation);
  });
});

describe('MoonrakerDispatcher', () => {
  it('uploadPlate puts the marked file on the printer and records it', async () => {
    await dispatcher.openRun(luna, plate, opening());
    await dispatcher.uploadPlate(luna, plate, NEVER);
    const run = await farm.t.runs.open(luna);
    expect(run).toMatchObject({ state: 'uploading', path: 'Wand handles x4.gcode' });
    expect(sim.files.get('Wand handles x4.gcode')).not.toBeNull();
    const paths = await farm.t.printerFiles.paths(luna);
    expect(paths.has('Wand handles x4.gcode')).toBe(true);
  });

  it('uploadPlate sends a marked copy made from the original, byte for byte (12.4bm)', async () => {
    const whiskers = await farm.plateOf('Whisker wand');
    const original = await farm.t.files.put(
      Readable.from([fixture('orca-wand-handles-one-slot.gcode')]),
      GCODE_KIND,
    );
    const built = await farm.t.files.build(
      original,
      { recipe: MARKED_COPY_RECIPE, argument: whiskers.versionId },
      GCODE_KIND,
    );
    expect(built.backend).toBe('built');
    await farm.t.database.db.transaction().execute(async (trx) => {
      await farm.t.plateFiles.attach(trx, whiskers.versionId, 'original', original.sha256);
      await farm.t.plateFiles.attach(trx, whiskers.versionId, 'marked', built.sha256);
    });
    await dispatcher.openRun(luna, whiskers, opening());
    await dispatcher.uploadPlate(luna, whiskers, NEVER);
    const sent = sim.files.get('Whisker wand.gcode');
    if (sent === null) throw new Error('nothing reached the printer');
    expect(createHash('sha256').update(sent).digest('hex')).toBe(built.sha256);
    expect(Buffer.from(sent).toString('utf8')).toContain(markerLine(whiskers.versionId));
  });

  it('an upload reports the bytes sent at most once a second, then the total', async () => {
    const big = await farm.plateOf('Big wand', Buffer.alloc(600_000, 'G'));
    const reports: Array<{ sentBytes: number; totalBytes: number }> = [];
    farm.t.hooks.runChanged.tapPromise('dispatcher-test', async ({ upload }) => {
      if (upload !== undefined) reports.push(upload);
    });
    const opened = await dispatcher.openRun(luna, big, opening());
    await dispatcher.uploadPlate(luna, big, NEVER);
    const last = reports.at(-1);
    expect(reports.length).toBeLessThanOrEqual(2);
    expect(last?.sentBytes).toBe(last?.totalBytes);
    expect(last?.totalBytes).toBe(600_000);
    expect(dispatcher.uploadReport(opened?.runId ?? '')).toEqual(last);
  });

  it('preheat sets every bed to the version’s temperature, clamped', async () => {
    await dispatcher.openRun(luna, plate, opening());
    await dispatcher.preheat(luna, 150, NEVER);
    expect(sim.sentScripts.at(-1)).toBe('SET_HEATER_TEMPERATURE HEATER=heater_bed TARGET=110');
    expect((await farm.t.runs.open(luna))?.state).toBe('preheating');
  });

  it('waitForBed resolves within 2 °C and rejects on abort', async () => {
    await dispatcher.openRun(luna, plate, opening());
    await dispatcher.preheat(luna, 60, NEVER);
    const stop = new AbortController();
    const refused = dispatcher.waitForBed(luna, 60, stop.signal);
    const heard = expect(refused).rejects.toBeDefined();
    stop.abort(new Error('cancelled'));
    await heard;
    await until('the target', () => bedTarget() === 60);
    sim.setStatus({ heater_bed: { temperature: 57 } });
    let done = false;
    const waiting = dispatcher.waitForBed(luna, 60, NEVER).then(() => {
      done = true;
    });
    await until(
      'the temperature',
      () => farm.t.farm.view(luna)?.snapshot.heaters[0]?.temperature === 57,
    );
    expect(done).toBe(false);
    sim.setStatus({ heater_bed: { temperature: 58.5 } });
    await waiting;
  });

  it('waitForBed rejects when the printer stays away for its offline delay', async () => {
    await dispatcher.openRun(luna, plate, opening());
    await dispatcher.preheat(luna, 60, NEVER);
    let settled = false;
    const waiting = dispatcher.waitForBed(luna, 60, NEVER).finally(() => {
      settled = true;
    });
    const rejected = expect(waiting).rejects.toBeInstanceOf(PrinterAwayError);
    // The farm's view changes before it publishes the change to its hooks, which it does after
    // storing the runtime. The offline delay starts when the dispatcher hears the change, so the
    // clock moves only after that publication, not after the view alone shows Luna away.
    const heard = farm.published(luna, (view) => view.snapshot.klippy !== 'ready');
    sim.setKlippy('disconnected');
    await heard;
    await farm.t.lightSchedule.advance(4 * 60_000);
    expect(settled).toBe(false);
    await farm.t.lightSchedule.advance(60_000);
    await rejected;
    // The dispatcher notes Klipper's return when the farm publishes it, after the view shows it;
    // moving the clock before that would leave its hold to the tests that follow.
    const back = farm.published(luna, (view) => view.snapshot.klippy === 'ready');
    sim.setKlippy('ready');
    await back;
    // Klipper is back from a start: the farm holds its heat until it settles.
    farm.t.clock.advance(KLIPPER_SETTLE_MS);
  });

  it('startPrint resolves once the simulator prints the recorded path', async () => {
    await dispatcher.openRun(luna, plate, opening());
    await dispatcher.uploadPlate(luna, plate, NEVER);
    await dispatcher.startPrint(luna, plate);
    expect(sim.printStarts.at(-1)).toBe('Wand handles x4.gcode');
    expect((await farm.t.runs.open(luna))?.state).toBe('printing');
  });

  it('warm heats the bed of a printer with no run as the farm’s own, which a start then heats on from', async () => {
    await dispatcher.warm(luna, 55);
    expect(sim.sentScripts.at(-1)).toBe('SET_HEATER_TEMPERATURE HEATER=heater_bed TARGET=55');
    expect(dispatcher.ourBedTargets(luna)).toEqual(new Map([['heater_bed', 55]]));
    expect(await farm.t.runs.open(luna)).toBeNull();
    await until('Luna heats', () => farm.t.farm.view(luna)?.state === 'heating');
    // A start of the farm's goes on over that heat with no person's word.
    await dispatcher.openRun(luna, plate, opening());
    await dispatcher.preheat(luna, 60, NEVER);
    expect(sim.sentScripts.at(-1)).toBe('SET_HEATER_TEMPERATURE HEATER=heater_bed TARGET=60');
  });

  it('warm refuses a printer a person heats', async () => {
    sim.setStatus({ heater_bed: { target: 45 } });
    await until('Luna heats', () => farm.t.farm.view(luna)?.state === 'heating');
    await expect(dispatcher.warm(luna, 55)).rejects.toBeInstanceOf(StartRefused);
  });

  it('warm takes over the heat of the printer’s own preparation, and the nozzle goes off', async () => {
    sim.setStatus({ heater_bed: { target: 50 }, extruder: { target: 150 } });
    await until('Luna heats', () => farm.t.farm.view(luna)?.state === 'heating');
    await dispatcher.warm(luna, 60, true);
    await until('the targets', () => bedTarget() === 60);
    expect(sim.status().extruder?.target).toBe(0);
    // The heat is the farm's from here on: the end of the wait switches it off.
    await dispatcher.heatersOff(luna);
    await until('the bed off', () => bedTarget() === 0);
  });

  it('leaves the bed a person set after the farm took the preparation’s heat over', async () => {
    sim.setStatus({ heater_bed: { target: 50 }, extruder: { target: 150 } });
    await until('Luna heats', () => farm.t.farm.view(luna)?.state === 'heating');
    await dispatcher.warm(luna, 60, true);
    await until('the targets', () => bedTarget() === 60);
    sim.setStatus({ heater_bed: { target: 75 } });
    await until('the other target', () => bedTarget() === 75);
    await dispatcher.heatersOff(luna);
    expect(sim.sentScripts.at(-1)).not.toContain('TARGET=0');
  });

  it('switches off the bed a wait heated before a restart, once the printer answers', async () => {
    sim.setStatus({ heater_bed: { target: 60 } });
    await until('the target', () => bedTarget() === 60);
    await dispatcher.offAfterRestart(luna, 60);
    await until('the bed off', () => bedTarget() === 0);
  });

  it('leaves the bed someone set to another temperature since the restart', async () => {
    sim.setStatus({ heater_bed: { target: 75 } });
    await until('the target', () => bedTarget() === 75);
    const sent = sim.sentScripts.length;
    await dispatcher.offAfterRestart(luna, 60);
    expect(sim.sentScripts).toHaveLength(sent);
  });

  it('heatersOff switches off the farm’s targets', async () => {
    await dispatcher.openRun(luna, plate, opening());
    await dispatcher.preheat(luna, 60, NEVER);
    await until('the target', () => bedTarget() === 60);
    await dispatcher.heatersOff(luna);
    expect(sim.sentScripts.at(-1)).toBe('SET_HEATER_TEMPERATURE HEATER=heater_bed TARGET=0');
  });

  it('heatersOff does nothing while a job prints', async () => {
    await dispatcher.openRun(luna, plate, opening());
    await dispatcher.uploadPlate(luna, plate, NEVER);
    await dispatcher.preheat(luna, 60, NEVER);
    await until('the target', () => bedTarget() === 60);
    sim.startPrint('Wand handles x4.gcode');
    await until('the job', () => farm.t.farm.view(luna)?.snapshot.job.state === 'printing');
    await dispatcher.heatersOff(luna);
    expect(sim.sentScripts.at(-1)).not.toContain('TARGET=0');
  });

  it('heatersOff leaves targets that are not the farm’s', async () => {
    await dispatcher.openRun(luna, plate, opening());
    await dispatcher.preheat(luna, 60, NEVER);
    sim.setStatus({ heater_bed: { target: 75 } });
    await until('the other target', () => bedTarget() === 75);
    await dispatcher.heatersOff(luna);
    expect(sim.sentScripts.at(-1)).not.toContain('TARGET=0');
  });

  it('a version named Laser mouse #2 "ears" 50% starts exactly the recorded path', async () => {
    const odd = await farm.plateOf('Laser mouse #2 "ears" 50%');
    await dispatcher.openRun(luna, odd, opening());
    await dispatcher.uploadPlate(luna, odd, NEVER);
    const run = await farm.t.runs.open(luna);
    await dispatcher.startPrint(luna, odd);
    expect(run?.path).toContain('#2');
    expect(sim.printStarts.at(-1)).toBe(run?.path);
    expect(sim.files.get(run?.path ?? '')).not.toBeNull();
  });

  it('preheat refuses a printer that began a print of its own', async () => {
    await dispatcher.openRun(luna, plate, opening());
    await dispatcher.uploadPlate(luna, plate, NEVER);
    sim.startPrint('Wand handles x4.gcode');
    await until('the job', () => farm.t.farm.view(luna)?.snapshot.job.state === 'printing');
    const sent = sim.sentScripts.length;
    await expect(dispatcher.preheat(luna, 100, NEVER)).rejects.toBeInstanceOf(StartRefused);
    expect(sim.sentScripts).toHaveLength(sent);
  });

  it('heatersOff switches the farm’s bed off and leaves a nozzle a person heats', async () => {
    await dispatcher.openRun(luna, plate, opening());
    await dispatcher.preheat(luna, 60, NEVER);
    await until('the target', () => bedTarget() === 60);
    sim.setStatus({ extruder: { target: 200 } });
    await until(
      'the nozzle',
      () => farm.t.farm.view(luna)?.snapshot.heaters.some((h) => h.target === 200) === true,
    );
    await dispatcher.heatersOff(luna);
    expect(sim.sentScripts.at(-1)).toBe('SET_HEATER_TEMPERATURE HEATER=heater_bed TARGET=0');
    sim.setStatus({ extruder: { target: 0 } });
  });

  it('heatersOff right after preheat reaches a bed the view still shows cold', async () => {
    await dispatcher.openRun(luna, plate, opening());
    await dispatcher.preheat(luna, 60, NEVER);
    await dispatcher.heatersOff(luna);
    expect(sim.sentScripts.at(-1)).toBe('SET_HEATER_TEMPERATURE HEATER=heater_bed TARGET=0');
  });

  it('openRun is refused while another run is open', async () => {
    expect(await dispatcher.openRun(luna, plate, opening())).not.toBeNull();
    expect(await dispatcher.openRun(luna, plate, opening())).toBeNull();
  });
});
