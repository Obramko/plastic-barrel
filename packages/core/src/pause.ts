import {
  type CurrentPause,
  decidesSight,
  type JobSnapshot,
  type PrinterRuntime,
  type PrinterSnapshot,
} from './printer.ts';

/** How far the print time of a paused job may move and still be the same pause: rounding. */
const SAME_PAUSE_TOLERANCE_S = 1;

export interface PauseStep {
  /** `next` with its pause brought up to date. */
  runtime: PrinterRuntime;
  /** The job went into pause with this snapshot: notify. */
  began: boolean;
  /** The pause that ended with this snapshot, to write to the printer log; null when none did. */
  ended: CurrentPause | null;
}

/**
 * Steps the current pause after `applySnapshot` turned `previous` into `next` (spec 4.8.7). Only a
 * snapshot online with Klipper ready changes it, as only such a snapshot changes the job state. A
 * pause first seen on a job already stored as paused began before the pause was recorded: it is
 * timed from now and notifies nothing, so an update of the server does not announce old pauses. A
 * known cause stays, even when a later snapshot shows none (a PAUSE macro that switched its sensor
 * off, spec 4.10.7), but only while the same pause lasts: a paused job on another file or at another
 * print time ran on and paused again while nobody watched. That still counts as one pause (4.8.7),
 * but the kept cause was about the earlier stop, so the pause takes the snapshot's cause instead.
 */
export function stepPause(
  previous: PrinterRuntime,
  next: PrinterRuntime,
  snapshot: PrinterSnapshot,
  now: Date,
): PauseStep {
  const unchanged = { runtime: next, began: false, ended: null };
  if (!decidesSight(snapshot)) return unchanged;
  const { job } = snapshot;
  const seen: CurrentPause = {
    since: now,
    cause: job.pauseCause,
    filename: job.filename,
    printDurationS: job.printDurationS,
  };
  if (next.lastJobState === 'paused') {
    const kept = next.pause;
    if (previous.lastJobState !== 'paused') {
      return { ...unchanged, runtime: { ...next, pause: seen }, began: true };
    }
    if (kept === null) return { ...unchanged, runtime: { ...next, pause: seen } };
    if (!samePause(kept, job)) {
      return { ...unchanged, runtime: { ...next, pause: { ...seen, since: kept.since } } };
    }
    const learnt = kept.filename === null || kept.printDurationS === null;
    if ((kept.cause === null && seen.cause !== null) || (learnt && seen.filename !== null)) {
      const pause = {
        ...kept,
        cause: kept.cause ?? seen.cause,
        ...(learnt ? { filename: seen.filename, printDurationS: seen.printDurationS } : {}),
      };
      return { ...unchanged, runtime: { ...next, pause } };
    }
    return unchanged;
  }
  if (next.pause !== null) {
    return { ...unchanged, runtime: { ...next, pause: null }, ended: next.pause };
  }
  return unchanged;
}

/**
 * Whether a paused job is the kept pause: the same file at the same print time, give or take
 * rounding. When either side does not know the file or the print time, it cannot tell and takes
 * the pause as the same, as the farm did before it kept them.
 */
function samePause(pause: CurrentPause, job: JobSnapshot): boolean {
  if (pause.filename === null || pause.printDurationS === null) return true;
  if (job.filename === null || job.printDurationS === null) return true;
  return (
    job.filename === pause.filename &&
    Math.abs(job.printDurationS - pause.printDurationS) <= SAME_PAUSE_TOLERANCE_S
  );
}

/**
 * The snapshot with the cause of the current pause filled in when its readings show none, as after a
 * restart once a PAUSE macro has switched the sensor off (spec 4.10.7). A cause of the snapshot's
 * own always wins; a snapshot without a paused job, or with no known cause, comes back as it is.
 */
export function withPauseCause(
  snapshot: PrinterSnapshot,
  pause: CurrentPause | null,
): PrinterSnapshot {
  const { job } = snapshot;
  if (job.state !== 'paused' || job.pauseCause !== null || pause?.cause == null) return snapshot;
  return { ...snapshot, job: { ...job, pauseCause: pause.cause } };
}
