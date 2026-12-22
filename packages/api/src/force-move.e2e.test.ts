import type { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type PrintFarm, printFarm, until } from './print-test-support.ts';

let farm: PrintFarm;
let operator: string;
/** A CoreXY printer with three Z motors and force moves switched on. */
let tiger: { id: string; sim: MoonrakerSim };
/** A cartesian printer whose config lacks `enable_force_move`. */
let mittens: { id: string; sim: MoonrakerSim };

const post = (id: string, action: string, payload?: Record<string, unknown>) =>
  farm.t.app.inject({
    method: 'POST',
    url: `/api/printers/${id}/${action}`,
    cookies: { pb_session: operator },
    ...(payload === undefined ? {} : { payload }),
  });
const get = async (id: string, what: string) =>
  (
    await farm.t.app.inject({
      method: 'GET',
      url: `/api/printers/${id}/${what}`,
      cookies: { pb_session: operator },
    })
  ).json();

beforeAll(async () => {
  farm = await printFarm();
  await farm.t.createUser('bob', 'purr-purr-purr', ['operator']);
  operator = await farm.t.login('bob', 'purr-purr-purr');
  tiger = await farm.addPrinter('Tiger', {}, undefined, (sim) =>
    sim.addMotion({
      kinematics: 'corexy',
      steppers: ['stepper_x', 'stepper_y', 'stepper_z', 'stepper_z1', 'stepper_z2'],
      forceMove: true,
    }),
  );
  mittens = await farm.addPrinter('Mittens', {}, undefined, (sim) =>
    sim.addMotion({ kinematics: 'cartesian' }),
  );
}, 60_000);

afterAll(async () => {
  await farm?.close();
});

describe('moving an axis that is not homed', () => {
  it('moves every motor of the axis, leaves it not homed and logs who did it', async () => {
    await farm.t.farm.setMode(tiger.id, 'auto');
    const before = await get(tiger.id, 'control');
    expect(before).toMatchObject({
      homedAxes: '',
      forceMove: { enabled: true, axes: { X: null, Y: null, Z: null } },
      steps: { forceMoveMm: { Z: [-1, -0.1, 0.1, 1, 10] } },
    });
    expect(before.actions.force_move).toBeNull();
    for (const distanceMm of [10, -1]) {
      const moved = await post(tiger.id, 'force-move', { axis: 'Z', distanceMm });
      expect(moved.statusCode).toBe(204);
    }
    expect(tiger.sim.forcedMm).toEqual({ stepper_z: 9, stepper_z1: 9, stepper_z2: 9 });
    expect((await get(tiger.id, 'control')).homedAxes).toBe('');
    expect((await post(tiger.id, 'move', { axis: 'Z', distanceMm: 1 })).statusCode).toBe(502);
    const log = (await get(tiger.id, 'log')) as Array<{ condition: string }>;
    expect(log.filter((entry) => entry.condition === 'force_moved')).toEqual([
      expect.objectContaining({ subject: 'bob', message: 'Z +9', via: 'web', failed: false }),
    ]);
    expect(farm.t.farm.view(tiger.id)).toMatchObject({
      mode: 'manual',
      manualBy: { name: 'bob', action: 'force_move' },
    });
  });

  it('refuses a step towards the bed that is too long, and a homed axis', async () => {
    const down = await post(tiger.id, 'force-move', { axis: 'Z', distanceMm: -10 });
    expect([down.statusCode, down.json().code]).toEqual([409, 'not_a_step']);
    await post(tiger.id, 'home');
    const homed = await post(tiger.id, 'force-move', { axis: 'Z', distanceMm: 10 });
    expect([homed.statusCode, homed.json().code]).toEqual([409, 'axis_homed']);
    await post(tiger.id, 'motors-off');
  });

  it('refuses it while a print runs or is paused', async () => {
    tiger.sim.files.put('wand.gcode', new Uint8Array(1));
    tiger.sim.startPrint('wand.gcode');
    const job = () => farm.t.farm.view(tiger.id)?.snapshot.job.state;
    await until('printing', () => job() === 'printing');
    const code = async () =>
      (await post(tiger.id, 'force-move', { axis: 'Z', distanceMm: 1 })).json().code;
    expect(await code()).toBe('printing');
    await post(tiger.id, 'pause');
    await until('paused', () => job() === 'paused');
    expect(await code()).toBe('paused');
  });

  it('says so when Klipper has it switched off, and sends nothing', async () => {
    const control = await get(mittens.id, 'control');
    expect(control.forceMove).toEqual({ enabled: false, axes: { X: null, Y: null, Z: null } });
    const refused = await post(mittens.id, 'force-move', { axis: 'Z', distanceMm: 1 });
    expect([refused.statusCode, refused.json().code]).toEqual([409, 'force_move_off']);
    expect(mittens.sim.sentScripts).toEqual([]);
  });
});
