import { Readable } from 'node:stream';
import type {
  Allocation,
  DispatchJobEnd,
  PrinterView,
  Reservation,
  SchedulerPlate,
} from '@plastic-barrel/core';
import { GCODE_KIND } from '@plastic-barrel/db';
import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { fixture, type PrintFarm, printFarm, until } from './print-test-support.ts';

/**
 * Dispatch jobs (M3 plan Task 7.4) on simulated printers: each job takes a reservation through the
 * farm's start sequence, and checks the printer again before every command it sends.
 */

// Every test adds printers of its own and drives them through a whole start.
vi.setConfig({ testTimeout: 30_000 });

const BED_OFF = 'SET_HEATER_TEMPERATURE HEATER=heater_bed TARGET=0';
const BED_60 = 'SET_HEATER_TEMPERATURE HEATER=heater_bed TARGET=60';
const MINUTE = 60_000;

let farm: PrintFarm;
let plate: SchedulerPlate;
let whiskers: string;
let admin: string;

const view = (id: string): PrinterView => {
  const found = farm.t.farm.view(id);
  if (found === null) throw new Error('No printer');
  return found;
};

/** What reached the printer that changes it: G-code, print starts and uploads. */
function writes(sim: MoonrakerSim) {
  return {
    scripts: [...sim.sentScripts],
    starts: [...sim.printStarts],
    uploads: sim.httpRequests.filter((request) => request.includes('upload')).length,
  };
}

async function order(name: string, count = 4, batchSize = count) {
  const created = await farm.t.orders.create(
    {
      name,
      priority: 1,
      deadline: null,
      target: { kind: 'part', partId: farm.handle, count },
      batchSize,
      parts: [],
    },
    { userId: null },
  );
  return {
    id: created.order.id,
    batchIds: created.order.batches.map((batch) => batch.id),
  };
}

/** A reservation of `plate` on the printer, due now, saved as the loop would. */
async function reserve(
  printerId: string,
  target: SchedulerPlate,
  allocation: Allocation,
  change: Partial<Reservation> = {},
): Promise<Reservation> {
  const now = farm.t.clock.now().getTime();
  const reservation: Reservation = {
    printerId,
    plateId: target.id,
    versionId: target.versionId,
    orderId: allocation[0]?.orderId ?? '',
    allocation,
    heatAt: new Date(now),
    printAt: new Date(now + 10 * MINUTE),
    endsAt: new Date(now + 70 * MINUTE),
    awaitsConfirmation: false,
    confirmedAt: null,
    confirmedById: null,
    confirmedBy: null,
    frozen: false,
    preheatSentAt: null,
    decision: {},
    createdAt: new Date(now),
    ...change,
  };
  await farm.t.reservations.save(reservation);
  return reservation;
}

/** Starts a job and keeps how it ends. */
function runJob(reservation: Reservation, target: SchedulerPlate = plate) {
  const state: { end: DispatchJobEnd | null } = { end: null };
  const since = farm.t.lightSchedule.delays.length;
  const job = farm.t.dispatchJobs.start(reservation, target, (end) => {
    state.end = end;
  });
  return {
    job,
    /**
     * Resolves once the job waits for the bed: its start recorded the pre-heat and set its timeout
     * of 3 × preheatMin. The bed target shows before that; a timeout set after a test moved the
     * schedule would count from the moved time.
     */
    async waitingForBed(): Promise<void> {
      const preheatMin = farm.t.farm.printerSettings(reservation.printerId)?.preheatMin.value ?? 10;
      await until('the job to wait for the bed', () =>
        farm.t.lightSchedule.delays.slice(since).includes(3 * preheatMin * MINUTE),
      );
    },
    async ended(): Promise<DispatchJobEnd> {
      await until('the job to end', () => state.end !== null, 2000);
      return state.end as DispatchJobEnd;
    },
  };
}

/** The printer's newest run the manager opened; an adopted print outside it is left out. */
async function runOf(printerId: string) {
  const runs = await farm.t.runs.list({ printerId, limit: 5 });
  return runs.find((run) => run.source === 'manager') ?? null;
}

async function runState(printerId: string, state: string): Promise<void> {
  await until(`the run to reach ${state}`, async () => (await runOf(printerId))?.state === state);
}

async function bedTargetSent(printerId: string): Promise<void> {
  await until('a bed target', () => (view(printerId).snapshot.heaters[0]?.target ?? 0) > 0);
}

