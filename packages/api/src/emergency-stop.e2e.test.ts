import type { PrinterView, SchedulerPlate } from '@plastic-barrel/core';
import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { type PrintFarm, printFarm, until } from './print-test-support.ts';

let farm: PrintFarm;
let plate: SchedulerPlate;
let whiskers: string;
let operator: string;
let viewer: string;

const view = (id: string): PrinterView => {
  const found = farm.t.farm.view(id);
  if (found === null) throw new Error('No printer');
  return found;
};

function press(printerId: string, session = operator) {
  return farm.t.app.inject({
    method: 'POST',
    url: `/api/printers/${printerId}/emergency-stop`,
    cookies: { pb_session: session },
  });
}

function start(printerId: string) {
  return farm.t.printStarts.start({
    printerId,
    target: { kind: 'version', versionId: plate.versionId },
    slots: [{ slot: 0, spoolId: null, filamentId: null, manual: null }],
    by: whiskers,
    overrideBlock: false,
    power: 'wait',
  });
}

async function runState(runId: string, state: string): Promise<void> {
  await until(`the run to reach ${state}`, async () => {
    return (await farm.t.runs.get(runId))?.state === state;
  });
}

async function printing(printerId: string, sim: MoonrakerSim): Promise<string> {
  const runId = await start(printerId);
  await until('a bed target', () => (view(printerId).snapshot.heaters[0]?.target ?? 0) > 0);
  sim.tick(1000);
  await runState(runId, 'printing');
  return runId;
}

/** How many good parts a run settled with: none while it waits or when it delivered nothing. */
async function landedBy(runId: string): Promise<number> {
  const run = await farm.t.runs.get(runId);
  if (run === null || run.settledAt === null || run.outcome !== 'complete') return 0;
  return Object.values(run.yields).reduce((total, count) => total + count, 0);
}

/** Waits until the stop has written down what it cut off, after its answer: it lets go then. */
async function settled(printerId: string): Promise<void> {
  await until('the stop to finish', () => !farm.t.printStarts.holds(printerId));
}

const stopped = (sim: MoonrakerSim) =>
  sim.received.filter(({ method }) => method === 'printer.emergency_stop').length;

beforeAll(async () => {
  farm = await printFarm({ printWriteHosts: ['127.0.0.1'] });
  whiskers = (await farm.t.createUser('whiskers', 'purr-purr', ['admin'])).id;
  await farm.t.createUser('mittens', 'mew-mew-mew', ['operator']);
  await farm.t.createUser('tom', 'meow-meow-meow', ['viewer']);
  operator = await farm.t.login('mittens', 'mew-mew-mew');
  viewer = await farm.t.login('tom', 'meow-meow-meow');
  plate = await farm.plateOf('Wand handles x4');
});

afterAll(async () => {
  await farm?.close();
});

afterEach(() => {
  vi.restoreAllMocks();
});

