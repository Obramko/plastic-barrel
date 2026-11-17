import type { PrinterView, SchedulerPlate } from '@plastic-barrel/core';
import type { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { type PrintFarm, printFarm, until } from './print-test-support.ts';

// A cancel or pause that Klipper queues behind a long command, such as the bed mesh of a start
// macro, must never keep the emergency stop or a restart from the printer (F188).

/** How long a cancel or pause waits for Klipper before it answers that it waits. */
const ANSWER_MS = 5_000;

let farm: PrintFarm;
let plate: SchedulerPlate;
let whiskers: string;
let operator: string;

const view = (id: string): PrinterView => {
  const found = farm.t.farm.view(id);
  if (found === null) throw new Error('No printer');
  return found;
};

function post(url: string, payload?: Record<string, unknown>) {
  return farm.t.app.inject({
    method: 'POST',
    url,
    cookies: { pb_session: operator },
    ...(payload === undefined ? {} : { payload }),
  });
}

const sent = (sim: MoonrakerSim, method: string) =>
  sim.received.filter((request) => request.method === method).length;

/** A print the farm started, past its start: the start no longer holds the printer. */
async function printing(printerId: string, sim: MoonrakerSim): Promise<string> {
  const runId = await farm.t.printStarts.start({
    printerId,
    target: { kind: 'version', versionId: plate.versionId, lines: [] },
    slots: [{ slot: 0, spoolId: null, filamentId: null, manual: null }],
    by: whiskers,
    overrideBlock: false,
    power: 'wait',
  });
  await until('a bed target', () => (view(printerId).snapshot.heaters[0]?.target ?? 0) > 0);
  sim.tick(1000);
  await until('the print', async () => (await farm.t.runs.get(runId))?.state === 'printing');
  await until('the start to let go', () => !farm.t.printStarts.holds(printerId));
  return runId;
}

/** Cancels the print while Klipper runs a long command; resolves once the cancel is at the printer. */
async function cancelBehindMesh(id: string, sim: MoonrakerSim) {
  sim.beginLongCommand('BED_MESH_CALIBRATE');
  // Wrapped, or awaiting this would await the cancel's answer itself.
  const cancel = Promise.resolve(post(`/api/printers/${id}/cancel-print`));
  await until('the cancel at the printer', () => sent(sim, 'printer.print.cancel') === 1);
  return { cancel };
}

async function logged(id: string) {
  return (await farm.t.printerLog.list(id, { limit: 20 })).map((entry) => ({
    condition: entry.condition,
    failed: entry.failed,
  }));
}

beforeAll(async () => {
  farm = await printFarm({ printWriteHosts: ['127.0.0.1'] });
  whiskers = (await farm.t.createUser('whiskers', 'purr-purr', ['admin'])).id;
  await farm.t.createUser('mittens', 'mew-mew-mew', ['operator']);
  operator = await farm.t.login('mittens', 'mew-mew-mew');
  plate = await farm.plateOf('Wand handles x4');
}, 30_000);

afterAll(async () => {
  await farm?.close();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('a cancel queued behind a long command', { timeout: 30_000 }, () => {
  it('the live sequence: cancel, emergency stop, firmware restart within 30 s', async () => {
    const { id, sim } = await farm.addPrinter('Luna');
    const runId = await printing(id, sim);
    const began = Date.now();

    const { cancel } = await cancelBehindMesh(id, sim);

    // The stop goes out and answers at once, while the cancel still waits for Klipper.
    const stopping = Date.now();
    const stop = await post(`/api/printers/${id}/emergency-stop`);
    expect(stop.statusCode).toBe(204);
    expect(Date.now() - stopping).toBeLessThan(2000);
    expect(sent(sim, 'printer.emergency_stop')).toBe(1);

    // The cancel lets go of the printer: the stop took over.
    const cancelled = await cancel;
    expect(cancelled.statusCode).toBe(502);
    expect(cancelled.json()).toMatchObject({ code: 'command_failed' });
    expect(cancelled.json().error).toMatch(/emergency stop/i);

    // What the stop cut off ends after its answer.
    await until('the run to end', async () => (await farm.t.runs.get(runId))?.state === 'ended');
    expect(await farm.t.runs.get(runId)).toMatchObject({
      outcome: 'error',
      reason: 'emergency_stop',
    });
    expect(view(id).needsCheck).toEqual({ reason: 'emergency_stop' });

    await until('the shutdown', () => view(id).snapshot.klippy === 'shutdown');
    const restart = await post(`/api/printers/${id}/restart`, { kind: 'firmware' });
    expect(restart.statusCode).toBe(204);
    expect(sent(sim, 'printer.firmware_restart')).toBe(1);
    expect(Date.now() - began).toBeLessThan(30_000);

    sim.tick(7);
    await until('Klipper back', () => view(id).snapshot.klippy === 'ready');
    expect(await logged(id)).toEqual(
      expect.arrayContaining([
        { condition: 'print_cancelled', failed: true },
        { condition: 'emergency_stop', failed: false },
        { condition: 'firmware_restart', failed: false },
      ]),
    );
  });

  it('a restart without a stop takes the printer from the waiting cancel', async () => {
    const { id, sim } = await farm.addPrinter('Pumpkin');
    await printing(id, sim);
    const { cancel } = await cancelBehindMesh(id, sim);
    await farm.t.lightSchedule.advance(ANSWER_MS);
    expect((await cancel).statusCode).toBe(202);

    const restart = await post(`/api/printers/${id}/restart`, {
      kind: 'firmware',
      interrupt: true,
    });

    expect(restart.statusCode).toBe(204);
    expect(sent(sim, 'printer.firmware_restart')).toBe(1);
    await until('the cancel to let go', () => !farm.t.printStarts.holds(id));
    expect(view(id).queuedAction ?? null).toBeNull();
  });

  it('answers that it waits, shows it, and goes once the command ends', async () => {
    const { id, sim } = await farm.addPrinter('Ginger');
    const runId = await printing(id, sim);

    const { cancel } = await cancelBehindMesh(id, sim);
    await farm.t.lightSchedule.advance(ANSWER_MS);

    const answer = await cancel;
    expect(answer.statusCode).toBe(202);
    expect(answer.json()).toMatchObject({ code: 'waiting_for_klipper' });
    expect(view(id).queuedAction).toMatchObject({ action: 'cancel' });

    // Anything else a person sends meanwhile says why it cannot go.
    const pause = await post(`/api/printers/${id}/pause`);
    expect(pause.statusCode).toBe(409);
    expect(pause.json()).toMatchObject({ code: 'action_waiting' });

    sim.finishLongCommand();
    await until('the cancel to go', () => (view(id).queuedAction ?? null) === null);
    await until('the run to end', async () => (await farm.t.runs.get(runId))?.state === 'ended');
    expect((await farm.t.runs.get(runId))?.outcome).toBe('cancelled');
    expect(await logged(id)).toContainEqual({ condition: 'print_cancelled', failed: false });
    expect(farm.t.printStarts.holds(id)).toBe(false);
  });
});

describe('a server that stops', { timeout: 30_000 }, () => {
  it('does not wait for a cancel queued in Klipper', async () => {
    const { id, sim } = await farm.addPrinter('Oscar');
    await printing(id, sim);
    const { cancel } = await cancelBehindMesh(id, sim);
    await farm.t.lightSchedule.advance(ANSWER_MS);
    expect((await cancel).statusCode).toBe(202);

    await farm.t.printStarts.stop();

    expect(farm.t.printStarts.holds(id)).toBe(false);
  });
});

describe('the emergency stop', { timeout: 30_000 }, () => {
  it('answers once the printer took it, before the farm writes down what it cut off', async () => {
    const { id, sim } = await farm.addPrinter('Smokey');
    const runId = await printing(id, sim);
    let write = () => {};
    vi.spyOn(farm.t.printerLog, 'addEvent').mockReturnValue(
      new Promise((resolve) => {
        write = () => resolve('written');
      }),
    );

    const stop = await post(`/api/printers/${id}/emergency-stop`);

    expect(stop.statusCode).toBe(204);
    write();
    await until('the run to end', async () => (await farm.t.runs.get(runId))?.state === 'ended');
  });
});

describe('a firmware restart of a Klipper that runs', { timeout: 30_000 }, () => {
  it('needs the person to say it may end what the printer does', async () => {
    const { id, sim } = await farm.addPrinter('Misty');
    await printing(id, sim);

    const refused = await post(`/api/printers/${id}/restart`, { kind: 'firmware' });

    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ code: 'not_shut_down' });
    expect(sent(sim, 'printer.firmware_restart')).toBe(0);
  });

  it('ends the print as an error, and the printer needs a check', async () => {
    const { id, sim } = await farm.addPrinter('Tiger');
    const runId = await printing(id, sim);

    const restart = await post(`/api/printers/${id}/restart`, {
      kind: 'firmware',
      interrupt: true,
    });

    expect(restart.statusCode).toBe(204);
    expect(sent(sim, 'printer.firmware_restart')).toBe(1);
    await until('the run to end', async () => (await farm.t.runs.get(runId))?.state === 'ended');
    expect(await farm.t.runs.get(runId)).toMatchObject({
      outcome: 'error',
      reason: 'firmware_restart',
    });
    expect(view(id).needsCheck).toEqual({ reason: 'print_failed' });
  });

  it('works on a Klipper stuck in startup', async () => {
    const { id, sim } = await farm.addPrinter('Simba');
    // Klipper went away and came back only as far as startup, where it stays.
    sim.setKlippy('disconnected');
    sim.setKlippy('startup');
    await until('startup', () => view(id).snapshot.klippy === 'startup');

    const restart = await post(`/api/printers/${id}/restart`, {
      kind: 'firmware',
      interrupt: true,
    });

    expect(restart.statusCode).toBe(204);
    expect(sent(sim, 'printer.firmware_restart')).toBe(1);
  });

  it('a Klipper restart stays for a Klipper in shutdown or error', async () => {
    const { id, sim } = await farm.addPrinter('Nala');

    const refused = await post(`/api/printers/${id}/restart`, { kind: 'klipper', interrupt: true });

    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ code: 'not_shut_down' });
    expect(sent(sim, 'printer.restart')).toBe(0);
  });
});