/** A reservation for a fresh printer and a fresh order of four handles. */
async function ready(name: string, change: Record<string, unknown> = {}) {
  const printer = await farm.addPrinter(name, change);
  const wands = await order(`${name} wands`);
  const reservation = await reserve(printer.id, plate, [
    { orderId: wands.id, parts: { [farm.handle]: 4 } },
  ]);
  return { ...printer, wands, reservation };
}

beforeAll(async () => {
  farm = await printFarm();
  // The loop's first run after the start, half a second later, drops every reservation while the
  // scheduler is off. A reservation saved before that run would vanish under its job.
  await farm.t.schedulerLoop.poke({ kind: 'tick' });
  whiskers = (await farm.t.createUser('whiskers', 'purr-purr', ['admin'])).id;
  admin = await farm.t.login('whiskers', 'purr-purr');
  plate = await farm.plateOf('Wand handles x4');
  // The loop's first decision run with the scheduler off removes every reservation. The tests write
  // their own reservations, so they wait for that run to be over first.
  await farm.t.schedulerLoop.poke({ kind: 'tick' });
});

afterAll(async () => {
  await farm?.close();
});

describe('a dispatch job', () => {
  it('uploads, pre-heats, records the pre-heat, waits for the bed and starts the print', async () => {
    const { id, sim, reservation, wands } = await ready('Luna');
    const running = runJob(reservation);
    await runState(id, 'preheating');
    expect(sim.files.get('Wand handles x4.gcode')).not.toBeNull();
    await bedTargetSent(id);
    expect(sim.sentScripts).toContain(BED_60);
    await until('the pre-heat recorded', async () => {
      const stored = (await farm.t.reservations.list()).find((one) => one.printerId === id);
      return stored?.preheatSentAt !== null && stored?.preheatSentAt !== undefined;
    });
    // The bed is still cold: nothing starts yet.
    expect(sim.printStarts).toEqual([]);
    sim.tick(1000);
    expect(await running.ended()).toEqual({ kind: 'started' });
    expect(sim.printStarts).toEqual(['Wand handles x4.gcode']);
    expect(await runOf(id)).toMatchObject({
      state: 'printing',
      startedBy: null,
      versionId: plate.versionId,
      allocation: [
        { orderId: wands.id, batchId: wands.batchIds[0], partId: farm.handle, count: 4 },
      ],
    });
  });

  it('pre-heat sets every bed zone to the plate’s bedTempC, clamped to its max_temp', async () => {
    const hot = await farm.plateOf('Hot wand handles', undefined, 150);
    const { id, sim, wands } = await ready('Tiger');
    const reservation = await reserve(id, hot, [
      { orderId: wands.id, parts: { [farm.handle]: 4 } },
    ]);
    const running = runJob(reservation, hot);
    await bedTargetSent(id);
    expect(sim.sentScripts).toContain('SET_HEATER_TEMPERATURE HEATER=heater_bed TARGET=110');
    running.job.abort('the test ended');
    await running.ended();
  });

  it('the run gets the oldest open batch of each reserved order that needs the plate’s parts', async () => {
    const { id, sim } = await farm.addPrinter('Socks');
    const big = await order('Big wand order', 8, 4);
    const small = await order('Small wand order', 2);
    const reservation = await reserve(id, plate, [
      { orderId: big.id, parts: { [farm.handle]: 2 } },
      { orderId: small.id, parts: { [farm.handle]: 2 } },
    ]);
    const running = runJob(reservation);
    await runState(id, 'preheating');
    expect((await runOf(id))?.allocation).toEqual([
      { orderId: big.id, batchId: big.batchIds[0], partId: farm.handle, count: 2 },
      { orderId: small.id, batchId: small.batchIds[0], partId: farm.handle, count: 2 },
    ]);
    running.job.abort('the test ended');
    expect(await running.ended()).toEqual({ kind: 'aborted' });
    expect(sim.printStarts).toEqual([]);
  });

  it('a “handle + post base” reservation opens a run with a batch of each order', async () => {
    const { id: postBase } = await farm.t.parts.create('Post base');
    const stored = await farm.t.files.put(
      Readable.from([fixture('orca-wand-handles-one-slot.gcode')]),
      GCODE_KIND,
    );
    const created = await farm.t.plates.create({
      name: 'Handle and post base',
      printerProfileId: farm.catTower,
      requiredTags: [],
    });
    const version = await farm.t.plates.addVersion(created.id, {
      yields: { [farm.handle]: 2, [postBase]: 1 },
      slots: [{ slot: 0, filamentProfileId: farm.pla, grams: 30 }],
      bedTempC: 60,
      durationS: 3600,
    });
    await farm.t.bookStore.database.transaction().execute(async (trx) => {
      await farm.t.plateFiles.attach(trx, version.id, 'marked', stored.sha256);
    });
    const mixed: SchedulerPlate = {
      ...plate,
      id: created.id,
      versionId: version.id,
      name: 'Handle and post base',
      yields: { [farm.handle]: 2, [postBase]: 1 },
    };
    const handles = await order('Handle order', 2);
    const bases = await farm.t.orders.create(
      {
        name: 'Base order',
        priority: 1,
        deadline: null,
        target: { kind: 'part', partId: postBase, count: 1 },
        batchSize: 1,
        parts: [],
      },
      { userId: null },
    );
    const { id, sim } = await farm.addPrinter('Ginger');
    const reservation = await reserve(id, mixed, [
      { orderId: handles.id, parts: { [farm.handle]: 2 } },
      { orderId: bases.order.id, parts: { [postBase]: 1 } },
    ]);
    const running = runJob(reservation, mixed);
    await runState(id, 'preheating');
    expect((await runOf(id))?.allocation).toEqual([
      { orderId: handles.id, batchId: handles.batchIds[0], partId: farm.handle, count: 2 },
      {
        orderId: bases.order.id,
        batchId: bases.order.batches[0]?.id,
        partId: postBase,
        count: 1,
      },
    ]);
    running.job.abort('the test ended');
    await running.ended();
    expect(sim.printStarts).toEqual([]);
  });

  it('a reservation whose lead order no longer needs the plate opens no run and sends nothing', async () => {
    const { id, sim } = await farm.addPrinter('Nala');
    const met = await order('Met wands', 1);
    await farm.t.orders.cancel(met.id, { userId: null });
    const before = writes(sim);
    const reservation = await reserve(id, plate, [
      { orderId: met.id, parts: { [farm.handle]: 1 } },
    ]);
    const end = await runJob(reservation).ended();
    expect(end).toEqual({
      kind: 'failed',
      reason: 'the lead order no longer needs the plate',
      retry: 'after_tick',
    });
    expect(await runOf(id)).toBeNull();
    expect(writes(sim)).toEqual(before);
  });

  it('a cancel during the bed wait never sends the print and switches off the farm’s bed', async () => {
    const { id, sim, reservation } = await ready('Pumpkin');
    const running = runJob(reservation);
    await bedTargetSent(id);
    running.job.abort('the reservation changed');
    expect(await running.ended()).toEqual({ kind: 'aborted' });
    expect(await runOf(id)).toMatchObject({ outcome: 'cancelled' });
    expect(sim.sentScripts.at(-1)).toBe(BED_OFF);
    sim.tick(1000);
    expect(sim.printStarts).toEqual([]);
  });

  it('a person’s cancel during the bed wait ends the job as cancelled by a person', async () => {
    const { id, sim, reservation } = await ready('Smokey');
    const running = runJob(reservation);
    await bedTargetSent(id);
    const run = await runOf(id);
    await farm.t.printStarts.cancel(run?.id ?? '', whiskers);
    expect(await running.ended()).toEqual({ kind: 'cancelled_by_person' });
    expect(sim.sentScripts.at(-1)).toBe(BED_OFF);
    expect(sim.printStarts).toEqual([]);
  });

  it('a cancel after startPrint was sent sends no heater command', async () => {
    const { id, sim, reservation } = await ready('Mittens');
    sim.delay('printer.print.start', 500);
    const running = runJob(reservation);
    await bedTargetSent(id);
    sim.tick(1000);
    await runState(id, 'starting');
    running.job.abort('the reservation changed');
    expect(await running.ended()).toEqual({ kind: 'started' });
    expect(sim.printStarts).toEqual(['Wand handles x4.gcode']);
    expect(sim.sentScripts).not.toContain(BED_OFF);
  });

  it('a person heating the bed before the pre-heat: nothing is sent and the job waits for the tick', async () => {
    const { id, sim, reservation } = await ready('Biscuit');
    sim.setStatus({ heater_bed: { target: 70 } });
    await until('the heat by hand', () => view(id).state === 'heating');
    const before = writes(sim);
    const end = await runJob(reservation).ended();
    expect(end).toEqual({
      kind: 'failed',
      reason: 'the printer is not ready: heating_by_hand',
      retry: 'after_tick',
    });
    expect(writes(sim)).toEqual(before);
    expect(await runOf(id)).toBeNull();
  });

  it('nothing reaches a printer that is manual, out of service, latched, offline, printing, paused or measuring', async () => {
    const cases: Array<{
      name: string;
      reason: string;
      shape: (id: string, sim: MoonrakerSim) => Promise<void>;
    }> = [
      {
        name: 'Manual Marble',
        reason: 'manual',
        shape: async (id) => {
          await farm.t.farm.setMode(id, 'manual');
        },
      },
      {
        name: 'Repair Pounce',
        reason: 'out_of_service',
        shape: async (id) => {
          await farm.t.farm.setMode(id, 'out_of_service');
        },
      },
      {
        name: 'Latched Mochi',
        reason: 'needs_check',
        shape: async (id) => {
          await farm.t.farm.latchNeedsCheck(id, 'restart');
        },
      },
      {
        name: 'Offline Oscar',
        reason: 'offline',
        shape: async (id, sim) => {
          sim.setKlippy('disconnected');
          await until('offline', () => view(id).snapshot.klippy !== 'ready');
        },
      },
      {
        name: 'Busy Truffle',
        reason: 'printing',
        shape: async (id, sim) => {
          sim.setStatus({
            print_stats: { state: 'printing', filename: 'Laser mouse.gcode' },
            virtual_sdcard: { progress: 0.2 },
          });
          await until('printing', () => view(id).state === 'printing');
        },
      },
      {
        name: 'Paused Paprika',
        reason: 'paused',
        shape: async (id, sim) => {
          sim.setStatus({ print_stats: { state: 'paused', filename: 'Laser mouse.gcode' } });
          await until('paused', () => view(id).state === 'paused');
        },
      },
      {
        // A bed mesh a person runs heats the bed first; no measuring state exists yet (C4).
        name: 'Measuring Saffron',
        reason: 'heating_by_hand',
        shape: async (id, sim) => {
          sim.setStatus({ heater_bed: { target: 60 } });
          await until('heating', () => view(id).state === 'heating');
        },
      },
    ];
    for (const { name, reason, shape } of cases) {
      const { id, sim, reservation } = await ready(name);
      await shape(id, sim);
      const before = writes(sim);
      const end = await runJob(reservation).ended();
      expect(end, name).toEqual({
        kind: 'failed',
        reason: `the printer is not ready: ${reason}`,
        retry: 'after_tick',
      });
      expect(writes(sim), name).toEqual(before);
      expect(await runOf(id), name).toBeNull();
    }
  });

  it('a printer switched to manual during the upload is not heated', async () => {
    const big = await farm.plateOf('Slow wand', Buffer.alloc(400_000, 'G'));
    const { id, sim, wands } = await ready('Nutmeg');
    sim.delay('upload', 300);
    const reservation = await reserve(id, big, [
      { orderId: wands.id, parts: { [farm.handle]: 4 } },
    ]);
    const running = runJob(reservation, big);
    await runState(id, 'uploading');
    await farm.t.farm.setMode(id, 'manual');
    const end = await running.ended();
    expect(end).toMatchObject({ kind: 'failed', retry: 'after_tick' });
    expect(sim.sentScripts.filter((line) => line.startsWith('SET_HEATER'))).toEqual([]);
    expect(sim.printStarts).toEqual([]);
    expect(await runOf(id)).toMatchObject({ outcome: 'cancelled' });
  });

  it('no pre-heat before a confirmation', async () => {
    const { id, sim, reservation } = await ready('Misty');
    const before = writes(sim);
    const end = await runJob({ ...reservation, awaitsConfirmation: true }).ended();
    expect(end).toEqual({
      kind: 'failed',
      reason: 'the start awaits a confirmation',
      retry: 'after_tick',
    });
    expect(writes(sim)).toEqual(before);
    expect(await runOf(id)).toBeNull();
  });

  it('a full power source makes the pre-heat wait, with no bed target sent (C1)', async () => {
    const location = await farm.t.locations.default();
    const source = await farm.t.powerSources.create({
      locationId: location.id,
      name: 'One socket',
      capacity: 1,
    });
    await farm.t.farm.announcePowerChanged(source.id);
    // The farm's own pre-heat on another printer holds the socket; a bed heated by hand would not
    // (spec 4.4.3).
    const other = await farm.addPrinter('Socket Bella', { powerSourceId: source.id });
    other.sim.setHeatRate('heater_bed', 0);
    const otherRun = await farm.t.printStarts.start({
      printerId: other.id,
      target: { kind: 'version', versionId: plate.versionId, lines: [] },
      slots: [{ slot: 0, spoolId: null, filamentId: null, manual: null }],
      by: whiskers,
      overrideBlock: false,
      power: 'wait',
    });
    await bedTargetSent(other.id);
    const { id, sim, reservation } = await ready('Waiting Shadow', { powerSourceId: source.id });
    const running = runJob(reservation);
    await runState(id, 'waiting_for_power');
    expect(sim.sentScripts.filter((line) => line.startsWith('SET_HEATER'))).toEqual([]);
    running.job.abort('the test ended');
    expect(await running.ended()).toEqual({ kind: 'aborted' });
    expect(sim.sentScripts.filter((line) => line.startsWith('SET_HEATER'))).toEqual([]);
    await farm.t.printStarts.cancel(otherRun, whiskers);
  });

  it('an external print on a reserved printer keeps its heaters (I3)', async () => {
    const { id, sim, reservation } = await ready('Tabby');
    sim.setHeatRate('heater_bed', 0);
    const running = runJob(reservation);
    await bedTargetSent(id);
    // Someone starts a print of their own at the printer during the bed wait.
    sim.setStatus({
      print_stats: { state: 'printing', filename: 'Laser mouse.gcode' },
      virtual_sdcard: { progress: 0.1 },
      heater_bed: { temperature: 60 },
    });
    const end = await running.ended();
    expect(end).toEqual({
      kind: 'failed',
      reason: 'the printer is not ready: printing',
      retry: 'after_tick',
    });
    expect(sim.sentScripts).not.toContain(BED_OFF);
    expect(sim.printStarts).toEqual([]);
  });

  it('a bed target changed on the printer during the wait ends the job and holds the printer', async () => {
    const { id, sim, reservation } = await ready('Cleo');
    sim.setHeatRate('heater_bed', 0);
    const running = runJob(reservation);
    await running.waitingForBed();
    await until('the farm’s target shown', () => view(id).snapshot.heaters[0]?.target === 60);
    // Klipper's idle timeout, or the firmware, takes the target away.
    sim.setStatus({ heater_bed: { target: 0 } });
    const end = await running.ended();
    expect(end).toMatchObject({ kind: 'failed', retry: 'after_clear' });
    expect(await runOf(id)).toMatchObject({ outcome: 'error' });
    expect(sim.printStarts).toEqual([]);
  });

  it('a pre-heat that never reaches temperature times out, switches off and latches the printer', async () => {
    const { id, sim, reservation } = await ready('Oreo');
    sim.setHeatRate('heater_bed', 0);
    const running = runJob(reservation);
    await running.waitingForBed();
    await farm.t.lightSchedule.advance(30 * MINUTE);
    const end = await running.ended();
    expect(end).toEqual({
      kind: 'failed',
      reason: 'the bed did not reach 60 °C in 30 min',
      retry: 'after_clear',
    });
    expect(sim.sentScripts.at(-1)).toBe(BED_OFF);
    expect(view(id).needsCheck).toEqual({ reason: 'preheat_timeout' });
    expect(sim.printStarts).toEqual([]);
  });

  it('a refused start switches off and waits without a latch', async () => {
    const { id, sim, reservation } = await ready('Pepper');
    sim.failNextPrintStart('refuse');
    const running = runJob(reservation);
    await bedTargetSent(id);
    sim.tick(1000);
    const end = await running.ended();
    expect(end).toMatchObject({ kind: 'failed', retry: 'after_clear' });
    expect(sim.sentScripts.at(-1)).toBe(BED_OFF);
    expect(view(id).needsCheck).toBeNull();
    expect(await runOf(id)).toMatchObject({ outcome: 'error' });
  });

  it('a guard veto before the start cancels the pre-heat', async () => {
    const { id, sim, reservation } = await ready('Felix');
    let veto = false;
    farm.t.hooks.beforeStart.tapPromise('dispatch-test', async ({ printer }) =>
      veto && printer.id === id
        ? { allow: false as const, reason: 'the cat sits on the bed' }
        : undefined,
    );
    const running = runJob(reservation);
    await bedTargetSent(id);
    veto = true;
    sim.tick(1000);
    const end = await running.ended();
    veto = false;
    expect(end).toEqual({
      kind: 'failed',
      reason: 'a guard vetoed: the cat sits on the bed',
      retry: 'after_tick',
    });
    expect(sim.sentScripts.at(-1)).toBe(BED_OFF);
    expect(sim.printStarts).toEqual([]);
    expect(await runOf(id)).toMatchObject({ outcome: 'cancelled' });
  });

  it('a bed that reaches temperature after the window began does not start (C2)', async () => {
    const { id, sim, reservation } = await ready('Luna Night');
    const now = farm.t.clock.now().getTime();
    const block = await farm.t.app.inject({
      method: 'POST',
      url: '/api/print-blocks',
      cookies: { pb_session: admin },
      payload: {
        scope: { kind: 'printer', id },
        note: 'cat nap',
        timing: {
          kind: 'once',
          from: new Date(now + 5 * MINUTE).toISOString(),
          until: new Date(now + 600 * MINUTE).toISOString(),
        },
      },
    });
    expect(block.statusCode).toBe(201);
    sim.setHeatRate('heater_bed', 0);
    const running = runJob(reservation);
    await running.waitingForBed();
    await farm.t.lightSchedule.advance(6 * MINUTE);
    sim.setHeatRate('heater_bed', 5);
    sim.tick(1000);
    const end = await running.ended();
    expect(end).toMatchObject({ kind: 'failed', retry: 'after_tick' });
    expect(sim.printStarts).toEqual([]);
    expect(sim.sentScripts.at(-1)).toBe(BED_OFF);
    await farm.t.app.inject({
      method: 'DELETE',
      url: `/api/print-blocks/${block.json().block.id}`,
      cookies: { pb_session: admin },
    });
  });

  it('an upload is skipped when the manager’s record shows this version on the printer', async () => {
    const { id, sim, reservation } = await ready('Whiskers');
    await farm.services().files.ensure(id, plate.versionId, new AbortController().signal);
    const uploads = sim.files.uploads.length;
    const running = runJob(reservation);
    await bedTargetSent(id);
    expect(sim.files.uploads).toHaveLength(uploads);
    running.job.abort('the test ended');
    await running.ended();
  });
});

