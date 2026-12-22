import { type PrinterView, type RunOpening, StartRefused } from '@plastic-barrel/core';
import type { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  KLIPPER_SETTLE_MS,
  type MoonrakerDispatcher,
  STARTUP_GCODE_MARGIN_MS,
} from './dispatcher.ts';
import { type PrintFarm, printFarm, until } from './print-test-support.ts';

const OUTER = 'heater_generic heater_bed_outer';
const NEVER = new AbortController().signal;

/**
 * A two-zone bed whose stock config switches the inner zone off five seconds after Klipper starts,
 * as some printers ship it: the farm's heat must not be lost to it.
 */
const BED_OFF_AT_START = {
  'delayed_gcode start_fan_at_idle_speed': {
    initial_duration: '5.0',
    gcode:
      '\nSET_HEATER_TEMPERATURE HEATER=heater_bed TARGET=1\nG4 P2000\nSET_HEATER_TEMPERATURE HEATER=heater_bed TARGET=0',
  },
};

let farm: PrintFarm;
let dispatcher: MoonrakerDispatcher;

function opening(): RunOpening {
  return { slots: [], startedBy: null, overrides: { block: null, overBudget: false } };
}

const view = (id: string): PrinterView => {
  const found = farm.t.farm.view(id);
  if (found === null) throw new Error('No printer');
  return found;
};

/** The bed targets as the printer holds them; the farm's view may still be on its way. */
const bedTargets = (sim: MoonrakerSim) => [
  sim.status().heater_bed?.target,
  sim.status()[OUTER]?.target,
];

const bedWrites = (sim: MoonrakerSim) =>
  sim.sentScripts.filter((line) => line.startsWith('SET_HEATER_TEMPERATURE'));

const innerTarget = (printer: PrinterView) =>
  printer.snapshot.heaters.find((heater) => heater.id === 'heater_bed')?.target;

/**
 * Moves the printer's time on to its start-up G-code and waits until the farm has seen it all: the
 * inner zone at 1 °C, then off.
 */
async function startupGcodeRuns(id: string, sim: MoonrakerSim): Promise<void> {
  const one = farm.published(id, (printer) => innerTarget(printer) === 1);
  sim.tick(5);
  await one;
  await until('the inner zone off', () => innerTarget(view(id)) === 0);
}

/** A printer with a two-zone bed and the start-up G-code above, its Klipper just restarted. */
async function restarted(
  name: string,
  sections: Record<string, Record<string, string>> = BED_OFF_AT_START,
): Promise<{ id: string; sim: MoonrakerSim }> {
  const printer = await farm.addPrinter(name, {}, undefined, (sim) => {
    sim.setStatus({
      [OUTER]: { temperature: 22, target: 0, power: 0 },
      configfile: { settings: { heater_bed: { max_temp: 110 }, [OUTER]: { max_temp: 110 } } },
    });
    sim.setKlipperSections(sections);
  });
  const { id, sim } = printer;
  sim.restartKlipper();
  await until('Klipper away', () => view(id).snapshot.klippy !== 'ready');
  // The dispatcher notes Klipper's return when the farm publishes it, after the view shows it.
  const back = farm.published(id, (printer) => printer.snapshot.klippy === 'ready');
  sim.tick(7);
  await back;
  await farm.t.farm.clearNeedsCheck([id], { userId: null, via: 'web' });
  await until('the printer idle', () => view(id).state === 'idle');
  return printer;
}

beforeAll(async () => {
  farm = await printFarm();
  ({ dispatcher } = farm.services());
}, 30_000);

afterAll(async () => {
  await farm?.close();
});

it('counts a restart once, and by the time the printer shows as ready again', async () => {
  const { id, sim } = await farm.addPrinter('Ginger');
  expect(dispatcher.klipperRestarts(id)).toBe(0);
  for (const count of [1, 2]) {
    sim.restartKlipper();
    await until('Klipper away', () => view(id).snapshot.klippy !== 'ready');
    // On its way back it is starting up first, which is still the same restart.
    sim.tick(7);
    await until('Klipper back', () => view(id).snapshot.klippy === 'ready');
    expect(dispatcher.klipperRestarts(id)).toBe(count);
  }
});

describe('heat right after a Klipper start', { timeout: 20_000 }, () => {
  it('a pre-heat waits for Klipper to settle, so its own start-up G-code does not undo it', async () => {
    const { id, sim } = await restarted('Mittens');
    await dispatcher.openRun(id, await farm.plateOf('Wand handles x4'), opening());

    const heating = dispatcher.preheat(id, 70, NEVER);
    await until(
      'the pre-heat held or sent',
      () => bedWrites(sim).length > 0 || dispatcher.heatHeldUntil(id) !== null,
    );
    // Klipper runs the config's start-up G-code: the inner zone goes to 1 °C and then off.
    await startupGcodeRuns(id, sim);
    await farm.t.lightSchedule.advance(KLIPPER_SETTLE_MS);
    await heating;
    sim.tick(1);

    expect(bedTargets(sim)).toEqual([70, 70]);
    await dispatcher.endRun(id, 'cancelled', 'the test ended');
  });

  it('the heat of a printer that waits for its visit is refused until Klipper settles', async () => {
    const { id, sim } = await restarted('Tiger');

    await expect(dispatcher.warm(id, 60)).rejects.toThrow(StartRefused);
    expect(bedWrites(sim)).toEqual([]);

    await startupGcodeRuns(id, sim);
    await farm.t.lightSchedule.advance(KLIPPER_SETTLE_MS);
    await dispatcher.warm(id, 60);
    sim.tick(1);
    expect(bedTargets(sim)).toEqual([60, 60]);
    await dispatcher.heatersOff(id);
  });

  it('the heat waits for start-up G-code that comes later than usual', async () => {
    const { id, sim } = await restarted('Pepper', {
      'delayed_gcode late_reset': {
        initial_duration: '45.0',
        gcode: 'SET_HEATER_TEMPERATURE HEATER=heater_bed TARGET=0',
      },
    });
    await farm.t.lightSchedule.advance(KLIPPER_SETTLE_MS);
    await expect(dispatcher.warm(id, 60)).rejects.toThrow(StartRefused);

    sim.tick(45);
    await farm.t.lightSchedule.advance(15_000 + STARTUP_GCODE_MARGIN_MS);
    await dispatcher.warm(id, 60);
    sim.tick(1);
    expect(bedTargets(sim)).toEqual([60, 60]);
    await dispatcher.heatersOff(id);
  });

  it('a printer the farm finds ready when it connects heats at once', async () => {
    const { id, sim } = await farm.addPrinter('Smokey');
    await dispatcher.warm(id, 60);
    expect(bedWrites(sim)).not.toEqual([]);
    await dispatcher.heatersOff(id);
  });
});
