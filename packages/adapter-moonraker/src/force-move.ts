import {
  FORCE_MOVE_ACCEL_MM_S2,
  FORCE_MOVE_MM_S,
  type ForceMoveBlock,
  type ForceMoveOffer,
  isForceMoveStep,
  type MoveAxis,
} from '@plastic-barrel/core';
import type { GcodeStep } from './write-guard.ts';

/** A motor that takes part in a move of an axis, turned the same way as the axis or back. */
interface Motor {
  stepper: string;
  direction: 1 | -1;
}

/** What a printer's config says about moving its axes motor by motor. */
export interface ForceMotion {
  offer: ForceMoveOffer;
  /** The motors of each axis; empty for an axis that is not offered. */
  motors: Record<MoveAxis, Motor[]>;
}

/** How far one motor turns before the next one of the same move, in mm. */
const TURN_MM = 0.5;

/** Kinematics whose Z motors move Z and nothing else, as Klipper's `stepper_z` rails do. */
const PLAIN_Z: ReadonlySet<unknown> = new Set([
  'cartesian',
  'corexy',
  'hybrid_corexy',
  'ratos_hybrid_corexy',
]);

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

/**
 * Reads from Klipper's settings which axes `FORCE_MOVE` can move and with which motors. The command
 * turns one motor: on a CoreXY both `stepper_x` (X + Y) and `stepper_y` (X - Y) move the head
 * (`klippy/kinematics/corexy.py`), so an axis there takes both.
 */
export function forceMotionFrom(settings: Record<string, unknown>): ForceMotion {
  const kinematics = record(settings.printer).kinematics;
  const steppers = (axis: 'x' | 'y' | 'z') =>
    Object.keys(settings)
      .filter((name) => new RegExp(`^stepper_${axis}\\d*$`).test(name))
      .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  const [x, y, z] = [steppers('x'), steppers('y'), steppers('z')];
  const heads =
    settings.dual_carriage === undefined
      ? null
      : String(record(settings.dual_carriage).axis ?? 'x').toUpperCase();

  const flat = (axis: 'X' | 'Y'): ForceMoveBlock | null => {
    if (heads === axis) return 'two_heads';
    const own = kinematics === 'corexy' ? [x, y] : [axis === 'X' ? x : y];
    if (own.some((motors) => motors.length > 1)) return 'several_motors';
    const known = kinematics === 'cartesian' || kinematics === 'corexy';
    return known && own.every((motors) => motors.length === 1) ? null : 'unknown_kinematics';
  };
  const axes: ForceMoveOffer['axes'] = {
    X: flat('X'),
    Y: flat('Y'),
    Z: PLAIN_Z.has(kinematics) && z.length > 0 ? null : 'unknown_kinematics',
  };

  const forward = (names: string[]): Motor[] =>
    names.map((stepper) => ({ stepper, direction: 1 as const }));
  const back = (names: string[]): Motor[] =>
    names.map((stepper) => ({ stepper, direction: -1 as const }));
  const corexy = kinematics === 'corexy';
  return {
    offer: {
      enabled: record(settings.force_move).enable_force_move === true,
      axes,
    },
    motors: {
      X: axes.X === null ? forward(corexy ? [...x, ...y] : x) : [],
      Y: axes.Y === null ? (corexy ? [...forward(x), ...back(y)] : forward(y)) : [],
      Z: axes.Z === null ? forward(z) : [],
    },
  };
}

/**
 * The commands that move an axis by a distance of the list. An axis of several motors goes in turns
 * of at most half a millimetre each, so the bed never tilts and the head never leaves its line by
 * more. Empty when the printer cannot move the axis this way or the distance is not on the list.
 */
export function forceMoveSteps(
  motion: ForceMotion,
  axis: MoveAxis,
  distanceMm: number,
): GcodeStep[] {
  const motors = motion.motors[axis];
  if (!motion.offer.enabled || !isForceMoveStep(axis, distanceMm)) return [];
  const turns = motors.length > 1 ? Math.ceil(Math.abs(distanceMm) / TURN_MM) : 1;
  return Array.from({ length: turns }, () =>
    motors.map(
      ({ stepper, direction }): GcodeStep => ({
        kind: 'force_move',
        stepper,
        distanceMm: (direction * distanceMm) / turns,
        velocityMmS: FORCE_MOVE_MM_S[axis],
        accelMmS2: FORCE_MOVE_ACCEL_MM_S2,
      }),
    ),
  ).flat();
}
