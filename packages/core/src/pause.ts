import {
  type CurrentPause,
  decidesSight,
  type PrinterRuntime,
  type PrinterSnapshot,
} from './printer.ts';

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
 * off, spec 4.10.7).
 */
export function stepPause(
  previous: PrinterRuntime,
  next: PrinterRuntime,
  snapshot: PrinterSnapshot,
  now: Date,
): PauseStep {
  const unchanged = { runtime: next, began: false, ended: null };
  if (!decidesSight(snapshot)) return unchanged;
  const cause = snapshot.job.pauseCause;
  if (next.lastJobState === 'paused') {
    if (previous.lastJobState !== 'paused') {
      return { ...unchanged, runtime: { ...next, pause: { since: now, cause } }, began: true };
    }
    if (next.pause === null) {
      return { ...unchanged, runtime: { ...next, pause: { since: now, cause } } };
    }
    if (next.pause.cause === null && cause !== null) {
      return { ...unchanged, runtime: { ...next, pause: { ...next.pause, cause } } };
    }
    return unchanged;
  }
  if (next.pause !== null) {
    return { ...unchanged, runtime: { ...next, pause: null }, ended: next.pause };
  }
  return unchanged;
}
