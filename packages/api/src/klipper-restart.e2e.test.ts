import type { PrinterView } from '@plastic-barrel/core';
import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { type PrintFarm, printFarm, until } from './print-test-support.ts';

let farm: PrintFarm;
let operator: string;
let viewer: string;

const view = (id: string): PrinterView => {
  const found = farm.t.farm.view(id);
  if (found === null) throw new Error('No printer');
  return found;
};

function press(printerId: string, kind: string, session = operator) {
  return farm.t.app.inject({
    method: 'POST',
    url: `/api/printers/${printerId}/restart`,
    cookies: { pb_session: session },
    payload: { kind },
  });
}

async function shutDown(id: string): Promise<void> {
  const answer = await farm.t.app.inject({
    method: 'POST',
    url: `/api/printers/${id}/emergency-stop`,
    cookies: { pb_session: operator },
  });
  expect(answer.statusCode).toBe(204);
  await until('the shutdown', () => view(id).snapshot.klippy === 'shutdown');
}

const restarts = (sim: MoonrakerSim) =>
  sim.received
    .map(({ method }) => method)
    .filter((method) => method === 'printer.restart' || method === 'printer.firmware_restart');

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

describe('POST /api/printers/:id/restart', { timeout: 20_000 }, () => {
  it('a firmware restart brings the printer back, and its check stays for a person', async () => {
    const { id, sim } = await farm.addPrinter('Luna');
    await shutDown(id);

    const answer = await press(id, 'firmware');

    expect(answer.statusCode).toBe(204);
    expect(restarts(sim)).toEqual(['printer.firmware_restart']);
    sim.tick(7);
    await until('Klipper back', () => view(id).snapshot.klippy === 'ready');
    expect(view(id).needsCheck).toEqual({ reason: 'emergency_stop' });
  });

  it('a Klipper restart cannot wake boards that shut down: the printer lands in error', async () => {
    const { id, sim } = await farm.addPrinter('Pumpkin');
    await shutDown(id);

    expect((await press(id, 'klipper')).statusCode).toBe(204);

    expect(restarts(sim)).toEqual(['printer.restart']);
    sim.tick(7);
    await until('the error', () => view(id).snapshot.klippy === 'error');
    expect(view(id).needsCheck).toEqual({ reason: 'emergency_stop' });
    expect((await press(id, 'firmware')).statusCode).toBe(204);
    sim.tick(7);
    await until('Klipper back', () => view(id).snapshot.klippy === 'ready');
  });

  it('takes a printer in a Klipper error', async () => {
    const { id, sim } = await farm.addPrinter('Ginger');
    sim.setKlippy('error', 'Option in the wrong section');
    sim.setStatus({ webhooks: { state: 'error', state_message: 'Option in the wrong section' } });
    await until('the error', () => view(id).snapshot.klippy === 'error');
    expect((await press(id, 'klipper')).statusCode).toBe(204);
    sim.tick(7);
    await until('Klipper back', () => view(id).snapshot.klippy === 'ready');
    expect(view(id).needsCheck).toEqual({ reason: 'klipper_error' });
  });

  it.each([
    ['klipper', 'klipper_restart'],
    ['firmware', 'firmware_restart'],
  ])('a %s restart logs who pressed it', async (kind, condition) => {
    const { id } = await farm.addPrinter(`Smokey ${kind}`);
    await shutDown(id);
    await press(id, kind);
    // The entry is written after the answer.
    await until('the restart to finish', () => !farm.t.printStarts.holds(id));
    const entries = await farm.t.printerLog.list(id, { limit: 10 });
    expect(entries).toContainEqual(
      expect.objectContaining({ condition, subject: 'mittens', severity: 'info' }),
    );
  });

  it('refuses a Klipper that runs with `not_shut_down` and sends nothing', async () => {
    const { id, sim } = await farm.addPrinter('Misty');
    const answer = await press(id, 'firmware');
    expect(answer.statusCode).toBe(409);
    expect(answer.json().code).toBe('not_shut_down');
    expect(restarts(sim)).toEqual([]);
  });

  it('refuses a Klipper that is starting with `not_shut_down`', async () => {
    const { id, sim } = await farm.addPrinter('Oliver');
    await shutDown(id);
    await press(id, 'firmware');
    sim.tick(3);
    await until('the startup', () => view(id).snapshot.klippy === 'startup');
    const answer = await press(id, 'firmware');
    expect(answer.statusCode).toBe(409);
    expect(answer.json().code).toBe('not_shut_down');
    expect(restarts(sim)).toEqual(['printer.firmware_restart']);
  });

  it('refuses a printer it cannot reach with `offline`', async () => {
    const { id, sim } = await farm.addPrinter('Tiger');
    sim.setKlippy('disconnected');
    await until('Klipper gone', () => view(id).snapshot.klippy === 'disconnected');
    const answer = await press(id, 'firmware');
    expect(answer.statusCode).toBe(409);
    expect(answer.json().code).toBe('offline');
    expect(restarts(sim)).toEqual([]);
  });

  it('takes the printer from whatever holds it, and halts it (F188)', async () => {
    const { id, sim } = await farm.addPrinter('Bella');
    await shutDown(id);
    await until('the stop to finish', () => !farm.t.printStarts.holds(id));
    // A holder that would wait for ever unless something halts it.
    const held = farm.t.printStarts.withLock(
      id,
      ({ halt }) =>
        new Promise<void>((_, reject) => halt.addEventListener('abort', () => reject(halt.reason))),
    );
    // Watch the holder before the restart halts it, as a real holder's caller does.
    const halted = expect(held).rejects.toThrow('firmware_restart');

    const answer = await press(id, 'firmware');

    expect(answer.statusCode).toBe(204);
    expect(restarts(sim)).toEqual(['printer.firmware_restart']);
    await halted;
  });

  it('says so when the printer does not take it, and logs nothing', async () => {
    const { id, sim } = await farm.addPrinter('Nala');
    await shutDown(id);
    sim.fail('printer.firmware_restart', 'Klipper said no');
    const answer = await press(id, 'firmware');
    expect(answer.statusCode).toBe(502);
    expect(answer.json().code).toBe('restart_failed');
    const entries = await farm.t.printerLog.list(id, { limit: 10 });
    expect(entries.map(({ condition }) => condition)).not.toContain('firmware_restart');
  });

  it('a Klipper that came back while the request ran answers `not_shut_down`', async () => {
    const { id, sim } = await farm.addPrinter('Binx');
    await shutDown(id);
    const adapter = farm.t.farm.adapter(id);
    if (adapter === null || adapter === undefined) throw new Error('No adapter');
    vi.spyOn(adapter, 'restart').mockImplementationOnce(async () => {
      sim.setKlippy('ready');
      await until('Klipper back', () => view(id).snapshot.klippy === 'ready');
      throw new Error('Only a Klipper in shutdown or error is restarted');
    });
    const answer = await press(id, 'firmware');
    expect(answer.statusCode).toBe(409);
    expect(answer.json().code).toBe('not_shut_down');
  });

  it('needs printers.operate', async () => {
    const { id, sim } = await farm.addPrinter('Simba');
    await shutDown(id);
    const answer = await press(id, 'firmware', viewer);
    expect(answer.statusCode).toBe(403);
    expect(restarts(sim)).toEqual([]);
  });

  it('an unknown printer is 404', async () => {
    const answer = await press('00000000-0000-4000-8000-000000000000', 'firmware');
    expect(answer.statusCode).toBe(404);
    expect(answer.json().code).toBe('printer_not_found');
  });

  it('takes only the two kinds', async () => {
    const { id, sim } = await farm.addPrinter('Cleo');
    await shutDown(id);
    expect((await press(id, 'host')).statusCode).toBe(400);
    expect(restarts(sim)).toEqual([]);
  });
});

describe('a server limited by PB_PRINT_WRITE_HOSTS', { timeout: 20_000 }, () => {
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
    sim.setKlippy('shutdown', 'Lost communication with MCU');
    await until('the shutdown', () => view(id).snapshot.klippy === 'shutdown');

    const answer = await press(id, 'firmware');

    expect(answer.statusCode).toBe(409);
    expect(answer.json().code).toBe('print_writes_off');
    expect(restarts(sim)).toEqual([]);
  });
});
