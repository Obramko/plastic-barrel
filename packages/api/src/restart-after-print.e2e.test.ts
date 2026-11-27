import type { PrinterView } from '@plastic-barrel/core';
import type { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type PrintFarm, printFarm, until } from './print-test-support.ts';

let farm: PrintFarm;
let operator: string;
let viewer: string;

const FILE = 'cat-wand-handle.gcode';

const view = (id: string): PrinterView => {
  const found = farm.t.farm.view(id);
  if (found === null) throw new Error('No printer');
  return found;
};

function arm(printerId: string, kind: string, session = operator) {
  return farm.t.app.inject({
    method: 'PUT',
    url: `/api/printers/${printerId}/restart-after-print`,
    cookies: { pb_session: session },
    payload: { kind },
  });
}

function disarm(printerId: string, session = operator) {
  return farm.t.app.inject({
    method: 'DELETE',
    url: `/api/printers/${printerId}/restart-after-print`,
    cookies: { pb_session: session },
  });
}

const restarts = (sim: MoonrakerSim) =>
  sim.received
    .map(({ method }) => method)
    .filter((method) => method === 'printer.restart' || method === 'printer.firmware_restart');

async function printing(name: string): Promise<{ id: string; sim: MoonrakerSim }> {
  const printer = await farm.addPrinter(name);
  printer.sim.files.put(FILE, new Uint8Array(1));
  printer.sim.startPrint(FILE);
  await until('the print', () => view(printer.id).snapshot.job.state === 'printing');
  return printer;
}

const conditions = async (id: string) =>
  (await farm.t.printerLog.list(id, { limit: 20 })).map(({ condition }) => condition);

beforeAll(async () => {
  farm = await printFarm({ printWriteHosts: ['127.0.0.1'] });
  await farm.t.createUser('mittens', 'mew-mew-mew', ['operator']);
  await farm.t.createUser('tom', 'meow-meow-meow', ['viewer']);
  operator = await farm.t.login('mittens', 'mew-mew-mew');
  viewer = await farm.t.login('tom', 'meow-meow-meow');
}, 30_000);

afterAll(async () => {
  await farm?.close();
});

describe('PUT /api/printers/:id/restart-after-print', { timeout: 20_000 }, () => {
  it('waits for the print to end, then restarts the firmware and logs it', async () => {
    const { id, sim } = await printing('Tiger');

    const answer = await arm(id, 'firmware');

    expect(answer.statusCode).toBe(200);
    expect(answer.json()).toEqual({ restarted: false });
    expect(view(id).restartAfterPrint).toMatchObject({ kind: 'firmware', name: 'mittens' });
    expect(restarts(sim)).toEqual([]);
    expect(await conditions(id)).toContain('restart_armed');

    sim.finishPrint('complete');

    await until('the restart', () => restarts(sim).length > 0);
    expect(restarts(sim)).toEqual(['printer.firmware_restart']);
    await until('the arm to go', () => view(id).restartAfterPrint === null);
    await until('the entry', async () => (await conditions(id)).includes('restart_after_print'));
    const entry = (await farm.t.printerLog.list(id, { limit: 20 })).find(
      ({ condition }) => condition === 'restart_after_print',
    );
    expect(entry).toMatchObject({ subject: 'mittens', message: 'firmware', failed: false });
    sim.tick(7);
    await until('Klipper back', () => view(id).snapshot.klippy === 'ready');
    expect(view(id).needsCheck).toBeNull();
  });

  it('holds every start while it waits', async () => {
    const { id, sim } = await printing('Pumpkin');
    await arm(id, 'klipper');
    sim.pausePrint();
    await until('the pause', () => view(id).snapshot.job.state === 'paused');
    expect(restarts(sim)).toEqual([]);
    expect(view(id).restartAfterPrint).not.toBeNull();
    await expect(
      farm.t.printStarts.start({
        printerId: id,
        target: { kind: 'file', path: FILE, sizeBytes: 1, modifiedAt: new Date(0), bedTempC: null },
        slots: [],
        by: 'mittens',
        overrideBlock: false,
        power: 'wait',
      }),
    ).rejects.toMatchObject({ code: 'restart_waiting' });
    sim.finishPrint('cancelled');
    await until('the restart', () => restarts(sim).length > 0);
    expect(restarts(sim)).toEqual(['printer.restart']);
  });

  it('restarts a free printer at once', async () => {
    const { id, sim } = await farm.addPrinter('Ginger');

    const answer = await arm(id, 'klipper');

    expect(answer.statusCode).toBe(200);
    expect(answer.json()).toEqual({ restarted: true });
    expect(restarts(sim)).toEqual(['printer.restart']);
    expect(view(id).restartAfterPrint).toBeNull();
    const entries = await farm.t.printerLog.list(id, { limit: 10 });
    expect(entries).toContainEqual(
      expect.objectContaining({ condition: 'klipper_restart', subject: 'mittens' }),
    );
  });

  it('a second press replaces the kind', async () => {
    const { id } = await printing('Smokey');
    await arm(id, 'klipper');
    await arm(id, 'firmware');
    expect(view(id).restartAfterPrint).toMatchObject({ kind: 'firmware' });
  });

  it('is taken back with DELETE, and the print then ends with no restart', async () => {
    const { id, sim } = await printing('Misty');
    await arm(id, 'firmware');

    const answer = await disarm(id);

    expect(answer.statusCode).toBe(204);
    expect(view(id).restartAfterPrint).toBeNull();
    expect(await conditions(id)).toContain('restart_disarmed');
    sim.finishPrint('complete');
    await until('the end', () => view(id).snapshot.job.state === 'complete');
    sim.tick(1);
    expect(restarts(sim)).toEqual([]);
    expect((await disarm(id)).statusCode).toBe(204);
  });

  it('says when the printer does not take it, and holds starts no longer', async () => {
    const { id, sim } = await printing('Nala');
    await arm(id, 'firmware');
    sim.fail('printer.firmware_restart', 'Klipper said no');
    sim.finishPrint('complete');
    await until('the arm to go', () => view(id).restartAfterPrint === null);
    await until('the entry', async () => (await conditions(id)).includes('restart_after_print'));
    const entry = (await farm.t.printerLog.list(id, { limit: 20 })).find(
      ({ condition }) => condition === 'restart_after_print',
    );
    expect(entry).toMatchObject({ failed: true, message: 'firmware' });
  });

  it('needs printers.operate', async () => {
    const { id, sim } = await printing('Simba');
    expect((await arm(id, 'firmware', viewer)).statusCode).toBe(403);
    expect((await disarm(id, viewer)).statusCode).toBe(403);
    expect(view(id).restartAfterPrint).toBeNull();
    expect(restarts(sim)).toEqual([]);
  });

  it('an unknown printer is 404, and only the two kinds go', async () => {
    const unknown = await arm('00000000-0000-4000-8000-000000000000', 'firmware');
    expect(unknown.statusCode).toBe(404);
    const { id } = await printing('Cleo');
    expect((await arm(id, 'host')).statusCode).toBe(400);
  });
});