describe('a printer taken from the scheduler during the bed wait', () => {
  /** Waits for the job's end and says how long that took from `since`. */
  async function endedWithin(running: ReturnType<typeof runJob>, since: number) {
    const end = await running.ended();
    return { end, ms: performance.now() - since };
  }

  /** A job on a bed that never warms, waiting for it. */
  async function waiting(name: string, change: Record<string, unknown> = {}) {
    const printer = await ready(name, change);
    printer.sim.setHeatRate('heater_bed', 0);
    const running = runJob(printer.reservation);
    await running.waitingForBed();
    return { ...printer, running };
  }

  const takers: Array<{ name: string; reason: string; take: (id: string) => Promise<unknown> }> = [
    { name: 'Manual Jasper', reason: 'manual', take: (id) => farm.t.farm.setMode(id, 'manual') },
    {
      name: 'Repair Hazel',
      reason: 'out_of_service',
      take: (id) => farm.t.farm.setMode(id, 'out_of_service'),
    },
    {
      name: 'Latched Ginger',
      reason: 'needs_check',
      take: (id) => farm.t.farm.latchNeedsCheck(id, 'restart'),
    },
  ];

  for (const { name, reason, take } of takers) {
    it(`${reason}: the job stops at once, the farm's bed goes off and the run is cancelled`, async () => {
      const { id, sim, running } = await waiting(name);
      const since = performance.now();
      await take(id);
      const { end, ms } = await endedWithin(running, since);
      expect(end).toEqual({
        kind: 'failed',
        reason: `the printer is not ready: ${reason}`,
        retry: 'after_tick',
      });
      expect(ms).toBeLessThan(1000);
      expect(sim.sentScripts.at(-1)).toBe(BED_OFF);
      expect(await runOf(id)).toMatchObject({ outcome: 'cancelled' });
      sim.tick(1000);
      expect(sim.printStarts).toEqual([]);
    });
  }

  it('a print block taking force stops the job at once', async () => {
    const { id, sim, running } = await waiting('Block Biscotti');
    const now = farm.t.clock.now().getTime();
    const since = performance.now();
    const block = await farm.t.app.inject({
      method: 'POST',
      url: '/api/print-blocks',
      cookies: { pb_session: admin },
      payload: {
        scope: { kind: 'printer', id },
        note: 'cat nap',
        timing: {
          kind: 'once',
          from: new Date(now).toISOString(),
          until: new Date(now + 600 * MINUTE).toISOString(),
        },
      },
    });
    expect(block.statusCode).toBe(201);
    const { end, ms } = await endedWithin(running, since);
    expect(end).toEqual({
      kind: 'failed',
      reason: 'a print block allows no pre-heat now',
      retry: 'after_tick',
    });
    expect(ms).toBeLessThan(1000);
    expect(sim.sentScripts.at(-1)).toBe(BED_OFF);
    expect(await runOf(id)).toMatchObject({ outcome: 'cancelled' });
    expect(sim.printStarts).toEqual([]);
    await farm.t.app.inject({
      method: 'DELETE',
      url: `/api/print-blocks/${block.json().block.id}`,
      cookies: { pb_session: admin },
    });
  });

  it('gives the power claim back at once', async () => {
    const location = await farm.t.locations.default();
    const source = await farm.t.powerSources.create({
      locationId: location.id,
      name: 'Lone socket',
      capacity: 1,
    });
    await farm.t.farm.announcePowerChanged(source.id);
    const { id, running } = await waiting('Socket Pepper', { powerSourceId: source.id });
    const other = await farm.addPrinter('Socket Clover', { powerSourceId: source.id });
    other.sim.setHeatRate('heater_bed', 0);
    await farm.t.farm.setMode(id, 'manual');
    await running.ended();
    const otherRun = await farm.t.printStarts.start({
      printerId: other.id,
      target: { kind: 'version', versionId: plate.versionId, lines: [] },
      slots: [{ slot: 0, spoolId: null, filamentId: null, manual: null }],
      by: whiskers,
      overrideBlock: false,
      power: 'wait',
    });
    await bedTargetSent(other.id);
    await farm.t.printStarts.cancel(otherRun, whiskers);
  });

  it('a bed the person then heats by hand stays on', async () => {
    const { id, sim, running } = await waiting('Toasty Tofu');
    await farm.t.farm.setMode(id, 'manual');
    await running.ended();
    const before = sim.sentScripts.length;
    sim.setStatus({ heater_bed: { target: 70 } });
    await until('the heat by hand', () => view(id).snapshot.heaters[0]?.target === 70);
    sim.tick(1000);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(view(id).snapshot.heaters[0]?.target).toBe(70);
    expect(sim.sentScripts.slice(before)).toEqual([]);
  });

  it('a bed a person set to their own temperature before the switch stays on', async () => {
    const { id, sim, running } = await waiting('Warm Waffles');
    sim.setStatus({ heater_bed: { target: 70 } });
    await until('the heat by hand', () => view(id).snapshot.heaters[0]?.target === 70);
    await farm.t.farm.setMode(id, 'manual');
    await running.ended();
    sim.tick(1000);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(view(id).snapshot.heaters[0]?.target).toBe(70);
    expect(sim.sentScripts).not.toContain(BED_OFF);
  });

  it('a switch to manual after startPrint was sent sends nothing', async () => {
    const { id, sim, reservation } = await ready('Late Licorice');
    sim.delay('printer.print.start', 500);
    const running = runJob(reservation);
    await bedTargetSent(id);
    sim.tick(1000);
    await runState(id, 'starting');
    const before = sim.sentScripts.length;
    await farm.t.farm.setMode(id, 'manual');
    expect(await running.ended()).toEqual({ kind: 'started' });
    expect(sim.printStarts).toEqual(['Wand handles x4.gcode']);
    expect(sim.sentScripts.slice(before)).toEqual([]);
  });
});

