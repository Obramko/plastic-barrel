import type { BlockedStretch } from '../blocks/model.ts';
import type { MeasurementNeed } from './model.ts';

/** Why a due bed measurement did not go in front of the plate (bed level 6.2, 6.3, 6.7). */
export type MeasurementSkip = 'would_add_idle' | 'deadline_at_risk' | 'block' | 'waiting_for_power';

export interface MeasurementPlacement {
  need: MeasurementNeed;
  /** When the measurement's heat-up could hold power: its slot. */
  at: Date;
  now: Date;
  /** The printer's blocked stretches. */
  stretches: BlockedStretch[];
  /** The chosen plate belongs to an order whose forecast misses its deadline. */
  deadlineAtRisk: boolean;
  /**
   * Whether the plate played after the measurement is still cleared at the visit that would clear
   * it anyway; null when nothing follows (a printer with nothing to print).
   */
  sameVisit: boolean | null;
}

/**
 * Whether a due measurement goes first (scheduler spec 3.4 step 5, bed level 6.2 to 6.7). It fills
 * free time only: it is placed when the plate after it still reaches the same visit. It never goes
 * in front of an order at risk, never into a block that forbids measurements, and never waits for
 * power. A forced measurement (bed level 6.5) may add idle time, go in front of an order at risk and
 * wait for its power slot; a block that forbids it still stops it.
 */
export function placeMeasurement(
  placement: MeasurementPlacement,
): { placed: { at: Date; endsAt: Date } } | { skipped: MeasurementSkip } {
  const { need, at, now, stretches } = placement;
  const endsAt = new Date(at.getTime() + (need.heatUpS + need.expectedS) * 1000);
  if (placement.deadlineAtRisk && !need.forced) return { skipped: 'deadline_at_risk' };
  const forbidden = stretches.some(
    (stretch) =>
      !stretch.policy.measurementsAllowed &&
      stretch.from.getTime() < endsAt.getTime() &&
      (stretch.to === null || stretch.to.getTime() > at.getTime()),
  );
  if (forbidden) return { skipped: 'block' };
  if (at.getTime() > now.getTime() && !need.forced) return { skipped: 'waiting_for_power' };
  if (placement.sameVisit === false && !need.forced) return { skipped: 'would_add_idle' };
  return { placed: { at, endsAt } };
}
