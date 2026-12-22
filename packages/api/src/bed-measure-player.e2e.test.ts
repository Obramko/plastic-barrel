import type { SchedulerPlate } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { KLIPPER_SETTLE_MS } from './dispatcher.ts';
import { type PrintFarm, printFarm, until } from './print-test-support.ts';

let farm: PrintFarm;
let plate: SchedulerPlate;
let admin: string;

beforeAll(async () => {
  farm = await printFarm();
  await farm.t.createUser('tabby', 'purr-purr-purr', ['admin']);
  admin = await farm.t.login('tabby', 'purr-purr-purr');
  plate = await farm.plateOf('Wand handles x4');
});

afterAll(async () => {
  await farm?.close();
});

function call(method: 'GET' | 'PUT' | 'POST', url: string, payload?: Record<string, unknown>) {
  return farm.t.app.inject({
    method,
    url,
    cookies: { pb_session: admin },
    ...(payload === undefined ? {} : { payload }),
  });
}

describe('a bed measurement the player places on a simulated printer (spec 10.6)', () => {
  it('measures again by itself after a Klipper restart broke the first try off', async () => {
    const settings = await call('PUT', '/api/settings/farm', {
      bedCheck: 'on',
      bedAutoMeasure: 'on',
      bedSoakMin: 0,
    });
    expect(settings.statusCode).toBe(200);
    // Nothing to print and a cold bed: the measurement waits for heat when Klipper restarts.
    const { id, sim } = await farm.addPrinter('Biscuit');
    await until(
      'Biscuit to take part',
      () => farm.t.farm.view(id)?.bedLevel.availability === 'available',
    );
    await farm.t.farm.setMode(id, 'auto');
    expect((await call('PUT', '/api/scheduler/mode', { mode: 'on' })).statusCode).toBe(200);
    await until('the bed set to heat', () => sim.status().heater_bed?.target === 60);
    sim.restartKlipper();
    await until('Klipper away', () => farm.t.farm.view(id)?.snapshot.klippy !== 'ready');
    sim.tick(7);
    const latest = async () => (await farm.t.bedMeasurements.latest(id)).controlled;
    // The run looks at the printer every five seconds of real time.
    const slow = { timeout: 20_000, interval: 50 };
    await expect.poll(async () => (await latest())?.outcome, slow).toBe('interrupted');
    expect(farm.t.farm.view(id)?.needsCheck).toBeNull();

    sim.setStatus({ heater_bed: { temperature: 60 } });
    await expect
      .poll(() => farm.t.farm.view(id)?.bedLevel.running?.phase, slow)
      .toBe('waiting_for_klipper');
    farm.t.clock.advance(KLIPPER_SETTLE_MS);
    await expect.poll(async () => (await latest())?.outcome, slow).toBe('done');
    await farm.t.farm.setMode(id, 'manual');
    expect((await call('PUT', '/api/scheduler/mode', { mode: 'off' })).statusCode).toBe(200);
  }, 60_000);

  it('measures a never measured bed before the plate, then starts the plate', async () => {
    const settings = await call('PUT', '/api/settings/farm', {
      bedCheck: 'on',
      bedAutoMeasure: 'on',
      bedForceDays: 1,
      bedSoakMin: 0,
    });
    expect(settings.statusCode).toBe(200);
    const pounce = await farm.addPrinter('Pounce');
    // The simulator does not heat by itself: the bed is at the plate's 60 °C already.
    pounce.sim.setStatus({ heater_bed: { temperature: 60 } });
    await until(
      'Pounce to take part',
      () => farm.t.farm.view(pounce.id)?.bedLevel.availability === 'available',
    );
    const walk = await farm.t.queues.forPrinter(pounce.id);
    const manual = walk.location.find((queue) => queue.preset === 'manual');
    if (manual === undefined) throw new Error('No Manual queue');
    await farm.t.queues.addRow(
      manual.id,
      { plateIds: [plate.id], targets: { [farm.handle]: 8 }, rules: {} },
      { newAt: 1 },
    );
    await farm.t.farm.setMode(pounce.id, 'auto');
    expect((await call('PUT', '/api/scheduler/mode', { mode: 'on' })).statusCode).toBe(200);
    // The plate's filament is linked to nothing, so a person confirms the start once.
    await until(
      'the start to wait',
      async () =>
        (await call('GET', '/api/scheduler/decisions')).json().decisions[0]?.outcome === 'waiting',
    );
    const waiting = (await call('GET', '/api/scheduler/decisions')).json().decisions[0];
    expect(waiting.start.measurementFirst).toMatchObject({ forced: true });
    expect(
      (await call('POST', `/api/printers/${pounce.id}/start-confirmation`, {})).statusCode,
    ).toBe(200);

    await until(
      'the forced measurement to finish',
      async () => (await farm.t.bedMeasurements.latest(pounce.id)).controlled !== null,
    );
    expect((await farm.t.bedMeasurements.latest(pounce.id)).controlled).toMatchObject({
      trigger: 'forced',
      outcome: 'done',
      bedTemperatureC: 60,
    });
    await until(
      'the player to start the plate',
      async () => (await farm.t.runs.open(pounce.id)) !== null,
    );
    expect(pounce.sim.sentScripts).toContain(
      'BED_MESH_CALIBRATE PROFILE=plastic_barrel ADAPTIVE=1',
    );
    // The player writes its decision once the start has opened the run, a moment later.
    const logged = async () =>
      (await call('GET', `/api/scheduler/decision-log?printerId=${pounce.id}`)).json();
    await until('the start in the decision log', async () => (await logged()).entries.length === 3);
    const log = await logged();
    expect(
      log.entries.map((entry: { outcome: string; outcomeReason: string | null }) => [
        entry.outcome,
        entry.outcomeReason,
      ]),
    ).toEqual([
      ['started', null],
      ['started', 'bed_measurement_first'],
      ['waiting', null],
    ]);
  }, 60_000);
});
