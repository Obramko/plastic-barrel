import { FARM_CONFIG_INCLUDE, type PrinterView } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type PrintFarm, printFarm, until } from './print-test-support.ts';

let farm: PrintFarm;
let admin: string;

const FILE = 'cat-wand-handle.gcode';

const view = (id: string): PrinterView => {
  const found = farm.t.farm.view(id);
  if (found === null) throw new Error('No printer');
  return found;
};

function setLength(printerId: string, runoutExtraMm: number) {
  return farm.t.app.inject({
    method: 'PUT',
    url: `/api/printers/${printerId}/settings`,
    cookies: { pb_session: admin },
    payload: { runoutExtraMm },
  });
}

beforeAll(async () => {
  farm = await printFarm({ printWriteHosts: ['127.0.0.1'], farmConfig: true });
  await farm.t.createUser('mittens', 'mew-mew-mew', ['admin']);
  admin = await farm.t.login('mittens', 'mew-mew-mew');
}, 30_000);

afterAll(async () => {
  await farm?.close();
});

describe('plastic-barrel.cfg on a printer', { timeout: 30_000 }, () => {
  it('prints on for the length after a runout and then pauses for the runout', async () => {
    const { id, sim } = await farm.addPrinter('Whiskers');
    await until('Klipper ready', () => view(id).snapshot.klippy === 'ready');
    // With no length the farm has nothing for the file: it reads the config folder, writes nothing.
    await until('the config folder read', () =>
      sim.received.some(
        (r) =>
          r.method === 'server.files.list' && (r.params as { root?: string }).root === 'config',
      ),
    );
    expect(view(id).farmConfig ?? null).toBeNull();
    expect((await setLength(id, 550)).statusCode).toBe(200);
    await until('the length in the file', () => view(id).farmConfig?.needed === true);
    expect(sim.files.configUploads).toEqual(['plastic-barrel.cfg']);
    const written = await farm.t.farm.adapter(id)?.farmConfigFacts?.();
    expect(written?.fileText).toContain('[filament_switch_sensor runout]');

    // The owner includes the file once and restarts Klipper.
    sim.setConfigFiles({
      'printer.cfg': `[printer]\nkinematics: corexy\n\n${FARM_CONFIG_INCLUDE}\n`,
      'plastic-barrel.cfg': written?.fileText ?? '',
    });
    sim.restartKlipper();
    await until('Klipper gone', () => view(id).snapshot.klippy !== 'ready');
    sim.tick(60);
    await until('up to date', () => view(id).farmConfig?.state === 'up_to_date');

    sim.files.put(FILE, new Uint8Array(1));
    sim.startPrint(FILE);
    await until('the print', () => view(id).snapshot.job.state === 'printing');
    sim.setStatus({ print_stats: { filament_used: 1000 } });
    sim.setFilament(false);
    await until('the countdown', () => view(id).snapshot.job.runoutLeftMm === 550);
    expect(view(id).snapshot.job.state).toBe('printing');
    sim.setStatus({ print_stats: { filament_used: 1600 } });
    await until('the pause', () => view(id).snapshot.job.state === 'paused');
    expect(view(id).pauseCause).toBe('runout');
  });
});
