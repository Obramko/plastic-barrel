import type { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { MoonrakerDispatcher } from './dispatcher.ts';
import { type PrintFarm, printFarm, until } from './print-test-support.ts';
import { PrintWritesOffError } from './printer-files.ts';

/**
 * Preparation spec 4 on the simulator: Tiger's runout macro switches the nozzle off before it
 * pauses; the farm heats it for the person on the way and takes the heat back only as P4.3 allows.
 */

let farm: PrintFarm;
let tiger: string;
let sim: MoonrakerSim;
let dispatcher: MoonrakerDispatcher;

const FILE = 'Laser mouse x6.gcode';
const view = () => farm.t.farm.view(tiger);
const nozzle = () => view()?.snapshot.heaters.find((heater) => heater.id === 'extruder');

async function rows(purpose: string) {
  return farm.t.bookStore.database
    .selectFrom('heater_actions')
    .select(['heater', 'heater_kind', 'found_c', 'set_c', 'user_id', 'via'])
    .where('printer_id', '=', tiger)
    .where('purpose', '=', purpose)
    .orderBy('set_at')
    .execute();
}

beforeAll(async () => {
  farm = await printFarm();
  ({ id: tiger, sim } = await farm.addPrinter('Tiger', {}, undefined, (s) => {
    s.files.put(FILE, new Uint8Array(Buffer.from('G1 X1\nG1 X2\n')));
    s.setPauseMacroHeaterOff(true);
    s.setFilament(true);
  }));
  ({ dispatcher } = farm.services());
});

afterAll(async () => {
  await farm?.close();
});

/** Tiger runs out: its macro sets the nozzle to 0 and pauses. */
async function runOut(): Promise<void> {
  farm.t.clock.advance(60_000);
  sim.setFilament(false);
  await until('the runout pause', () => view()?.pauseCause === 'runout' && nozzle()?.target === 0);
  farm.t.clock.advance(1000);
}

/** Tiger prints a new job at 220 °C on a cleared plate, then runs out. */
async function runout(): Promise<void> {
  if (view()?.snapshot.job.state !== 'standby') {
    sim.finishPrint('cancelled');
    await until('no job', () => !['paused', 'printing'].includes(view()?.snapshot.job.state ?? ''));
  }
  await farm.t.farm.clearPlates([tiger], { userId: null, via: 'web' });
  await farm.t.farm.clearNeedsCheck([tiger], { userId: null, via: 'web' });
  sim.setFilament(true);
  sim.startPrint(FILE);
  sim.setStatus({ extruder: { target: 220 } });
  await until(
    'printing at 220',
    () => view()?.snapshot.job.state === 'printing' && nozzle()?.target === 220,
  );
  await runOut();
}

describe('a paused nozzle heated for a visit', () => {
  beforeEach(async () => {
    await runout();
    sim.sentScripts.length = 0;
  });

  it('sets 220 with SET_HEATER_TEMPERATURE, never TURN_OFF_HEATERS, and records it', async () => {
    const heat = await dispatcher.setNozzle(tiger, 'extruder', 220);
    expect(heat).toMatchObject({ printerId: tiger, heater: 'extruder', setC: 220, foundC: 0 });
    await until('the nozzle at 220', () => nozzle()?.target === 220);
    expect(sim.sentScripts).toContain('SET_HEATER_TEMPERATURE HEATER=extruder TARGET=220');
    expect(sim.sentScripts.some((script) => script.includes('TURN_OFF_HEATERS'))).toBe(false);
    expect((await rows('visit_prep')).at(-1)).toMatchObject({
      heater: 'extruder',
      heater_kind: 'nozzle',
      found_c: '0',
      set_c: '220',
      user_id: null,
      via: null,
    });
  });

  it('takes it back to 0 while paused and still at 220', async () => {
    const heat = await dispatcher.setNozzle(tiger, 'extruder', 220);
    await until('the nozzle at 220', () => nozzle()?.target === 220);
    expect(await dispatcher.takeNozzleBack(heat, false)).toBe('set');
    await until('the nozzle at 0', () => nozzle()?.target === 0);
    expect(sim.sentScripts).toContain('SET_HEATER_TEMPERATURE HEATER=extruder TARGET=0');
    expect(sim.sentScripts.some((script) => script.includes('TURN_OFF_HEATERS'))).toBe(false);
    expect((await rows('take_back')).at(-1)).toMatchObject({ found_c: '220', set_c: '0' });
  });

  it('leaves 235 that a person set', async () => {
    const heat = await dispatcher.setNozzle(tiger, 'extruder', 220);
    sim.setStatus({ extruder: { target: 235 } });
    await until('the nozzle at 235', () => nozzle()?.target === 235);
    expect(await dispatcher.takeNozzleBack(heat, false)).toBe('left');
    expect(nozzle()?.target).toBe(235);
  });

  it('leaves the heat to the person once the spool was replaced', async () => {
    const heat = await dispatcher.setNozzle(tiger, 'extruder', 220);
    await until('the nozzle at 220', () => nozzle()?.target === 220);
    expect(await dispatcher.takeNozzleBack(heat, true)).toBe('left');
    expect(nozzle()?.target).toBe(220);
  });

  it('leaves a printer that resumed', async () => {
    const heat = await dispatcher.setNozzle(tiger, 'extruder', 220);
    await until('the nozzle at 220', () => nozzle()?.target === 220);
    sim.setFilament(true);
    sim.resumePrint();
    await until('printing again', () => view()?.snapshot.job.state === 'printing');
    expect(await dispatcher.takeNozzleBack(heat, false)).toBe('left');
    expect(nozzle()?.target).toBe(220);
  });

  it('leaves a later pause alone, even at the same target', async () => {
    const heat = await dispatcher.setNozzle(tiger, 'extruder', 220);
    await until('the nozzle at 220', () => nozzle()?.target === 220);
    sim.setFilament(true);
    sim.resumePrint();
    await until('printing again', () => view()?.snapshot.job.state === 'printing');
    sim.setStatus({ extruder: { target: 220 } });
    await runOut();
    sim.setStatus({ extruder: { target: 220 } });
    await until('the nozzle at 220', () => nozzle()?.target === 220);
    expect(await dispatcher.takeNozzleBack(heat, false)).toBe('left');
    expect(nozzle()?.target).toBe(220);
  });

  it('heats a print found at 0 after the command again, and warns', async () => {
    const heat = await dispatcher.setNozzle(tiger, 'extruder', 220);
    await until('the nozzle at 220', () => nozzle()?.target === 220);
    expect(await dispatcher.takeNozzleBack(heat, false)).toBe('set');
    await until('the nozzle at 0', () => nozzle()?.target === 0);
    // The person resumed at the printer just as the farm cooled the nozzle back.
    sim.setFilament(true);
    sim.resumePrint();
    await until('the nozzle at 220 again', () => nozzle()?.target === 220);
    await until('the warning', () =>
      (view()?.warnings ?? []).some((w) => w.condition === 'nozzle_reset_while_printing'),
    );
    sim.finishPrint('complete');
    await until(
      'the warning to close',
      () => !(view()?.warnings ?? []).some((w) => w.condition === 'nozzle_reset_while_printing'),
    );
  });

  it('a printer outside PB_PRINT_WRITE_HOSTS is never heated', async () => {
    const { dispatcher: closed } = farm.services(async () => false);
    await expect(closed.setNozzle(tiger, 'extruder', 220)).rejects.toBeInstanceOf(
      PrintWritesOffError,
    );
    expect(sim.sentScripts).toEqual([]);
  });
});
