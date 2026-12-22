import type { RunOpening, SchedulerPlate } from '@plastic-barrel/core';
import type { HeaterAction } from '@plastic-barrel/db';
import type { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { KLIPPER_SETTLE_MS, type MoonrakerDispatcher } from './dispatcher.ts';
import { HeatWatch } from './heat-watch.ts';
import { type PrintFarm, printFarm, until } from './print-test-support.ts';

let farm: PrintFarm;
let mittens: string;
let sim: MoonrakerSim;
let dispatcher: MoonrakerDispatcher;
let heat: HeatWatch;
let plate: SchedulerPlate;
let ann: string;

const NEVER = new AbortController().signal;

function opening(): RunOpening {
  return {
    slots: [],
    startedBy: null,
    overrides: { block: null, overBudget: false },
  };
}

/** Every row recorded for Mittens since the test began, oldest first. */
async function rows(): Promise<HeaterAction[]> {
  const all = await farm.t.database.db
    .selectFrom('heater_actions')
    .select('id')
    .where('printer_id', '=', mittens)
    .orderBy('set_at')
    .execute();
  const read = await Promise.all(all.map(({ id }) => farm.t.heaterActions.get(id)));
  return read.filter((row): row is HeaterAction => row !== null);
}

const bed = async () => (await rows()).find((row) => row.heater === 'heater_bed');

async function ended(what: string): Promise<HeaterAction | undefined> {
  await until(what, async () => (await bed())?.endedAt != null);
  return bed();
}

/** Mittens with an open run whose bed the farm heats to 60 °C, and the farm has seen the target. */
async function preheated(): Promise<void> {
  await dispatcher.openRun(mittens, plate, opening());
  await dispatcher.preheat(mittens, 60, NEVER);
  await until('the pre-heat recorded', async () => (await bed()) !== undefined);
  await until(
    'the bed target',
    () =>
      farm.t.farm
        .view(mittens)
        ?.snapshot.heaters.some((h) => h.id === 'heater_bed' && h.target === 60) === true,
  );
}

beforeAll(async () => {
  farm = await printFarm();
  ({ id: mittens, sim } = await farm.addPrinter('Mittens'));
  ({ dispatcher, heat } = farm.services());
  plate = await farm.plateOf('Wand handles x4');
  ann = (await farm.t.createUser('ann', 'purr-purr-purr', ['operator'])).id;
});

afterEach(async () => {
  if ((await farm.t.runs.open(mittens)) !== null) {
    await dispatcher.endRun(mittens, 'cancelled', 'the test ended');
  }
  if (farm.t.farm.view(mittens)?.snapshot.job.state === 'printing') {
    sim.finishPrint('cancelled');
    await until(
      'the print to end',
      () => farm.t.farm.view(mittens)?.snapshot.job.state !== 'printing',
    );
  }
  await farm.t.farm.clearPlates([mittens], { userId: null, via: 'web' });
  await farm.t.farm.clearNeedsCheck([mittens], { userId: null, via: 'web' });
  sim.setStatus({
    heater_bed: { target: 0, temperature: 22 },
    extruder: { target: 0, temperature: 22 },
  });
  await until('Mittens idle', () => farm.t.farm.view(mittens)?.state === 'idle');
  await farm.t.database.db.deleteFrom('heater_actions').execute();
});

afterAll(async () => {
  await farm?.close();
});

describe('HeatWatch (notifications plan R24)', () => {
  it('a preheat of Mittens’ bed from 22 to 60 records found 0, set 60, actual 22, and no person', async () => {
    await preheated();
    const run = await farm.t.runs.open(mittens);
    expect(await rows()).toEqual([
      expect.objectContaining({
        printerName: 'Mittens',
        runId: run?.id,
        heater: 'heater_bed',
        heaterKind: 'bed',
        purpose: 'preheat',
        foundC: 0,
        setC: 60,
        actualC: 22,
        userId: null,
        via: null,
        setAt: farm.t.clock.now(),
        reachedAt: null,
        endedAt: null,
      }),
    ]);
  });

  it('the first snapshot within 2 °C of a bed target sets reached_at and ends with reached', async () => {
    await preheated();
    farm.t.clock.advance(240_000);
    sim.setStatus({ heater_bed: { temperature: 57.5 } });
    await until(
      'Mittens at 57.5',
      () =>
        farm.t.farm.view(mittens)?.snapshot.heaters.some((h) => h.temperature === 57.5) === true,
    );
    expect((await bed())?.endedAt).toBeNull();
    sim.setStatus({ heater_bed: { temperature: 58.2 } });
    expect(await ended('the bed reached')).toMatchObject({
      reachedAt: farm.t.clock.now(),
      endedAt: farm.t.clock.now(),
      endReason: 'reached',
    });
  });

  it('a nozzle within 3 °C counts as reached', async () => {
    const view = farm.t.farm.view(mittens);
    if (view === null) throw new Error('Mittens is gone');
    sim.setStatus({ extruder: { target: 220 } });
    await heat.wrote(view, [{ heater: 'extruder', targetC: 220 }], 'visit_prep', null);
    sim.setStatus({ extruder: { temperature: 217.5 } });
    await until('the nozzle reached', async () => (await rows())[0]?.endReason === 'reached');
    expect((await rows())[0]).toMatchObject({ heaterKind: 'nozzle', setC: 220, foundC: 0 });
  });

  it('a target someone else changed ends with changed', async () => {
    await preheated();
    sim.setStatus({ heater_bed: { target: 70 } });
    expect(await ended('the change')).toMatchObject({ endReason: 'changed', reachedAt: null });
  });

  it('a print that starts ends a preheat with print_started', async () => {
    await preheated();
    await dispatcher.uploadPlate(mittens, plate, NEVER);
    await dispatcher.startPrint(mittens, plate);
    expect(await ended('the start')).toMatchObject({ endReason: 'print_started', reachedAt: null });
  });

  it('a printer that goes offline ends with offline', async () => {
    await preheated();
    sim.setKlippy('disconnected');
    expect(await ended('Mittens away')).toMatchObject({ endReason: 'offline' });
    // The dispatcher notes Klipper's return when the farm publishes it, after the view shows it;
    // moving the clock before that would leave its hold to the tests that follow.
    const back = farm.published(mittens, (view) => view.snapshot.klippy === 'ready');
    sim.setKlippy('ready');
    await back;
    // Klipper is back from a start: the farm holds its heat until it settles.
    farm.t.clock.advance(KLIPPER_SETTLE_MS);
  });

  it('a rise not reached in three times preheatMin ends with gave_up', async () => {
    await preheated();
    farm.t.clock.advance(29 * 60_000);
    sim.setStatus({ heater_bed: { temperature: 40 } });
    await until(
      'Mittens at 40',
      () => farm.t.farm.view(mittens)?.snapshot.heaters.some((h) => h.temperature === 40) === true,
    );
    expect((await bed())?.endedAt).toBeNull();
    farm.t.clock.advance(60_000);
    sim.setStatus({ heater_bed: { temperature: 41 } });
    expect(await ended('the give-up')).toMatchObject({ endReason: 'gave_up', reachedAt: null });
  });

  it('switch off every heater records one person row per heater with Ann and web, ended at once', async () => {
    sim.setStatus({ heater_bed: { target: 60 }, extruder: { target: 200 } });
    await until(
      'the heat',
      () => farm.t.farm.view(mittens)?.snapshot.heaters.every((h) => h.target > 0) === true,
    );
    await dispatcher.everyHeaterOff(mittens, { userId: ann, via: 'web' });
    const recorded = await rows();
    expect(recorded.map((row) => [row.heater, row.foundC, row.setC]).sort()).toEqual([
      ['extruder', 200, 0],
      ['heater_bed', 60, 0],
    ]);
    for (const row of recorded) {
      expect(row).toMatchObject({
        purpose: 'person',
        userId: ann,
        via: 'web',
        reachedAt: null,
        endedAt: farm.t.clock.now(),
        endReason: null,
      });
    }
  });

  it('a command to 0 ends at once without reached_at', async () => {
    await preheated();
    await dispatcher.heatersOff(mittens);
    await until('the switch-off recorded', async () =>
      (await rows()).some((row) => row.purpose === 'start_cancelled'),
    );
    const off = (await rows()).find((row) => row.purpose === 'start_cancelled');
    expect(off).toMatchObject({
      heater: 'heater_bed',
      foundC: 60,
      setC: 0,
      userId: null,
      via: null,
      reachedAt: null,
      endedAt: farm.t.clock.now(),
      endReason: null,
    });
  });

  it('an open row survives a restart and is still followed', async () => {
    await preheated();
    heat.stop();
    const restarted = new HeatWatch({ ...farm.t, onHookError: () => {} });
    await restarted.start();
    try {
      sim.setStatus({ heater_bed: { temperature: 59 } });
      expect(await ended('the bed reached')).toMatchObject({ endReason: 'reached' });
    } finally {
      restarted.stop();
      ({ dispatcher, heat } = farm.services());
    }
  });
});