// Each test heats and starts a print on its own simulator, which takes a while on a busy machine.
describe('POST /api/printers/:id/emergency-stop', { timeout: 20_000 }, () => {
  it('stops a print: the run ends in error without parts, and the printer needs a check', async () => {
    const { id, sim } = await farm.addPrinter('Luna');
    const runId = await printing(id, sim);

    const answer = await press(id);

    expect(answer.statusCode).toBe(204);
    expect(stopped(sim)).toBe(1);
    await settled(id);
    expect(await farm.t.runs.get(runId)).toMatchObject({
      state: 'ended',
      outcome: 'error',
      reason: 'emergency_stop',
    });
    expect(view(id).needsCheck).toEqual({ reason: 'emergency_stop' });
    await until('the shutdown', () => view(id).snapshot.klippy === 'shutdown');
    // The clear token covers a failed run: it waits for the plate to be cleared and no part lands.
    const waiting = await farm.t.runs.unsettled(id);
    expect(waiting.map((run) => run.id)).toEqual([runId]);
    expect(waiting[0]).toMatchObject({ outcome: 'error', settledAt: null });
    expect(await landedBy(runId)).toBe(0);

    // Klipper restarts with the print gone (an abort), so the plate holds what was printed so far.
    sim.setKlippy('ready');
    await until('the plate to wait', () => view(id).state === 'awaiting_clear');

    const cleared = await farm.t.app.inject({
      method: 'POST',
      url: '/api/printers/plate-cleared',
      cookies: { pb_session: operator },
      payload: { printers: [{ id, runId }] },
    });
    expect(cleared.statusCode).toBe(200);
    // The clear settles the failed run with nothing, and the check the printer waits for stays.
    expect(await farm.t.runs.unsettled(id)).toEqual([]);
    expect((await farm.t.runs.get(runId))?.settledAt).not.toBeNull();
    expect(await landedBy(runId)).toBe(0);
    expect(view(id).needsCheck).toEqual({ reason: 'emergency_stop' });
  });

  it('records who pressed it in the printer log', async () => {
    const { id } = await farm.addPrinter('Pumpkin');
    await press(id);
    await settled(id);
    const entries = await farm.t.printerLog.list(id, { limit: 10 });
    expect(entries).toContainEqual(
      expect.objectContaining({ condition: 'emergency_stop', subject: 'mittens' }),
    );
  });

  it('nothing starts on the printer until a person checks it', async () => {
    const { id, sim } = await farm.addPrinter('Ginger');
    await press(id);
    await until('the shutdown', () => view(id).snapshot.klippy === 'shutdown');
    sim.setKlippy('ready');
    await until('Klipper back', () => view(id).snapshot.klippy === 'ready');
    expect(view(id).needsCheck).toEqual({ reason: 'emergency_stop' });
  });

  it('stops a printer in the middle of nothing too', async () => {
    const { id, sim } = await farm.addPrinter('Smokey');
    expect((await press(id)).statusCode).toBe(204);
    expect(stopped(sim)).toBe(1);
  });

  it('a printer out of service keeps to its own check', async () => {
    const { id } = await farm.addPrinter('Shadow');
    await farm.t.farm.setMode(id, 'out_of_service');
    expect((await press(id)).statusCode).toBe(204);
    expect(view(id).needsCheck).toBeNull();
  });

  it('needs printers.operate', async () => {
    const { id, sim } = await farm.addPrinter('Misty');
    const answer = await press(id, viewer);
    expect(answer.statusCode).toBe(403);
    expect(stopped(sim)).toBe(0);
  });

  it('an unknown printer is 404', async () => {
    const answer = await press('00000000-0000-4000-8000-000000000000');
    expect(answer.statusCode).toBe(404);
    expect(answer.json().code).toBe('printer_not_found');
  });

  it('refuses an offline printer with `offline`', async () => {
    const { id, sim } = await farm.addPrinter('Tiger');
    sim.setKlippy('disconnected');
    await until('Klipper gone', () => view(id).snapshot.klippy === 'disconnected');
    const answer = await press(id);
    expect(answer.statusCode).toBe(409);
    expect(answer.json().code).toBe('offline');
    expect(stopped(sim)).toBe(0);
  });

  it('refuses a printer already shut down with `already_shut_down`', async () => {
    const { id, sim } = await farm.addPrinter('Simba');
    sim.setKlippy('shutdown', 'Heater extruder not heating at expected rate');
    await until('the shutdown', () => view(id).snapshot.klippy === 'shutdown');
    const answer = await press(id);
    expect(answer.statusCode).toBe(409);
    expect(answer.json().code).toBe('already_shut_down');
    expect(stopped(sim)).toBe(0);
  });

  it('answers 204 once the printer took it, even when the log cannot be written', async () => {
    const { id, sim } = await farm.addPrinter('Rusty');
    const runId = await printing(id, sim);
    vi.spyOn(farm.t.printerLog, 'addEvent').mockRejectedValue(new Error('The disk is full'));

    expect((await press(id)).statusCode).toBe(204);

    await settled(id);
    expect((await farm.t.runs.get(runId))?.reason).toBe('emergency_stop');
  });

  it('says so when the printer does not take it and leaves the run alone', async () => {
    const { id, sim } = await farm.addPrinter('Nala');
    const runId = await printing(id, sim);
    sim.fail('printer.emergency_stop', 'Klippy Disconnected');
    const answer = await press(id);
    expect(answer.statusCode).toBe(502);
    expect(answer.json().code).toBe('emergency_stop_failed');
    expect((await farm.t.runs.get(runId))?.state).toBe('printing');
    expect(view(id).needsCheck).toBeNull();
  });
});

