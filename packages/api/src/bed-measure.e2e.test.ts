import type { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { KLIPPER_SETTLE_MS } from './dispatcher.ts';
import { type PrintFarm, printFarm, until } from './print-test-support.ts';

let farm: PrintFarm;
let admin: string;
let operator: string;
let viewer: string;

const MESH = [
  [0.02, 0.1, 0.05],
  [0.0, 0.31, 0.12],
  [0.04, 0.08, 0.1],
];

function measure(printerId: string, session: string, payload: object = {}) {
  return farm.t.app.inject({
    method: 'POST',
    url: `/api/printers/${printerId}/bed-measurements`,
    cookies: { pb_session: session },
    payload,
  });
}

function cancel(printerId: string, session: string) {
  return farm.t.app.inject({
    method: 'DELETE',
    url: `/api/printers/${printerId}/bed-measurements/current`,
    cookies: { pb_session: session },
  });
}

/** A printer on its own simulator with a warm bed, the check on and no soak, so a run is quick. */
async function mittens(name: string, warm = true): Promise<{ id: string; sim: MoonrakerSim }> {
  const printer = await farm.addPrinter(name);
  // The simulator does not heat by itself: a warm bed is at its target at once.
  if (warm) printer.sim.setStatus({ heater_bed: { temperature: 60 } });
  await until(`${name} has said what it can do`, () =>
    ['available', 'no_probe', 'no_bed_mesh'].includes(
      farm.t.farm.view(printer.id)?.bedLevel.availability ?? '',
    ),
  );
  return printer;
}

beforeAll(async () => {
  farm = await printFarm();
  await farm.t.createUser('whiskers', 'purr-purr', ['admin']);
  await farm.t.createUser('socks', 'mew-mew-mew', ['operator']);
  await farm.t.createUser('tom', 'meow-meow-meow', ['viewer']);
  admin = await farm.t.login('whiskers', 'purr-purr');
  operator = await farm.t.login('socks', 'mew-mew-mew');
  viewer = await farm.t.login('tom', 'meow-meow-meow');
  const settings = await farm.t.app.inject({
    method: 'PUT',
    url: '/api/settings/farm',
    cookies: { pb_session: admin },
    payload: { bedCheck: 'on', bedSoakMin: 0 },
  });
  expect(settings.statusCode).toBe(200);
});

afterAll(async () => {
  await farm?.close();
});

describe('measuring a bed on request', () => {
  it('measures on the simulator, puts the mesh back and stores a controlled measurement', async () => {
    const { id, sim } = await mittens('Mittens');
    sim.nextProbe(MESH);
    expect((await measure(id, viewer)).statusCode).toBe(403);
    const started = await measure(id, operator);
    expect(started.statusCode).toBe(202);
    await until('the measurement to end', async () => {
      const latest = await farm.t.bedMeasurements.latest(id);
      return latest.controlled !== null && farm.t.farm.view(id)?.bedLevel.running === null;
    });
    const latest = await farm.t.bedMeasurements.latest(id);
    expect(latest.controlled).toMatchObject({
      outcome: 'done',
      trigger: 'manual',
      deviationMm: 0.31,
      bedTemperatureC: 60,
      error: null,
    });
    expect(farm.t.farm.view(id)?.bedLevel.latest.controlled).toMatchObject({ deviationMm: 0.31 });
    // The farm's own probe is no quick mesh, and nothing is left for SAVE_CONFIG to write: an
    // adaptive mesh over the whole mesh area goes into no profile.
    expect(latest.quick).toBeNull();
    expect(sim.sentScripts).toContain('BED_MESH_CALIBRATE PROFILE=plastic_barrel ADAPTIVE=1');
    expect(sim.sentScripts).not.toContain('BED_MESH_PROFILE REMOVE=plastic_barrel');
    expect(sim.sentScripts).not.toContain('SAVE_CONFIG');
    expect(sim.status().configfile).toMatchObject({
      save_config_pending: false,
      save_config_pending_items: {},
    });
    expect(sim.status().exclude_object).toMatchObject({ objects: [] });
    expect(sim.sentScripts.at(-1)).toBe('M84');
    // The heat it set and took off is in the heater records, like any other command to a heater.
    const heat = await farm.t.database.db
      .selectFrom('heater_actions')
      .select(['heater', 'set_c', 'purpose', 'user_id'])
      .where('printer_id', '=', id)
      .orderBy('set_at')
      .execute();
    expect(heat.map((row) => ({ ...row, set_c: Number(row.set_c) }))).toEqual([
      { heater: 'heater_bed', set_c: 60, purpose: 'bed_measurement', user_id: null },
      { heater: 'heater_bed', set_c: 0, purpose: 'bed_measurement', user_id: null },
    ]);
  });

  it('asks before measuring a printer out of service, and stops on a cancel', async () => {
    // A cold bed keeps the run waiting for heat, so the cancel finds it under way.
    const { id, sim } = await mittens('Luna', false);
    await farm.t.farm.setMode(id, 'out_of_service');
    const unconfirmed = await measure(id, admin);
    expect(unconfirmed.statusCode).toBe(409);
    expect(unconfirmed.json()).toMatchObject({
      code: 'bed_measurement_refused',
      reason: 'out_of_service_unconfirmed',
    });
    expect(sim.sentScripts).toEqual([]);
    const confirmed = await measure(id, admin, { confirmOutOfService: true });
    expect(confirmed.statusCode).toBe(202);
    expect((await cancel(id, admin)).statusCode).toBe(204);
    await until('the cancelled run to end', async () => {
      const latest = await farm.t.bedMeasurements.latest(id);
      return latest.controlled !== null && farm.t.farm.view(id)?.bedLevel.running === null;
    });
    expect((await farm.t.bedMeasurements.latest(id)).controlled?.outcome).toBe('interrupted');
  });

  describe('around a Klipper restart', { timeout: 30_000 }, () => {
    const klippy = (id: string) => farm.t.farm.view(id)?.snapshot.klippy;

    async function restart(id: string, sim: MoonrakerSim): Promise<void> {
      sim.restartKlipper();
      await until('Klipper away', () => klippy(id) !== 'ready');
      // The dispatcher notes Klipper's return when the farm publishes it, after the view shows it.
      const back = farm.published(id, (view) => view.snapshot.klippy === 'ready');
      sim.tick(7);
      await back;
    }

    /** The run looks at the printer every five seconds of real time. */
    const ended = (id: string) =>
      expect
        .poll(
          async () => {
            const { controlled } = await farm.t.bedMeasurements.latest(id);
            return controlled !== null && farm.t.farm.view(id)?.bedLevel.running === null;
          },
          { timeout: 20_000, interval: 50 },
        )
        .toBe(true);

    it('waits for the start-up G-code that switches the bed off, then measures', async () => {
      const { id, sim } = await mittens('Smokey');
      sim.setKlipperSections({
        'delayed_gcode bed_off': {
          initial_duration: '5.0',
          gcode: 'SET_HEATER_TEMPERATURE HEATER=heater_bed TARGET=0',
        },
      });
      await restart(id, sim);
      await until('Smokey idle', () => farm.t.farm.view(id)?.state === 'idle');
      sim.nextProbe(MESH);
      expect((await measure(id, operator)).statusCode).toBe(202);
      await until(
        'the run to wait for Klipper',
        () => farm.t.farm.view(id)?.bedLevel.running?.phase === 'waiting_for_klipper',
      );
      expect(sim.sentScripts).toEqual([]);
      sim.tick(5);
      sim.setStatus({ heater_bed: { temperature: 60 } });
      farm.t.clock.advance(KLIPPER_SETTLE_MS);
      await ended(id);
      expect((await farm.t.bedMeasurements.latest(id)).controlled).toMatchObject({
        outcome: 'done',
        error: null,
      });
    });

    it('says that Klipper restarted when it does so in the middle, and probes nothing', async () => {
      // A cold bed keeps the run waiting for heat.
      const { id, sim } = await mittens('Socks', false);
      expect((await measure(id, operator)).statusCode).toBe(202);
      await until('the bed set to heat', () => sim.status().heater_bed?.target === 60);
      // It is away and back within a moment, mostly between two looks of the run.
      await restart(id, sim);
      await ended(id);
      const { controlled } = await farm.t.bedMeasurements.latest(id);
      expect(controlled).toMatchObject({ outcome: 'interrupted' });
      expect(controlled?.error).toMatch(/^Klipper restarted /);
      expect(sim.sentScripts.some((line) => line.startsWith('BED_MESH_CALIBRATE'))).toBe(false);
    });
  });
});
