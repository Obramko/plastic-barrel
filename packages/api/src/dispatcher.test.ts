import { type RunOpening, type SchedulerPlate, StartRefused } from '@plastic-barrel/core';
import type { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { type MoonrakerDispatcher, PrinterAwayError } from './dispatcher.ts';
import { type PrintFarm, printFarm, until } from './print-test-support.ts';
import { PrintWritesOffError } from './printer-files.ts';

let farm: PrintFarm;
let luna: string;
let sim: MoonrakerSim;
let dispatcher: MoonrakerDispatcher;
let plate: SchedulerPlate;

const NEVER = new AbortController().signal;

function opening(): RunOpening {
  return {
    allocation: { kind: 'batches', lines: [] },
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
    sim.setKlippy('ready');
    await until('Klipper ready', () => farm.t.farm.view(luna)?.snapshot.klippy === 'ready');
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

describe('a run the scheduler opens', () => {
  async function order(name: string, count = 4) {
    const created = await farm.t.orders.create(
      {
        name,
        priority: 1,
        deadline: null,
        target: { kind: 'part', partId: farm.handle, count },
        batchSize: count,
        parts: [],
      },
      { userId: null },
    );
    return { id: created.order.id, batchId: created.order.batches[0]?.id ?? '' };
  }
  const reservation = (
    allocation: Array<{ orderId: string; parts: Record<string, number> }>,
    leadOrderId: string,
  ) => ({ ...opening(), allocation: { kind: 'orders' as const, allocation, leadOrderId } });

  it('a reservation for two orders opens a run with a batch of each', async () => {
    const first = await order('Cat wands', 2);
    const second = await order('Café wands', 2);
    const opened = await dispatcher.openRun(
      luna,
      plate,
      reservation(
        [
          { orderId: first.id, parts: { [farm.handle]: 2 } },
          { orderId: second.id, parts: { [farm.handle]: 2 } },
        ],
        first.id,
      ),
    );
    expect(opened?.allocation).toEqual([
      { orderId: first.id, batchId: first.batchId, partId: farm.handle, count: 2 },
      { orderId: second.id, batchId: second.batchId, partId: farm.handle, count: 2 },
    ]);
    const run = await farm.t.runs.open(luna);
    expect(run?.allocation).toEqual(opened?.allocation);
  });

  it('a lead order that needs nothing opens no run', async () => {
    const met = await order('Met wands', 1);
    await farm.t.orders.cancel(met.id, { userId: null });
    const other = await order('Other wands', 4);
    const opened = await dispatcher.openRun(
      luna,
      plate,
      reservation(
        [
          { orderId: met.id, parts: { [farm.handle]: 1 } },
          { orderId: other.id, parts: { [farm.handle]: 3 } },
        ],
        met.id,
      ),
    );
    expect(opened).toBeNull();
    expect(await farm.t.runs.open(luna)).toBeNull();
    await farm.t.orders.cancel(other.id, { userId: null });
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
    sim.setKlippy('ready');
    await until('Klipper ready', () => farm.t.farm.view(luna)?.snapshot.klippy === 'ready');
  });

  it('startPrint resolves once the simulator prints the recorded path', async () => {
    await dispatcher.openRun(luna, plate, opening());
    await dispatcher.uploadPlate(luna, plate, NEVER);
    await dispatcher.startPrint(luna, plate);
    expect(sim.printStarts.at(-1)).toBe('Wand handles x4.gcode');
    expect((await farm.t.runs.open(luna))?.state).toBe('printing');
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

  it('a printer outside PB_PRINT_WRITE_HOSTS refuses every write with print_writes_off', async () => {
    const { dispatcher: closed } = farm.services(async () => false);
    await closed.openRun(luna, plate, opening());
    await expect(closed.uploadPlate(luna, plate, NEVER)).rejects.toBeInstanceOf(
      PrintWritesOffError,
    );
    await expect(closed.preheat(luna, 60, NEVER)).rejects.toBeInstanceOf(PrintWritesOffError);
    await expect(closed.startPrint(luna, plate)).rejects.toBeInstanceOf(PrintWritesOffError);
    expect(sim.sentScripts).not.toContain('SET_HEATER_TEMPERATURE HEATER=heater_bed TARGET=999');
  });
});