describe('a start under way', { timeout: 20_000 }, () => {
  it('in pre-heat is cancelled with the reason, and nothing is sent after the stop', async () => {
    const { id, sim } = await farm.addPrinter('Bella');
    const runId = await start(id);
    await until('a bed target', () => (view(id).snapshot.heaters[0]?.target ?? 0) > 0);

    expect((await press(id)).statusCode).toBe(204);

    await settled(id);
    expect(await farm.t.runs.get(runId)).toMatchObject({
      state: 'ended',
      outcome: 'cancelled',
      reason: 'emergency_stop',
    });
    sim.tick(1000);
    expect(sim.printStarts).toEqual([]);
  });

  it('gives back its power slot', async () => {
    const location = await farm.t.locations.default();
    const source = await farm.t.powerSources.create({
      locationId: location.id,
      name: 'One socket',
      capacity: 1,
    });
    await farm.t.farm.announcePowerChanged(source.id);
    const { id } = await farm.addPrinter('Oscar', { powerSourceId: source.id });
    const freed: string[] = [];
    farm.t.hooks.powerFreed.tapPromise('emergency-stop-test', async ({ sourceId }) => {
      freed.push(sourceId);
    });
    await start(id);
    await until('a bed target', () => (view(id).snapshot.heaters[0]?.target ?? 0) > 0);

    await press(id);

    await until('the slot back', () => freed.includes(source.id));
  });

  it('waiting for the printer to report the print is cancelled without waiting for the news', async () => {
    const { id, sim } = await farm.addPrinter('Felix');
    const adapter = farm.t.farm.adapter(id);
    if (adapter?.startPrint === undefined || adapter.emergencyStop === undefined) {
      throw new Error('No adapter');
    }
    // The printer took the print and never reports it, and no news of the stop comes back.
    vi.spyOn(adapter, 'startPrint').mockResolvedValue();
    vi.spyOn(adapter, 'emergencyStop').mockResolvedValue();
    const runId = await start(id);
    await until('a bed target', () => (view(id).snapshot.heaters[0]?.target ?? 0) > 0);
    sim.tick(1000);
    await runState(runId, 'starting');

    expect((await press(id)).statusCode).toBe(204);

    await settled(id);
    expect(await farm.t.runs.get(runId)).toMatchObject({
      state: 'ended',
      outcome: 'cancelled',
      reason: 'emergency_stop',
    });
  });

  it('a Klipper that shuts down by itself while the print is awaited ends the start', async () => {
    const { id, sim } = await farm.addPrinter('Sooty');
    const adapter = farm.t.farm.adapter(id);
    if (adapter?.startPrint === undefined) throw new Error('No adapter');
    vi.spyOn(adapter, 'startPrint').mockResolvedValue();
    const runId = await start(id);
    await until('a bed target', () => (view(id).snapshot.heaters[0]?.target ?? 0) > 0);
    sim.tick(1000);
    await runState(runId, 'starting');

    sim.setKlippy('shutdown', 'Heater extruder not heating at expected rate');

    await runState(runId, 'ended');
    expect(await farm.t.runs.get(runId)).toMatchObject({
      outcome: 'error',
      reason: 'Wand handles x4.gcode did not start: Klipper shut down',
    });
  });

  it('a new start waits until the stop has ended what it cut off', async () => {
    const { id, sim } = await farm.addPrinter('Pepper');
    const runId = await printing(id, sim);
    const adapter = farm.t.farm.adapter(id);
    if (adapter?.emergencyStop === undefined) throw new Error('No adapter');
    let answer = () => {};
    vi.spyOn(adapter, 'emergencyStop').mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const pressed = press(id);
    await until(
      'the stop to go out',
      () => vi.mocked(adapter.emergencyStop)?.mock.calls.length === 1,
    );

    await expect(start(id)).rejects.toMatchObject({ code: 'stop_in_progress' });

    answer();
    expect((await pressed).statusCode).toBe(204);
    await settled(id);
    expect((await farm.t.runs.get(runId))?.reason).toBe('emergency_stop');
  });

  it('an unclear run ends in error, since it cannot be printing any more', {
    timeout: 20_000,
  }, async () => {
    const { id, sim } = await farm.addPrinter('Salem');
    sim.failNextPrintStart('silent');
    const runId = await start(id);
    await until('a bed target', () => (view(id).snapshot.heaters[0]?.target ?? 0) > 0);
    sim.tick(1000);
    await runState(runId, 'unclear');

    expect((await press(id)).statusCode).toBe(204);

    await settled(id);
    expect(await farm.t.runs.get(runId)).toMatchObject({
      state: 'ended',
      outcome: 'error',
      reason: 'emergency_stop',
    });
  });
});

describe('a server limited by PB_PRINT_WRITE_HOSTS', () => {
  it('refuses a printer elsewhere with `print_writes_off`', async () => {
    const sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
    farm.sims.push(sim);
    const { id } = await farm.t.printers.create({
      name: 'Elsewhere',
      adapter: 'moonraker',
      baseUrl: sim.url.replace('127.0.0.1', 'localhost'),
      apiKey: 'cat-key',
    });
    await farm.t.farm.reload(id);
    await until('Elsewhere ready', () => view(id).snapshot.klippy === 'ready');

    const answer = await press(id);

    expect(answer.statusCode).toBe(409);
    expect(answer.json().code).toBe('print_writes_off');
    expect(stopped(sim)).toBe(0);
  });
});
