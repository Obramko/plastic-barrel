import type { SchedulerPlate } from '@plastic-barrel/core';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { type PrintFarm, printFarm, until } from './print-test-support.ts';

vi.setConfig({ testTimeout: 60_000 });

/**
 * The scheduler loop in the mode `on` on a running app (M3 plan Task 7.4): a reservation whose
 * pre-heat time has come goes to a dispatch job, which heats the bed and starts the print. In `off`
 * and `shadow` no job is made.
 */
describe('the scheduler loop with dispatch jobs', () => {
  let farm: PrintFarm;
  let plate: SchedulerPlate;
  let admin: string;
  let person: { userId: string; username: string };
  let luna: { id: string; sim: import('@plastic-barrel/moonraker-sim').MoonrakerSim };

  const setMode = async (mode: 'off' | 'shadow' | 'on') => {
    const saved = await farm.t.app.inject({
      method: 'PUT',
      url: '/api/settings/farm',
      cookies: { pb_session: admin },
      payload: { schedulerMode: mode },
    });
    expect(saved.statusCode).toBe(200);
    await farm.t.schedulerLoop.poke({ kind: 'settings_changed' });
  };
  const runs = async () =>
    Number(
      (await sql<{ n: string }>`select count(*) as n from print_runs`.execute(farm.t.database.db))
        .rows[0]?.n,
    );
  const reservation = async () =>
    (await farm.t.reservations.list()).find((one) => one.printerId === luna.id) ?? null;

  beforeAll(async () => {
    farm = await printFarm();
    const user = await farm.t.createUser('whiskers', 'purr-purr', ['admin']);
    person = { userId: user.id, username: 'whiskers' };
    admin = await farm.t.login('whiskers', 'purr-purr');
    plate = await farm.plateOf('Wand handles x4');
    await farm.t.orders.create(
      {
        name: 'Wand handles',
        priority: 1,
        deadline: null,
        target: { kind: 'part', partId: farm.handle, count: 8 },
        batchSize: 4,
        parts: [],
      },
      { userId: null },
    );
    luna = await farm.addPrinter('Luna');
    await farm.t.queues.setServing(luna.id, [(await farm.t.queues.top()).id]);
    const loaded = await farm.t.app.inject({
      method: 'PUT',
      url: `/api/printers/${luna.id}/filament`,
      cookies: { pb_session: admin },
      payload: { filament: { material: 'PLA', colour: 'black', remainingG: 800 } },
    });
    expect(loaded.statusCode).toBeLessThan(300);
    await farm.t.farm.refresh(luna.id);
  });

  afterAll(async () => {
    await farm?.close();
  });

  it('is off by default, and in shadow it reserves a plate but makes no job', async () => {
    expect(
      (
        await farm.t.app.inject({
          method: 'GET',
          url: '/api/settings/farm',
          cookies: { pb_session: admin },
        })
      ).json().values?.schedulerMode ?? 'off',
    ).toBe('off');
    const before = { runs: await runs(), scripts: [...luna.sim.sentScripts] };
    await setMode('shadow');
    await farm.t.schedulerLoop.poke({ kind: 'plate_cleared', printerId: luna.id });
    const decision = farm.t.schedulerLoop.decisions().get(luna.id);
    expect(decision, JSON.stringify(decision)).toMatchObject({
      kind: 'start',
      chosen: { plateId: plate.id },
    });
    expect(await reservation()).not.toBeNull();
    farm.t.clock.advance(60 * 60_000);
    await farm.t.schedulerLoop.poke({ kind: 'tick' });
    expect(await runs()).toBe(before.runs);
    expect(luna.sim.sentScripts).toEqual(before.scripts);
    expect(luna.sim.files.uploads).toHaveLength(0);
  });

  it('in mode on, a start confirmed through the API is uploaded, pre-heated and started, and its run appears', async () => {
    await setMode('on');
    await farm.t.schedulerLoop.poke({ kind: 'plate_cleared', printerId: luna.id });
    // A manual filament on a slot without linked filaments waits for a person's word (M2a R24).
    expect(farm.t.schedulerLoop.decisions().get(luna.id)).toMatchObject({
      kind: 'start',
      awaitsConfirmation: true,
    });
    farm.t.clock.advance(30 * 60_000);
    await farm.t.schedulerLoop.poke({ kind: 'tick' });
    expect(luna.sim.sentScripts.filter((line) => line.startsWith('SET_HEATER'))).toEqual([]);
    expect(await farm.t.runs.open(luna.id)).toBeNull();
    const confirmed = await farm.t.app.inject({
      method: 'POST',
      url: `/api/printers/${luna.id}/start-confirmation`,
      cookies: { pb_session: admin },
      payload: {},
    });
    expect(confirmed.statusCode, confirmed.body).toBe(200);
    expect((await reservation())?.confirmedAt).not.toBeNull();
    await until(
      'a bed target',
      () => (farm.t.farm.view(luna.id)?.snapshot.heaters[0]?.target ?? 0) > 0,
      1000,
    );
    expect(luna.sim.files.get('Wand handles x4.gcode')).not.toBeNull();
    await until(
      'the pre-heat recorded',
      async () => ((await reservation())?.preheatSentAt ?? null) !== null,
      1000,
    );
    luna.sim.tick(1000);
    await until('the print', () => luna.sim.printStarts.length === 1, 1000);
    expect(luna.sim.printStarts).toEqual(['Wand handles x4.gcode']);
    await until(
      'the run printing',
      async () => (await farm.t.runs.open(luna.id))?.state === 'printing',
      1000,
    );
    expect(await farm.t.runs.open(luna.id)).toMatchObject({
      startedBy: null,
      versionId: plate.versionId,
    });
    await until('the reservation to go', async () => (await reservation()) === null, 1000);
  });

  it('the switch to Shadow during the bed wait takes the start back, switches the bed off and keeps the plate (scheduler switch spec 3.1)', async () => {
    luna.sim.finishPrint('complete');
    await until('the plate to clear', () => farm.t.farm.view(luna.id)?.state === 'awaiting_clear');
    luna.sim.setHeatRate('heater_bed', 0);
    luna.sim.setStatus({ heater_bed: { target: 0, temperature: 22 }, extruder: { target: 0 } });
    await farm.t.farm.clearPlates([luna.id], { userId: null, via: 'web' });
    await until('idle', () => farm.t.farm.view(luna.id)?.state === 'idle', 1000);
    await farm.t.schedulerLoop.poke({ kind: 'plate_cleared', printerId: luna.id });
    const decision = farm.t.schedulerLoop.decisions().get(luna.id);
    if (decision?.kind === 'start' && decision.awaitsConfirmation) {
      await farm.t.schedulerLoop.confirmStart(luna.id, person);
    }
    await until(
      'a bed target',
      () => (farm.t.farm.view(luna.id)?.snapshot.heaters[0]?.target ?? 0) > 0,
      1000,
    );
    const starts = luna.sim.printStarts.length;
    const switched = await farm.t.app.inject({
      method: 'PUT',
      url: '/api/scheduler/mode',
      cookies: { pb_session: admin },
      payload: { mode: 'shadow' },
    });
    expect(switched.statusCode).toBe(200);
    expect(farm.t.schedulerLoop.mode()).toBe('shadow');
    await until(
      'the bed off',
      () => luna.sim.sentScripts.at(-1) === 'SET_HEATER_TEMPERATURE HEATER=heater_bed TARGET=0',
      1000,
    );
    // The simulator has the command before the printer answers it; the run ends after the answer.
    await until('the start taken back', async () => (await farm.t.runs.open(luna.id)) === null);
    const ended = await farm.t.runs.list({ printerId: luna.id, limit: 5 });
    expect(ended.map((run) => run.outcome)).toContain('cancelled');
    expect(ended.find((run) => run.outcome === 'cancelled')?.reason).toBe(
      'the scheduler left the mode on',
    );
    // The plate stays Luna's next one, for a person to start. Until Luna reports the bed off, the
    // loop reads the pre-heat's target as heat by hand and lets the reservation go; it comes back.
    await until(
      'the plate back on Luna',
      async () => (await reservation())?.plateId === plate.id,
      1000,
    );
    luna.sim.setHeatRate('heater_bed', 5);
    luna.sim.tick(1000);
    expect(luna.sim.printStarts).toHaveLength(starts);
  });
  it('a person’s cancel during the bed wait leaves the printer waiting until its next clear', async () => {
    await setMode('on');
    await farm.t.schedulerLoop.poke({ kind: 'plate_cleared', printerId: luna.id });
    const decision = farm.t.schedulerLoop.decisions().get(luna.id);
    if (decision?.kind === 'start' && decision.awaitsConfirmation) {
      await farm.t.schedulerLoop.confirmStart(luna.id, person);
    }
    await until(
      'the pre-heat recorded',
      async () => ((await reservation())?.preheatSentAt ?? null) !== null,
      1000,
    );
    const open = await farm.t.runs.open(luna.id);
    const runsBefore = await runs();
    await farm.t.printStarts.cancel(open?.id ?? '', person.userId);
    await until('the run to end', async () => (await farm.t.runs.open(luna.id)) === null, 1000);
    await farm.t.schedulerLoop.poke({ kind: 'run_changed', printerId: luna.id });
    farm.t.clock.advance(30 * 60_000);
    await farm.t.schedulerLoop.poke({ kind: 'tick' });
    expect(await runs()).toBe(runsBefore);
    expect(await farm.t.runs.open(luna.id)).toBeNull();
    expect(await reservation()).toBeNull();
    expect(farm.t.schedulerLoop.decisions().get(luna.id)).toMatchObject({
      kind: 'wait',
      reason: 'cancelled_by_person',
    });
    await setMode('off');
  });
});
