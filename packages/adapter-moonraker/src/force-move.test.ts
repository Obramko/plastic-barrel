import { describe, expect, it } from 'vitest';
import { forceMotionFrom, forceMoveSteps } from './force-move.ts';
import { stepLine } from './write-guard.ts';

/** Klipper's settings of a printer: its kinematics, its motors and what else a test adds. */
function settings(kinematics: string, steppers: string[], more: Record<string, unknown> = {}) {
  return {
    printer: { kinematics },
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
  return forceMoveSteps(forceMotionFrom(config), axis, distanceMm).map(stepLine);
}

describe('which axes FORCE_MOVE can move', () => {
  const axes = (config: Record<string, unknown>) => forceMotionFrom(config).offer.axes;

  it('all three on a cartesian and a CoreXY printer', () => {
    expect(axes(settings('cartesian', XYZ))).toEqual({ X: null, Y: null, Z: null });
    expect(axes(settings('corexy', [...XYZ, 'stepper_z1', 'stepper_z2']))).toEqual({
      X: null,
      Y: null,
      Z: null,
    });
  });

  it('not X or Y with several motors on the axis, but Z', () => {
    expect(axes(settings('cartesian', [...XYZ, 'stepper_y1', 'stepper_z1']))).toEqual({
      X: null,
      Y: 'several_motors',
      Z: null,
    });
    // On a CoreXY both belts move the head either way, so a second motor on one blocks both axes.
    expect(axes(settings('corexy', [...XYZ, 'stepper_x1']))).toEqual({
      X: 'several_motors',
      Y: 'several_motors',
      Z: null,
    });
  });

  it('not the axis two heads share', () => {
    expect(axes(settings('cartesian', XYZ, { dual_carriage: { axis: 'x' } }))).toEqual({
      X: 'two_heads',
      Y: null,
      Z: null,
    });
    expect(
      axes(
        settings('ratos_hybrid_corexy', [...XYZ, 'stepper_y1', 'stepper_z1'], {
          dual_carriage: { axis: 'x' },
        }),
      ),
    ).toEqual({ X: 'two_heads', Y: 'several_motors', Z: null });
  });

  it('only Z on a hybrid CoreXY, and nothing on kinematics it does not know', () => {
    expect(axes(settings('hybrid_corexy', XYZ))).toEqual({
      X: 'unknown_kinematics',
      Y: 'unknown_kinematics',
      Z: null,
    });
    const none = {
      X: 'unknown_kinematics',
      Y: 'unknown_kinematics',
      Z: 'unknown_kinematics',
    };
    expect(axes(settings('delta', ['stepper_a', 'stepper_b', 'stepper_c']))).toEqual(none);
    expect(axes({})).toEqual(none);
  });

  it('says whether Klipper has the command', () => {
    const enabled = (config: Record<string, unknown>) => forceMotionFrom(config).offer.enabled;
    expect(enabled(settings('cartesian', XYZ))).toBe(true);
    expect(enabled(settings('cartesian', XYZ, { force_move: { enable_force_move: false } }))).toBe(
      false,
    );
    expect(enabled(settings('cartesian', XYZ, { force_move: undefined }))).toBe(false);
  });
});

describe('the commands of a forced move', () => {
  it('one motor goes the whole way at once', () => {
    expect(lines(settings('cartesian', XYZ), 'Z', 10)).toEqual([
      'FORCE_MOVE STEPPER=stepper_z DISTANCE=10 VELOCITY=5 ACCEL=100',
    ]);
    expect(lines(settings('cartesian', XYZ), 'X', -0.1)).toEqual([
      'FORCE_MOVE STEPPER=stepper_x DISTANCE=-0.1 VELOCITY=10 ACCEL=100',
    ]);
  });

  it('several Z motors take turns of half a millimetre', () => {
    const config = settings('corexy', [...XYZ, 'stepper_z1', 'stepper_z2']);
    expect(lines(config, 'Z', 1)).toEqual(
      ['stepper_z', 'stepper_z1', 'stepper_z2', 'stepper_z', 'stepper_z1', 'stepper_z2'].map(
        (name) => `FORCE_MOVE STEPPER=${name} DISTANCE=0.5 VELOCITY=5 ACCEL=100`,
      ),
    );
    expect(lines(config, 'Z', 10)).toHaveLength(60);
    expect(lines(config, 'Z', 0.1)).toHaveLength(3);
  });

  it('a CoreXY head moves along X with both motors one way, along Y with one of them back', () => {
    const config = settings('corexy', XYZ);
    const line = (motor: string, distance: number) =>
      `FORCE_MOVE STEPPER=stepper_${motor} DISTANCE=${distance} VELOCITY=10 ACCEL=100`;
    expect(lines(config, 'X', 0.1)).toEqual([line('x', 0.1), line('y', 0.1)]);
    expect(lines(config, 'Y', -1)).toEqual([
      line('x', -0.5),
      line('y', 0.5),
      line('x', -0.5),
      line('y', 0.5),
    ]);
  });

  it('no command for an axis it cannot move, a distance off the list or a printer without it', () => {
    expect(lines(settings('hybrid_corexy', XYZ), 'X', 1)).toEqual([]);
    expect(lines(settings('cartesian', XYZ), 'Z', -10)).toEqual([]);
    expect(lines(settings('cartesian', XYZ), 'X', 50)).toEqual([]);
    expect(lines(settings('cartesian', XYZ, { force_move: undefined }), 'Z', 1)).toEqual([]);
  });
});
