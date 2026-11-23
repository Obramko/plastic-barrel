import type { VisitValues } from '../visit.ts';

/** The values of the planner, and how long a spool change takes (scheduler spec 4.3, H13). */
export type EngineValues = VisitValues & {
  /** The longest time a person needs to change a spool. */
  spoolChangeMaxS: number;
  /**
   * What one visit to the printers is worth, in seconds of printer idle time (scheduler spec
   * 18.2). Absent or 0: visits are free.
   */
  visitCostS?: number;
};

/**
 * What a person does at a printer in the walk of a visit (scheduler spec 4.13): clear its plate (or
 * check it), change the spool of a print paused for one, or look at a print paused for a reason the
 * farm does not know as a runout.
 */
export type WalkKind = 'clear' | 'spool_change' | 'look';

/** A planned visit at one location (spec 3.12, scheduler spec 4.3). */
export interface SchedulerVisit {
  locationId: string;
  opensAt: Date;
  /** When the person is called: the visit's time; every clear time of the visit follows it. */
  at: Date;
  windowEndsAt: Date | null;
  /** The last ready time the visit can take (`PlannedVisit.latestAt`). */
  latestAt: Date;
  /** The people present at `at`; empty for the staffed hours (H33). */
  userIds: string[];
  /** What the person does, in walk order. */
  printers: Array<{
    printerId: string;
    action: WalkKind;
    readyAt: Date;
    doneAt: Date;
  }>;
}
