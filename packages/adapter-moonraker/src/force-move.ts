import {
  type ForceMoveOffer,
  isMoveStep,
  MOVE_FEED_MM_MIN,
  type MoveAxis,
} from '@plastic-barrel/core';
import type { GcodeStep } from './write-guard.ts';

/** A motor that takes part in a move of an axis, turned the same way as the axis or back. */
interface Motor {
  stepper: string;
  direction: 1 | -1;
}

/** What a printer's config says about moving its axes motor by motor. */
export interface ForceMotion extends ForceMoveOffer {
  motors: Record<MoveAxis, Motor[]>;
  /** How hard each axis speeds up, in mm/s². */
  accelMmS2: Record<MoveAxis, number>;
}

/** How far one motor turns before the next one of the same move, in mm. */
const TURN_MM = 0.5;

/** The acceleration where the config gives none, in mm/s²: Fluidd's. */
const DEFAULT_ACCEL_MM_S2 = 100;

/** Kinematics whose motors are no axes; Fluidd has no `FORCE_MOVE` switch for them either. */
const ROUND_BED: ReadonlySet<unknown> = new Set(['delta', 'polar', 'rotary_delta', 'winch']);

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

/**
 * Reads from Klipper's settings which motors `FORCE_MOVE` turns to move each axis. The command turns
 * one motor: on a CoreXY both `stepper_x` (X + Y) and `stepper_y` (X - Y) move the head
 * (`klippy/kinematics/corexy.py`), so an axis there takes both. Elsewhere an axis takes the motors
 * named after it, as in Fluidd, whether or not they move the head in a straight line. Null on a
 * printer with a round bed.
 */
export function forceMotionFrom(settings: Record<string, unknown>): ForceMotion | null {
  const printer = record(settings.printer);
  if (ROUND_BED.has(printer.kinematics)) return null;
  const motors = (axis: 'x' | 'y' | 'z', direction: 1 | -1): Motor[] => {
    const own = Object.keys(settings)
      .filter((name) => new RegExp(`^stepper_${axis}\\d*$`).test(name))
      .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
    // A motor the printer does not have is Klipper's to refuse.
    return (own.length > 0 ? own : [`stepper_${axis}`]).map((stepper) => ({ stepper, direction }));
  };
  const corexy = printer.kinematics === 'corexy';
  const accel = (value: unknown) => (typeof value === 'number' ? value : DEFAULT_ACCEL_MM_S2);
  return {
    enabled: record(settings.force_move).enable_force_move === true,
    motors: {
      X: corexy ? [...motors('x', 1), ...motors('y', 1)] : motors('x', 1),
      Y: corexy ? [...motors('x', 1), ...motors('y', -1)] : motors('y', 1),
      Z: motors('z', 1),
    },
    accelMmS2: {
      X: accel(printer.max_accel),
      Y: accel(printer.max_accel),
      Z: accel(printer.max_z_accel),
    },
  };
}

/**
 * The commands that move an axis by a distance of the list, at the speed of an ordinary move. An
 * axis of several motors goes in turns of at most half a millimetre each, so the bed never tilts and
 * the head never leaves its line by more. Empty when the printer lacks the command or the distance
 * is not on the list.
 */
export function forceMoveSteps(
  motion: ForceMotion,
  axis: MoveAxis,
  distanceMm: number,
): GcodeStep[] {
  if (!motion.enabled || !isMoveStep(axis, distanceMm)) return [];
  const motors = motion.motors[axis];
  const turns = motors.length > 1 ? Math.ceil(Math.abs(distanceMm) / TURN_MM) : 1;
  return Array.from({ length: turns }, () =>
    motors.map(
      ({ stepper, direction }): GcodeStep => ({
        kind: 'force_move',
        stepper,
        distanceMm: (direction * distanceMm) / turns,
        velocityMmS: MOVE_FEED_MM_MIN[axis] / 60,
        accelMmS2: motion.accelMmS2[axis],
      }),
    ),
  ).flat();
}
