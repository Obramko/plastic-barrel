/** An axis a person moves the toolhead along. */
export type MoveAxis = 'X' | 'Y' | 'Z';

/**
 * The distances a person moves the toolhead by, in millimetres, either way (spec 2.6). Klipper
 * refuses a move on an axis that is not homed or out of its range itself.
 */
export const MOVE_STEPS_MM: Readonly<Record<MoveAxis, readonly number[]>> = {
  X: [0.1, 1, 10, 50],
  Y: [0.1, 1, 10, 50],
  Z: [0.1, 1, 10],
};

/** How fast a person's move runs, in millimetres a minute. */
export const MOVE_FEED_MM_MIN: Readonly<Record<MoveAxis, number>> = { X: 6000, Y: 6000, Z: 600 };

/** The fastest move the printer takes from the farm, in millimetres a minute. */
export const MAX_MOVE_FEED_MM_MIN: Readonly<Record<MoveAxis, number>> = {
  X: 12_000,
  Y: 12_000,
  Z: 1200,
};

/** The steps of one babystep, in millimetres, either way (spec 2.6). */
export const BABYSTEP_STEPS_MM: readonly number[] = [0.01, 0.025, 0.05];

/** The largest Z offset babysteps build up over one print, in millimetres, either way. */
export const MAX_BABYSTEP_TOTAL_MM = 1;

/** Whether a distance is one of the move steps of an axis, either way. */
export function isMoveStep(axis: MoveAxis, distanceMm: number): boolean {
  return MOVE_STEPS_MM[axis].includes(Math.abs(distanceMm));
}

/** Whether an adjustment is one of the babystep steps, either way. */
export function isBabystep(adjustMm: number): boolean {
  return BABYSTEP_STEPS_MM.includes(Math.abs(adjustMm));
}
