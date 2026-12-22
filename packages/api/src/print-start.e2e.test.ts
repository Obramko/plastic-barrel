import type { PrinterView, PrintRun, SchedulerPlate } from '@plastic-barrel/core';
import type { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { StartRequest } from './print-start.ts';
import { type PrintFarm, printFarm, until } from './print-test-support.ts';

const BED_OFF = 'SET_HEATER_TEMPERATURE HEATER=heater_bed TARGET=0';

let farm: PrintFarm;
let plate: SchedulerPlate;
let whiskers: string;
let admin: string;

function request(printerId: string, change: Partial<StartRequest> = {}): StartRequest {
  return {
    printerId,
    target: { kind: 'version', versionId: plate.versionId },
    slots: [{ slot: 0, spoolId: null, filamentId: null, manual: null }],
    by: whiskers,
    overrideBlock: false,
    power: 'wait',
    ...change,
  };
}

const view = (id: string): PrinterView => {
  const found = farm.t.farm.view(id);
  if (found === null) throw new Error('No printer');
  return found;
};

async function runState(runId: string, state: string): Promise<void> {
  await until(`the run to reach ${state}`, async () => {
    const run = await farm.t.runs.get(runId);
    return run?.state === state;
  });
}

/**
 * The run as it was the moment it began to read `starting`. A start leaves that state within
 * milliseconds, so a wait that polls can miss it on a slow machine. Call it before the heat-up ends.
 */
function readsStarting(runId: string): Promise<PrintRun> {
  return new Promise((resolve) => {
    farm.t.hooks.runChanged.tapPromise(`starting of ${runId}`, async (change) => {
      if (change.runId !== runId) return;
      const run = await farm.t.runs.get(runId);
      if (run?.state === 'starting') resolve(run);
    });
  });
}

const reasonOf = async (runId: string) => (await farm.t.runs.get(runId))?.reason;

async function heatUp(sim: MoonrakerSim, id: string): Promise<void> {
  await until('a bed target', () => (view(id).snapshot.heaters[0]?.target ?? 0) > 0);
  sim.heatUp();
}

/** How many timers the farm's schedule has had set; `waitingForBed` looks at the ones after it. */
const timersSoFar = () => farm.t.lightSchedule.delays.length;

/**
 * Resolves once the start waits for the bed: it set its timeout of 3 × preheatMin after `since`.
 * The bed target can show before that. A test that moves the schedule or the printer's link during
 * the wait waits for this first: a timeout set after the move counts from the moved time.
 */
async function waitingForBed(id: string, since: number): Promise<void> {
  const preheatMin = farm.t.farm.printerSettings(id)?.preheatMin.value ?? 10;
  await until('the start to wait for the bed', () =>
    farm.t.lightSchedule.delays.slice(since).includes(3 * preheatMin * 60_000),
  );
}

/** A source of one unit that the farm's own pre-heat on another printer holds: its bed never warms. */
async function fullSource(name: string): Promise<{ id: string }> {
  const location = await farm.t.locations.default();
  const source = await farm.t.powerSources.create({ locationId: location.id, name, capacity: 1 });
  await farm.t.farm.announcePowerChanged(source.id);
  const heater = await farm.addPrinter(`${name} heater`, { powerSourceId: source.id });
  heater.sim.setHeatRate('heater_bed', 0);
  const runId = await farm.t.printStarts.start(request(heater.id));
  await runState(runId, 'preheating');
  return source;
}

/** Turns homing while the bed heats on for one printer. */
async function homeWhileHeating(id: string): Promise<void> {
  await farm.t.settings.setOverrides('printer', id, { homeWhileHeating: 'on' }, farm.t.clock.now());
  await farm.t.farm.refresh(id);
}

async function notifications(printerId: string) {
  return farm.t.database.db
    .selectFrom('notifications')
    .selectAll()
    .where('printer_id', '=', printerId)
    .where('kind', '=', 'print_start_failed')
    .execute();
}

beforeAll(async () => {
  farm = await printFarm();
  whiskers = (await farm.t.createUser('whiskers', 'purr-purr', ['admin'])).id;
  admin = await farm.t.login('whiskers', 'purr-purr');
  plate = await farm.plateOf('Wand handles x4');
});

afterAll(async () => {
  await farm?.close();
});

describe('the start sequence', () => {
  it('a start uploads, heats, waits and prints', async () => {
    const { id, sim } = await farm.addPrinter('Luna');
    const runId = await farm.t.printStarts.start(request(id));
    await runState(runId, 'preheating');
    expect(sim.files.get('Wand handles x4.gcode')).not.toBeNull();
    await heatUp(sim, id);
    await runState(runId, 'printing');
    expect(sim.printStarts).toEqual(['Wand handles x4.gcode']);
    expect(sim.sentScripts).not.toContain('G28');
    expect(await farm.t.runs.get(runId)).toMatchObject({
      startedBy: whiskers,
      path: 'Wand handles x4.gcode',
      versionId: plate.versionId,
    });
  });

  it('a start under way ends after the bed and the print, and says so until it prints', async () => {
    const { id, sim } = await farm.addPrinter('Truffle');
    expect(view(id).endsAt).toBeNull();
    const startedAt = farm.t.clock.now().getTime();
    const runId = await farm.t.printStarts.start(request(id));
    await runState(runId, 'preheating');
    const { preheatMin } = farm.t.farm.printerSettings(id) ?? {};
    const expected = startedAt + ((preheatMin?.value ?? 0) * 60 + plate.durationS) * 1000;
    expect(view(id).endsAt?.getTime()).toBeGreaterThanOrEqual(expected);
    expect(view(id).remainingS).toBeGreaterThan(plate.durationS);
    await heatUp(sim, id);
    await runState(runId, 'printing');
    await until('the start to end', () => view(id).state === 'printing');
  });

  it('a start that fails leaves no end behind', async () => {
    const { id } = await farm.addPrinter('Mochi');
    const runId = await farm.t.printStarts.start(request(id));
    await runState(runId, 'preheating');
    await farm.t.printStarts.cancel(runId, whiskers);
    await until('the end to go', () => view(id).endsAt === null);
  });

  it('a printer sharing a folder prints the file another printer sent', async () => {
    const shared = await farm.plateOf('Shared wand');
    const owner = await farm.addPrinter('Folder owner');
    const sharer = await farm.addPrinter('Folder sharer', {}, owner.sim.files);
    await farm.t.printers.update(sharer.id, { filesFromPrinterId: owner.id });
    await farm.services().files.ensure(owner.id, shared.versionId, new AbortController().signal);
    const runId = await farm.t.printStarts.start(
      request(sharer.id, { target: { kind: 'version', versionId: shared.versionId } }),
    );
    await runState(runId, 'preheating');
    await heatUp(sharer.sim, sharer.id);
    await runState(runId, 'printing');
    expect(sharer.sim.printStarts).toEqual(['Shared wand.gcode']);
    expect(owner.sim.files.uploads).toHaveLength(1);
  });

  it('a full power source makes the run wait; it starts once the other bed reaches its target, before that print is confirmed', async () => {
    const location = await farm.t.locations.default();
    const source = await farm.t.powerSources.create({
      locationId: location.id,
      name: 'One socket',
      capacity: 1,
    });
    await farm.t.farm.announcePowerChanged(source.id);
    const first = await farm.addPrinter('Tiger', { powerSourceId: source.id });
    const second = await farm.addPrinter('Socks', { powerSourceId: source.id });
    const firstRun = await farm.t.printStarts.start(request(first.id));
    await runState(firstRun, 'preheating');
    const secondRun = await farm.t.printStarts.start(request(second.id));
    await runState(secondRun, 'waiting_for_power');
    // The first print stays short of its start until the second bed heats, however slow the machine is.
    farm.t.hooks.beforeStart.tapPromise('the other bed first', async ({ printer }) => {
      if (printer.id === first.id) await runState(secondRun, 'preheating');
      return undefined;
    });
    await heatUp(first.sim, first.id);
    await runState(firstRun, 'printing');
    expect((await farm.t.runs.get(secondRun))?.state).toBe('preheating');
    await farm.t.printStarts.cancel(secondRun, whiskers);
  });

  it('a source created through the API is known to the power budget at once: a start waits for it', async () => {
    const location = await farm.t.locations.default();
    const created = await farm.t.app.inject({
      method: 'POST',
      url: '/api/power-sources',
      cookies: { pb_session: admin },
      payload: { locationId: location.id, name: 'New socket', capacity: 1 },
    });
    expect(created.statusCode).toBe(201);
    const source = created.json().id;
    const first = await farm.addPrinter('Pounce', { powerSourceId: source });
    const second = await farm.addPrinter('Marble', { powerSourceId: source });
    first.sim.setHeatRate('heater_bed', 0);
    const firstRun = await farm.t.printStarts.start(request(first.id));
    await runState(firstRun, 'preheating');
    const secondRun = await farm.t.printStarts.start(request(second.id));
    await runState(secondRun, 'waiting_for_power');
    await farm.t.printStarts.cancel(secondRun, whiskers);
    await farm.t.printStarts.cancel(firstRun, whiskers);
  });

  it('the power sources report the units the farm’s pre-heats hold, not a print outside the manager', async () => {
    const source = await fullSource('Busy socket');
    const outside = await farm.addPrinter('Biscuit', { powerSourceId: source.id });
    outside.sim.setStatus({
      print_stats: { state: 'printing', filename: 'Laser mouse.gcode' },
      heater_bed: { temperature: 74, target: 75, power: 1 },
    });
    await until('the print', () => view(outside.id).snapshot.job.state === 'printing');
    const listed = await farm.t.app.inject({
      method: 'GET',
      url: '/api/power-sources',
      cookies: { pb_session: admin },
    });
    expect(listed.json().find((one: { id: string }) => one.id === source.id)).toMatchObject({
      capacity: 1,
      heating: 1,
    });
  });

  it('start now over the budget heats at once and is recorded on the run and in the printer log', async () => {
    const source = await fullSource('Tight socket');
    const { id, sim } = await farm.addPrinter('Bella', { powerSourceId: source.id });
    const runId = await farm.t.printStarts.start(request(id, { power: 'over_budget' }));
    await runState(runId, 'preheating');
    expect((await farm.t.runs.get(runId))?.overrides.overBudget).toBe(true);
    const log = await farm.t.printerLog.list(id, { limit: 10 });
    expect(log.some((entry) => entry.condition === 'start_over_budget')).toBe(true);
    await heatUp(sim, id);
    await runState(runId, 'printing');
  });

  it('a bed that never reaches its temperature times out after 3 × preheatMin, switches off, releases and latches the printer', async () => {
    const { id, sim } = await farm.addPrinter('Oscar');
    sim.setHeatRate('heater_bed', 0);
    const since = timersSoFar();
    const runId = await farm.t.printStarts.start(request(id));
    await runState(runId, 'preheating');
    await waitingForBed(id, since);
    await farm.t.lightSchedule.advance(30 * 60_000);
    await runState(runId, 'ended');
    expect(await farm.t.runs.get(runId)).toMatchObject({
      outcome: 'error',
      reason: 'the bed did not reach 60 °C in 30 min',
    });
    expect(sim.sentScripts.at(-1)).toBe(BED_OFF);
    expect(view(id).needsCheck).toEqual({ reason: 'preheat_timeout' });
    await until('the notification', async () => (await notifications(id)).length === 1);
    expect((await notifications(id))[0]?.recipient_ids).toEqual([whiskers]);
    expect(sim.printStarts).toEqual([]);
  });

  it('a printer set to home while heating homes during the pre-heat, before its bed is warm', async () => {
    const { id, sim } = await farm.addPrinter('Nutmeg');
    await homeWhileHeating(id);
    const runId = await farm.t.printStarts.start(request(id));
    await runState(runId, 'preheating');
    await until('the homing', () => sim.sentScripts.includes('G28'));
    expect(view(id).snapshot.heaters[0]?.temperature).toBeLessThan(59);
    await heatUp(sim, id);
    await runState(runId, 'printing');
    expect(sim.sentScripts.filter((line) => line === 'G28')).toHaveLength(1);
  });

  it('a printer that is homed already is not homed again', async () => {
    const { id, sim } = await farm.addPrinter('Paprika');
    await homeWhileHeating(id);
    sim.setStatus({ toolhead: { homed_axes: 'xyz' } });
    const runId = await farm.t.printStarts.start(request(id));
    await runState(runId, 'preheating');
    await heatUp(sim, id);
    await runState(runId, 'printing');
    expect(sim.sentScripts).not.toContain('G28');
  });

  it('a homing that fails during the pre-heat ends the start, switches off and latches the printer', async () => {
    const { id, sim } = await farm.addPrinter('Saffron');
    await homeWhileHeating(id);
    sim.failHoming('No trigger on z after full movement');
    const runId = await farm.t.printStarts.start(request(id));
    await runState(runId, 'ended');
    expect(await farm.t.runs.get(runId)).toMatchObject({
      outcome: 'error',
      reason: 'homing failed: No trigger on z after full movement',
    });
    expect(sim.sentScripts.at(-1)).toBe(BED_OFF);
    expect(view(id).needsCheck).toEqual({ reason: 'homing_failed' });
    await until('the notification', async () => (await notifications(id)).length === 1);
    expect(sim.printStarts).toEqual([]);
  });

  it('a refused start switches off and does not latch', async () => {
    const { id, sim } = await farm.addPrinter('Pumpkin');
    sim.failNextPrintStart('refuse');
    const runId = await farm.t.printStarts.start(request(id));
    await heatUp(sim, id);
    await runState(runId, 'ended');
    expect((await farm.t.runs.get(runId))?.outcome).toBe('error');
    expect(sim.sentScripts.at(-1)).toBe(BED_OFF);
    expect(view(id).needsCheck).toBeNull();
    await until('the notification', async () => (await notifications(id)).length === 1);
  });

  it('an unclear start holds the printer and resolves itself when the printer reports the path', async () => {
    const { id, sim } = await farm.addPrinter('Ginger', {});
    sim.failNextPrintStart('silent');
    const runId = await farm.t.printStarts.start(request(id));
    await heatUp(sim, id);
    await runState(runId, 'unclear');
    await until('the notification', async () => (await notifications(id)).length === 1);
    await expect(farm.t.printStarts.start(request(id))).rejects.toMatchObject({
      code: 'start_in_progress',
    });
    sim.startPrint('Wand handles x4.gcode');
    await runState(runId, 'printing');
  });

  it('an unclear start ends with "It did not start" and no parts', async () => {
    const { id, sim } = await farm.addPrinter('Smokey', {});
    sim.failNextPrintStart('silent');
    const runId = await farm.t.printStarts.start(request(id));
    await heatUp(sim, id);
    await runState(runId, 'unclear');
    await farm.t.printStarts.resolveUnclear(runId, false, whiskers);
    expect(await farm.t.runs.get(runId)).toMatchObject({ state: 'ended', outcome: 'error' });
  });

  it('a cancel during pre-heat never sends the print and switches off the farm’s targets', async () => {
    const { id, sim } = await farm.addPrinter('Shadow');
    const runId = await farm.t.printStarts.start(request(id));
    await until('a bed target', () => (view(id).snapshot.heaters[0]?.target ?? 0) > 0);
    await farm.t.printStarts.cancel(runId, whiskers);
    expect((await farm.t.runs.get(runId))?.outcome).toBe('cancelled');
    expect(sim.sentScripts.at(-1)).toBe(BED_OFF);
    sim.tick(1000);
    expect(sim.printStarts).toEqual([]);
  });

  it('a cancel while waiting for power releases nothing it did not hold', async () => {
    const source = await fullSource('Empty socket');
    const { id, sim } = await farm.addPrinter('Misty', { powerSourceId: source.id });
    const runId = await farm.t.printStarts.start(request(id));
    await runState(runId, 'waiting_for_power');
    const freed: string[] = [];
    farm.t.hooks.powerFreed.tapPromise('start-test', async ({ sourceId }) => {
      freed.push(sourceId);
    });
    await farm.t.printStarts.cancel(runId, whiskers);
    expect((await farm.t.runs.get(runId))?.outcome).toBe('cancelled');
    expect(freed).toEqual([]);
    expect(sim.sentScripts).toEqual([]);
  });

  it('two starts on one printer at once: one run, the other start_in_progress', async () => {
    const { id } = await farm.addPrinter('Twins');
    const results = await Promise.allSettled([
      farm.t.printStarts.start(request(id)),
      farm.t.printStarts.start(request(id)),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const refused = results.find((result) => result.status === 'rejected');
    expect(refused).toMatchObject({ reason: { code: 'start_in_progress' } });
    const open = await farm.t.runs.open(id);
    await farm.t.printStarts.cancel(open?.id ?? '', whiskers);
  });

  it('a short drop of the connection during pre-heat is waited out and the print starts', async () => {
    const { id, sim } = await farm.addPrinter('Blip');
    const since = timersSoFar();
    const runId = await farm.t.printStarts.start(request(id));
    await waitingForBed(id, since);
    sim.dropConnections();
    await until('Blip away', () => view(id).snapshot.connection !== 'online');
    await until('Blip back', () => view(id).snapshot.klippy === 'ready');
    expect((await farm.t.runs.get(runId))?.state).toBe('preheating');
    sim.heatUp();
    await runState(runId, 'printing');
    expect(await notifications(id)).toEqual([]);
  });

  it('a printer away for its offline delay during pre-heat ends the run error and releases the claim', async () => {
    const location = await farm.t.locations.default();
    const source = await farm.t.powerSources.create({
      locationId: location.id,
      name: 'Lost socket',
      capacity: 1,
    });
    await farm.t.farm.announcePowerChanged(source.id);
    const { id, sim } = await farm.addPrinter('Felix', { powerSourceId: source.id });
    const freed: string[] = [];
    farm.t.hooks.powerFreed.tapPromise('offline-test', async ({ sourceId }) => {
      freed.push(sourceId);
    });
    const since = timersSoFar();
    const runId = await farm.t.printStarts.start(request(id));
    await waitingForBed(id, since);
    // The offline delay starts when the start hears the change, not when the view shows it.
    const away = farm.published(id, (seen) => seen.snapshot.klippy !== 'ready');
    sim.setKlippy('disconnected');
    await away;
    // The farm's offline delay is 5 minutes by default; a minute short of it the start still waits.
    await farm.t.lightSchedule.advance(4 * 60_000);
    expect((await farm.t.runs.get(runId))?.state).toBe('preheating');
    await farm.t.lightSchedule.advance(60_000);
    await runState(runId, 'ended');
    expect(await farm.t.runs.get(runId)).toMatchObject({
      outcome: 'error',
      reason: 'Felix went away',
    });
    await until('the claim to go', () => freed.includes(source.id));
    // The bed still heats to the farm's target when the printer comes back: it is switched off.
    sim.setKlippy('ready');
    await until('Felix back', () => view(id).snapshot.klippy === 'ready');
    await until('the switch-off', () => sim.sentScripts.at(-1) === BED_OFF);
  });

  it('a printer that shuts down during pre-heat ends the run at once', async () => {
    const { id, sim } = await farm.addPrinter('Pepper');
    const runId = await farm.t.printStarts.start(request(id));
    await until('a bed target', () => (view(id).snapshot.heaters[0]?.target ?? 0) > 0);
    sim.setKlippy('shutdown', 'Heater heater_bed not heating at expected rate');
    await runState(runId, 'ended');
    expect(await farm.t.runs.get(runId)).toMatchObject({
      outcome: 'error',
      reason: 'Pepper shut down',
    });
    expect(sim.printStarts).toEqual([]);
  });

  it('a printer back without the farm’s targets gets no command', async () => {
    const { id, sim } = await farm.addPrinter('Patch');
    const since = timersSoFar();
    const runId = await farm.t.printStarts.start(request(id));
    await waitingForBed(id, since);
    const sent = sim.sentScripts.length;
    // The offline delay starts when the start hears the change, not when the view shows it.
    const away = farm.published(id, (seen) => seen.snapshot.klippy !== 'ready');
    sim.setKlippy('disconnected');
    await away;
    await farm.t.lightSchedule.advance(5 * 60_000);
    await runState(runId, 'ended');
    sim.setStatus({ heater_bed: { target: 0 } });
    sim.setKlippy('ready');
    await until('Patch back', () => view(id).snapshot.klippy === 'ready');
    await until('a look at the bed', () => view(id).snapshot.heaters[0]?.target === 0);
    expect(sim.sentScripts).toHaveLength(sent);
  });

  it('a block starting during the wait stops the start unless it was overridden', async () => {
    const stopped = await farm.addPrinter('Nala');
    const through = await farm.addPrinter('Simba');
    const stoppedRun = await farm.t.printStarts.start(request(stopped.id));
    const throughRun = await farm.t.printStarts.start(request(through.id, { overrideBlock: true }));
    await until('Nala’s target', () => (view(stopped.id).snapshot.heaters[0]?.target ?? 0) > 0);
    await until('Simba’s target', () => (view(through.id).snapshot.heaters[0]?.target ?? 0) > 0);
    const created = await farm.t.app.inject({
      method: 'POST',
      url: '/api/print-blocks',
      cookies: { pb_session: admin },
      payload: {
        scope: { kind: 'farm' },
        note: 'neighbours sleep',
        timing: { kind: 'once' },
      },
    });
    expect(created.statusCode).toBe(201);
    stopped.sim.heatUp();
    through.sim.heatUp();
    await runState(stoppedRun, 'ended');
    expect(await reasonOf(stoppedRun)).toContain('neighbours sleep');
    expect(stopped.sim.printStarts).toEqual([]);
    await runState(throughRun, 'printing');
    expect((await farm.t.runs.get(throughRun))?.overrides.block?.note).toBe('neighbours sleep');
    const lifted = await farm.t.app.inject({
      method: 'DELETE',
      url: `/api/print-blocks/${created.json().block.id}`,
      cookies: { pb_session: admin },
    });
    expect(lifted.statusCode).toBe(204);
  });

  it('a version’s file that changed during pre-heat ends file_changed and sends no start', async () => {
    const { id, sim } = await farm.addPrinter('Sylvester');
    const runId = await farm.t.printStarts.start(request(id));
    await until('a bed target', () => (view(id).snapshot.heaters[0]?.target ?? 0) > 0);
    sim.files.put('Wand handles x4.gcode', new Uint8Array(3));
    sim.heatUp();
    await runState(runId, 'ended');
    expect(await reasonOf(runId)).toBe('file_changed');
    expect(sim.printStarts).toEqual([]);
  });

  it('a cancel that came too late says so', async () => {
    const { id, sim } = await farm.addPrinter('Garfield');
    sim.delay('printer.print.start', 150);
    const runId = await farm.t.printStarts.start(request(id));
    const starting = readsStarting(runId);
    await heatUp(sim, id);
    const stale = await starting;
    const read = vi.spyOn(farm.t.runs, 'get');
    read.mockResolvedValueOnce({ ...stale, state: 'preheating' });
    await expect(farm.t.printStarts.cancel(runId, whiskers)).rejects.toMatchObject({
      code: 'too_late',
    });
    read.mockRestore();
    await runState(runId, 'printing');
  });

  describe('in the step to starting', () => {
    /** Runs `act` once, inside the step: the run reads `starting` and the step is not over. */
    function whileStepping(runId: string, act: (run: PrintRun) => void): void {
      let done = false;
      farm.t.hooks.runChanged.tapPromise(`step of ${runId}`, async (change) => {
        if (change.runId !== runId || done) return;
        const run = await farm.t.runs.get(runId);
        if (run?.state !== 'starting') return;
        done = true;
        act(run);
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    }

    it('a cancel that read the run a moment before is too late', async () => {
      const { id, sim } = await farm.addPrinter('Nermal');
      const runId = await farm.t.printStarts.start(request(id));
      let cancelling: Promise<void> | undefined;
      whileStepping(runId, (run) => {
        const read = vi.spyOn(farm.t.runs, 'get');
        read.mockResolvedValueOnce({ ...run, state: 'preheating' });
        cancelling = farm.t.printStarts.cancel(runId, whiskers);
        cancelling.catch(() => undefined);
        read.mockRestore();
      });
      await heatUp(sim, id);
      await until('the cancel', () => cancelling !== undefined);
      await expect(cancelling).rejects.toMatchObject({ code: 'too_late' });
      await runState(runId, 'printing');
      expect(sim.printStarts).toEqual(['Wand handles x4.gcode']);
    });

    it('a start that fails after a cancel that came too late ends as the failure it was', async () => {
      const { id, sim } = await farm.addPrinter('Heathcliff');
      sim.failNextPrintStart('refuse');
      const runId = await farm.t.printStarts.start(request(id));
      let cancelling: Promise<void> | undefined;
      whileStepping(runId, (run) => {
        const read = vi.spyOn(farm.t.runs, 'get');
        read.mockResolvedValueOnce({ ...run, state: 'preheating' });
        cancelling = farm.t.printStarts.cancel(runId, whiskers);
        cancelling.catch(() => undefined);
        read.mockRestore();
      });
      await heatUp(sim, id);
      await until('the cancel', () => cancelling !== undefined);
      await expect(cancelling).rejects.toMatchObject({ code: 'too_late' });
      await runState(runId, 'ended');
      expect((await farm.t.runs.get(runId))?.outcome).toBe('error');
      await until('the notification', async () => (await notifications(id)).length === 1);
    });

    it('an emergency stop still holds the print back', async () => {
      const { id, sim } = await farm.addPrinter('Arlene');
      const runId = await farm.t.printStarts.start(request(id));
      let stopping: Promise<void> | undefined;
      whileStepping(runId, () => {
        stopping = farm.t.printStarts.emergencyStop(id, whiskers);
      });
      await heatUp(sim, id);
      await until('the stop', () => stopping !== undefined);
      await stopping;
      // The stop answers first, and ends the start after.
      await until('the run to end', async () => (await farm.t.runs.get(runId))?.state === 'ended');
      expect(sim.printStarts).toEqual([]);
      expect(await farm.t.runs.get(runId)).toMatchObject({ outcome: 'cancelled' });
    });
  });

  describe('a one-off upload', () => {
    it('goes to the one-off folder, heats to its first layer and prints with no version', async () => {
      const { id, sim } = await farm.addPrinter('Tiger one-off');
      const uploadId = await farm.oneOffOf('Keychain cat.gcode');
      const startedAt = farm.t.clock.now().getTime();
      const runId = await farm.t.printStarts.start(
        request(id, { target: { kind: 'upload', uploadId }, via: 'slicer' }),
      );
      await runState(runId, 'preheating');
      expect(sim.files.get('One-off/Keychain cat.gcode')).not.toBeNull();
      // The run reads `preheating` before the target goes out; the printer reports it after.
      await until('a bed target', () => (view(id).snapshot.heaters[0]?.target ?? 0) > 0);
      expect(view(id).snapshot.heaters[0]?.target).toBe(60);
      const { preheatMin } = farm.t.farm.printerSettings(id) ?? {};
      const expected = startedAt + ((preheatMin?.value ?? 0) * 60 + 8045) * 1000;
      expect(view(id).endsAt?.getTime()).toBeGreaterThanOrEqual(expected);
      await heatUp(sim, id);
      await runState(runId, 'printing');
      expect(sim.printStarts).toEqual(['One-off/Keychain cat.gcode']);
      expect(await farm.t.runs.get(runId)).toMatchObject({
        versionId: null,
        uploadId,
        source: 'manager',
        startedBy: whiskers,
        path: 'One-off/Keychain cat.gcode',
        yields: {},
        allocation: [],
      });
      const stored = await farm.t.database.db
        .selectFrom('print_runs')
        .select('started_via')
        .where('id', '=', runId)
        .executeTakeFirstOrThrow();
      expect(stored.started_via).toBe('slicer');
    });

    it('a discarded upload starts nothing', async () => {
      const { id, sim } = await farm.addPrinter('Mittens one-off');
      const uploadId = await farm.oneOffOf('Gone cat.gcode');
      await farm.t.uploads.markDiscarded(uploadId, null);
      await expect(
        farm.t.printStarts.start(request(id, { target: { kind: 'upload', uploadId } })),
      ).rejects.toMatchObject({ code: 'not_found' });
      expect(sim.files.uploads).toEqual([]);
      expect(await farm.t.runs.open(id)).toBeNull();
    });
  });

  it('a one-off file on Luna starts without an upload and its run has no version', async () => {
    const { id, sim } = await farm.addPrinter('Luna 2');
    sim.files.put('calibration-cube.gcode', new Uint8Array(8), 1_793_100_500);
    const [entry] = await (farm.t.farm.adapter(id)?.gcodeDirectory?.('') ?? Promise.resolve([]));
    const runId = await farm.t.printStarts.start(
      request(id, {
        target: {
          kind: 'file',
          path: 'calibration-cube.gcode',
          sizeBytes: 8,
          modifiedAt: entry?.modifiedAt ?? new Date(0),
          bedTempC: 60,
        },
      }),
    );
    await heatUp(sim, id);
    await runState(runId, 'printing');
    expect(sim.files.uploads).toEqual([]);
    expect(await farm.t.runs.get(runId)).toMatchObject({
      versionId: null,
      path: 'calibration-cube.gcode',
      yields: {},
      allocation: [],
    });
  });

  it('a one-off file that changed since it was listed ends file_changed and sends no start', async () => {
    const { id, sim } = await farm.addPrinter('Luna 3');
    sim.files.put('calibration-cube.gcode', new Uint8Array(9));
    const runId = await farm.t.printStarts.start(
      request(id, {
        target: {
          kind: 'file',
          path: 'calibration-cube.gcode',
          sizeBytes: 8,
          modifiedAt: new Date(0),
          bedTempC: null,
        },
      }),
    );
    await runState(runId, 'ended');
    expect(await reasonOf(runId)).toBe('file_changed');
    expect(sim.printStarts).toEqual([]);
  });

  it('a one-off file without a bed temperature skips the farm’s pre-heat', async () => {
    const { id, sim } = await farm.addPrinter('Luna 4');
    sim.files.put('calibration-cube.gcode', new Uint8Array(8));
    const [entry] = await (farm.t.farm.adapter(id)?.gcodeDirectory?.('') ?? Promise.resolve([]));
    const runId = await farm.t.printStarts.start(
      request(id, {
        target: {
          kind: 'file',
          path: 'calibration-cube.gcode',
          sizeBytes: 8,
          modifiedAt: entry?.modifiedAt ?? new Date(0),
          bedTempC: null,
        },
      }),
    );
    await runState(runId, 'printing');
    expect(sim.sentScripts).toEqual([]);
  });

  it('over stray heat, a file without a bed temperature starts and the target stays', async () => {
    const { id, sim } = await farm.addPrinter('Luna 5');
    sim.setStatus({ heater_bed: { target: 70 } });
    await until('the heat', () => view(id).state === 'heating');
    sim.files.put('calibration-cube.gcode', new Uint8Array(8));
    const [entry] = await (farm.t.farm.adapter(id)?.gcodeDirectory?.('') ?? Promise.resolve([]));
    const runId = await farm.t.printStarts.start(
      request(id, {
        target: {
          kind: 'file',
          path: 'calibration-cube.gcode',
          sizeBytes: 8,
          modifiedAt: entry?.modifiedAt ?? new Date(0),
          bedTempC: null,
        },
        overHeat: { by: 'whiskers' },
      }),
    );
    await runState(runId, 'printing');
    expect(sim.sentScripts).toEqual([]);
    expect(view(id).snapshot.heaters[0]?.target).toBe(70);
  });
});