describe('the printer’s lock', () => {
  it('a person’s start cannot interleave with a scheduled one', async () => {
    const { id, sim, reservation } = await ready('Locked Luna');
    sim.setHeatRate('heater_bed', 0);
    const running = runJob(reservation);
    await bedTargetSent(id);
    await expect(
      farm.t.printStarts.start({
        printerId: id,
        target: { kind: 'version', versionId: plate.versionId, lines: [] },
        slots: [{ slot: 0, spoolId: null, filamentId: null, manual: null }],
        by: whiskers,
        overrideBlock: false,
        power: 'wait',
      }),
    ).rejects.toMatchObject({ code: 'start_in_progress' });
    running.job.abort('the test ended');
    await running.ended();
  });

  it('a scheduled start cannot interleave with a person’s start under way', async () => {
    const { id, sim, reservation } = await ready('Locked Tiger');
    sim.setHeatRate('heater_bed', 0);
    const runId = await farm.t.printStarts.start({
      printerId: id,
      target: { kind: 'version', versionId: plate.versionId, lines: [] },
      slots: [{ slot: 0, spoolId: null, filamentId: null, manual: null }],
      by: whiskers,
      overrideBlock: false,
      power: 'wait',
    });
    await bedTargetSent(id);
    const scripts = sim.sentScripts.length;
    const end = await runJob(reservation).ended();
    expect(end).toEqual({ kind: 'failed', reason: 'a start is under way', retry: 'after_tick' });
    expect(sim.sentScripts).toHaveLength(scripts);
    expect((await farm.t.runs.get(runId))?.state).toBe('preheating');
    await farm.t.printStarts.cancel(runId, whiskers);
  });
});

