import type { SchedulerPlate } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { type PrintFarm, printFarm, until } from './print-test-support.ts';

vi.setConfig({ testTimeout: 60_000 });

/**
 * A start the scheduler reserved stays in `GET /api/scheduler/decisions` for the whole wait, through
 * every later decision run, until its run opens: the farm shows it instead of "Idle" (F186b). Bella
 * pre-heats on the one socket, so Luna's reserved start waits for the socket to free up.
 */
describe('a reserved start in the scheduler’s answer', () => {
  let farm: PrintFarm;
  let plate: SchedulerPlate;
  let admin: string;
  let luna: { id: string; sim: import('@plastic-barrel/moonraker-sim').MoonrakerSim };
  let bellaRun: string;

  const answer = async () => {
    const response = await farm.t.app.inject({
      method: 'GET',
      url: '/api/scheduler/decisions',
      cookies: { pb_session: admin },
    });
    expect(response.statusCode).toBe(200);
    return response.json() as {
      mode: string;
      decisions: Array<{ printerId: string; likely: boolean }>;
      reservations: Array<Record<string, unknown> & { printerId: string }>;
    };
  };
  const lunaReserved = async () =>
    (await answer()).reservations.find((reservation) => reservation.printerId === luna.id) ?? null;

  beforeAll(async () => {
    farm = await printFarm();
    const user = await farm.t.createUser('whiskers', 'purr-purr', ['admin']);
    admin = await farm.t.login('whiskers', 'purr-purr');
    plate = await farm.plateOf('Wand handles x4');
    await farm.t.orders.create(
      {
        name: 'Wand handles',
        priority: 1,
        deadline: null,
        target: { kind: 'part', partId: farm.handle, count: 40 },
        batchSize: 4,
        parts: [],
      },
      { userId: null },
    );
    const location = await farm.t.locations.default();
    const socket = await farm.t.powerSources.create({
      locationId: location.id,
      name: 'Scratching post socket',
      capacity: 1,
    });
    await farm.t.farm.announcePowerChanged(socket.id);
    const bella = await farm.addPrinter('Socket Bella', { powerSourceId: socket.id });
    bella.sim.setHeatRate('heater_bed', 0);
    bellaRun = await farm.t.printStarts.start({
      printerId: bella.id,
      target: { kind: 'version', versionId: plate.versionId, lines: [] },
      slots: [{ slot: 0, spoolId: null, filamentId: null, manual: null }],
      by: user.id,
      overrideBlock: false,
      power: 'wait',
    });
    await until(
      'Bella’s pre-heat',
      () => (farm.t.farm.view(bella.id)?.snapshot.heaters[0]?.target ?? 0) > 0,
    );
    luna = await farm.addPrinter('Luna', { powerSourceId: socket.id });
    await farm.t.queues.setServing(luna.id, [(await farm.t.queues.top()).id]);
    const loaded = await farm.t.app.inject({
      method: 'PUT',
      url: `/api/printers/${luna.id}/filament`,
      cookies: { pb_session: admin },
      payload: { filament: { material: 'PLA', colour: 'black', remainingG: 800 } },
    });
    expect(loaded.statusCode).toBeLessThan(300);
    await farm.t.farm.refresh(luna.id);
    const saved = await farm.t.app.inject({
      method: 'PUT',
      url: '/api/settings/farm',
      cookies: { pb_session: admin },
      payload: { schedulerMode: 'on' },
    });
    expect(saved.statusCode).toBe(200);
    await farm.t.schedulerLoop.poke({ kind: 'settings_changed' });
  });

  afterAll(async () => {
    await farm?.close();
  });

  it('holds the start waiting for power through later runs, until its run opens', async () => {
    await farm.t.schedulerLoop.poke({ kind: 'plate_cleared', printerId: luna.id });
    // A manual filament waits for a person's word (M2a R24); the start shows once confirmed.
    await farm.t.schedulerLoop.confirmStart(luna.id, null);
    const heatAt = new Date(farm.t.clock.now().getTime() + 10 * 60_000).toISOString();
    const reserved = {
      printerId: luna.id,
      plateId: plate.id,
      plateName: 'Wand handles x4',
      heatAt,
      waitsForPower: true,
      awaitsConfirmation: true,
      confirmation: { confirmedAt: farm.t.clock.now().toISOString(), confirmedBy: null },
      preheatSentAt: null,
    };
    expect(await lunaReserved()).toMatchObject(reserved);
    for (let run = 0; run < 3; run += 1) {
      farm.t.clock.advance(60_000);
      await farm.t.schedulerLoop.poke({ kind: 'tick' });
      expect(await lunaReserved(), `run ${run + 2}`).toMatchObject(reserved);
    }

    // The socket frees up early: the start is due now and its job sends the file.
    const release = luna.sim.files.holdUploads();
    await farm.t.printStarts.cancel(bellaRun, 'whiskers');
    await until('Luna’s run', async () => (await farm.t.runs.open(luna.id))?.state === 'uploading');
    expect(await lunaReserved()).toMatchObject({
      heatAt: farm.t.clock.now().toISOString(),
      waitsForPower: false,
    });
    release();
    await until(
      'the pre-heat recorded',
      async () => ((await lunaReserved())?.preheatSentAt ?? null) !== null,
    );
    luna.sim.tick(1000);
    await until('the print', () => luna.sim.printStarts.length === 1);
    await until('the reservation to go', async () => (await lunaReserved()) === null);
  });
});
