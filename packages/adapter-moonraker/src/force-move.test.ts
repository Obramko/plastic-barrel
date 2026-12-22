import { describe, expect, it } from 'vitest';
import { forceMotionFrom, forceMoveSteps } from './force-move.ts';
import { stepLine } from './write-guard.ts';

/** Klipper's settings of a printer: its kinematics, its motors and what else a test adds. */
function settings(kinematics: string, steppers: string[], more: Record<string, unknown> = {}) {
  return {
    printer: { kinematics, max_accel: 3000, max_z_accel: 200 },
    ...Object.fromEntries(steppers.map((name) => [name, { rotation_distance: 40 }])),
    force_move: { enable_force_move: true },
    ...more,
  };
}

const XYZ = ['stepper_x', 'stepper_y', 'stepper_z'];

function lines(
  config: Record<string, unknown>,
  axis: 'X' | 'Y' | 'Z',
  distanceMm: number,
): string[] {
  const motion = forceMotionFrom(config);
  return motion === null ? [] : forceMoveSteps(motion, axis, distanceMm).map(stepLine);
}

/** The motors a move turns, in order and once each, with how far each goes in all. */
function turned(config: Record<string, unknown>, axis: 'X' | 'Y' | 'Z', distanceMm: number) {
  const total: Record<string, number> = {};
  for (const line of lines(config, axis, distanceMm)) {
    const [, stepper = '', distance = ''] = /STEPPER=(\S+) DISTANCE=(\S+)/.exec(line) ?? [];
    total[stepper] = Math.round(((total[stepper] ?? 0) + Number(distance)) * 1000) / 1000;
  }
  return total;
}

describe('whether a printer has forced moves', () => {
  it('says whether Klipper has the command', () => {
    const enabled = (config: Record<string, unknown>) => forceMotionFrom(config)?.enabled;
    expect(enabled(settings('cartesian', XYZ))).toBe(true);
    expect(enabled(settings('cartesian', XYZ, { force_move: { enable_force_move: false } }))).toBe(
      false,
    );
    expect(enabled(settings('cartesian', XYZ, { force_move: undefined }))).toBe(false);
  });

  it.each(['delta', 'polar', 'rotary_delta', 'winch'])(
    'a %s printer has none, as in Fluidd: no motor there is an axis',
    (kinematics) => {
      expect(forceMotionFrom(settings(kinematics, ['stepper_a']))).toBeNull();
    },
  );
});

describe('the commands of a forced move', () => {
  it('one motor goes the whole way at once, any step in both directions', () => {
    const config = settings('cartesian', XYZ);
    expect(lines(config, 'Z', -10)).toEqual([
      'FORCE_MOVE STEPPER=stepper_z DISTANCE=-10 VELOCITY=10 ACCEL=200',
    ]);
    expect(lines(config, 'X', 50)).toEqual([
      'FORCE_MOVE STEPPER=stepper_x DISTANCE=50 VELOCITY=100 ACCEL=3000',
    ]);
    expect(lines(config, 'Y', -0.1)).toEqual([
      'FORCE_MOVE STEPPER=stepper_y DISTANCE=-0.1 VELOCITY=100 ACCEL=3000',
    ]);
  });

  it('speeds Z up at 100 mm/s² when the config gives it no limit, as Fluidd does', () => {
    const config = settings('cartesian', XYZ, {
      printer: { kinematics: 'cartesian', max_accel: 3000 },
    });
    expect(lines(config, 'Z', 1)).toEqual([
      'FORCE_MOVE STEPPER=stepper_z DISTANCE=1 VELOCITY=10 ACCEL=100',
    ]);
  });

  it('several Z motors take turns of half a millimetre', () => {
    const config = settings('corexy', [...XYZ, 'stepper_z1', 'stepper_z2']);
    expect(lines(config, 'Z', -1)).toEqual(
      ['stepper_z', 'stepper_z1', 'stepper_z2', 'stepper_z', 'stepper_z1', 'stepper_z2'].map(
        (name) => `FORCE_MOVE STEPPER=${name} DISTANCE=-0.5 VELOCITY=10 ACCEL=200`,
      ),
    );
    expect(lines(config, 'Z', -10)).toHaveLength(60);
    expect(lines(config, 'Z', 0.1)).toHaveLength(3);
  });

  it('a CoreXY head moves along X with both motors one way, along Y with one of them back', () => {
    const config = settings('corexy', XYZ);
    const line = (motor: string, distance: number) =>
      `FORCE_MOVE STEPPER=stepper_${motor} DISTANCE=${distance} VELOCITY=100 ACCEL=3000`;
    expect(lines(config, 'X', 0.1)).toEqual([line('x', 0.1), line('y', 0.1)]);
    expect(lines(config, 'Y', -1)).toEqual([
      line('x', -0.5),
      line('y', 0.5),
      line('x', -0.5),
      line('y', 0.5),
    ]);
    expect(turned(config, 'X', 50)).toEqual({ stepper_x: 50, stepper_y: 50 });
  });

  it('several motors on X or Y take turns too', () => {
    expect(turned(settings('cartesian', [...XYZ, 'stepper_y1']), 'Y', 10)).toEqual({
      stepper_y: 10,
      stepper_y1: 10,
    });
    expect(turned(settings('corexy', [...XYZ, 'stepper_x1', 'stepper_y1']), 'Y', 10)).toEqual({
      stepper_x: 10,
      stepper_x1: 10,
      stepper_y: -10,
      stepper_y1: -10,
    });
  });

  it('moves the motor named after the axis where nothing better is known, as Fluidd does', () => {
    const heads = settings('ratos_hybrid_corexy', XYZ, { dual_carriage: { axis: 'x' } });
    expect(turned(heads, 'X', 50)).toEqual({ stepper_x: 50 });
    expect(turned(heads, 'Y', -10)).toEqual({ stepper_y: -10 });
    // Klipper answers for a motor the printer does not have.
    expect(turned(settings('deltesian', ['stepper_left', 'stepper_y']), 'X', 1)).toEqual({
      stepper_x: 1,
    });
  });

  it('no command for a distance off the list or a printer without FORCE_MOVE', () => {
    expect(lines(settings('cartesian', XYZ), 'X', 7)).toEqual([]);
    expect(lines(settings('cartesian', XYZ), 'Z', 50)).toEqual([]);
    expect(lines(settings('cartesian', XYZ, { force_move: undefined }), 'Z', 1)).toEqual([]);
  });
});