describe('after a restart (H11)', () => {
  it('a sent pre-heat ends in heaters off once the printer is back and idle', async () => {
    const { id, sim, reservation } = await ready('Restarted Socks');
    sim.setHeatRate('heater_bed', 0);
    // The farm's pre-heat from before the restart, still on.
    sim.setStatus({ heater_bed: { target: 60 } });
    await until('the old heat', () => view(id).snapshot.heaters[0]?.target === 60);
    await farm.t.dispatchJobs.interrupted({ ...reservation, preheatSentAt: farm.t.clock.now() });
    await until('heaters off', () => sim.sentScripts.at(-1) === BED_OFF);
    // The simulator has the command; the printer reports the new target after it.
    await until('the bed off', () => view(id).snapshot.heaters[0]?.target !== 60);
    expect(view(id).snapshot.heaters[0]?.target).toBe(0);
  });

  it('leaves a bed a person set to another temperature, and a printer that prints', async () => {
    const other = await ready('Restarted Mochi');
    other.sim.setStatus({ heater_bed: { target: 75 } });
    await until('the heat by hand', () => view(other.id).snapshot.heaters[0]?.target === 75);
    await farm.t.dispatchJobs.interrupted(other.reservation);
    const printing = await ready('Restarted Truffle');
    printing.sim.setStatus({
      print_stats: { state: 'printing', filename: 'Wand handles x4.gcode' },
      heater_bed: { target: 60 },
    });
    await until('printing', () => view(printing.id).snapshot.job.state === 'printing');
    await farm.t.dispatchJobs.interrupted(printing.reservation);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(other.sim.sentScripts).not.toContain(BED_OFF);
    expect(printing.sim.sentScripts).not.toContain(BED_OFF);
  });

  it('switches off a printer the farm has not loaded yet, once it connects', async () => {
    // The loop starts before the farm loads its printers, so the farm knows none of them yet.
    const sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
    farm.sims.push(sim);
    sim.setHeatRate('heater_bed', 0);
    sim.setStatus({ heater_bed: { target: 60, temperature: 58 } });
    const { id } = await farm.t.printers.create({
      name: 'Restarted Nala',
      adapter: 'moonraker',
      baseUrl: sim.url,
      apiKey: 'cat-key',
      profileId: farm.catTower,
    });
    expect(farm.t.farm.view(id)).toBeNull();
    const wands = await order('Restarted Nala wands');
    const reservation = await reserve(id, plate, [
      { orderId: wands.id, parts: { [farm.handle]: 4 } },
    ]);
    await farm.t.dispatchJobs.interrupted({ ...reservation, preheatSentAt: farm.t.clock.now() });
    await farm.t.farm.reload(id);
    await until('heaters off', () => sim.sentScripts.at(-1) === BED_OFF);
  });

  it('switches off once a printer that was away comes back', async () => {
    const { id, sim, reservation } = await ready('Restarted Ginger');
    sim.setHeatRate('heater_bed', 0);
    sim.setStatus({ heater_bed: { target: 60 } });
    await until('the old heat', () => view(id).snapshot.heaters[0]?.target === 60);
    sim.setKlippy('disconnected');
    await until('away', () => view(id).snapshot.klippy !== 'ready');
    await farm.t.dispatchJobs.interrupted(reservation);
    expect(sim.sentScripts).not.toContain(BED_OFF);
    sim.setKlippy('ready');
    await until('heaters off', () => sim.sentScripts.at(-1) === BED_OFF);
  });
});
