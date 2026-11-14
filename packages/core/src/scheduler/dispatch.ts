import type { PrinterView } from '../hooks.ts';
import { readyForCommand } from '../printer.ts';

/**
 * The steps of a dispatch job at which it sends the printer something (M3 plan Task 7.4): before
 * it opens the run, before the upload, before the pre-heat and right before the print.
 */
export type DispatchStep = 'open' | 'upload' | 'preheat' | 'start';

/** What `dispatchRefusal` reads of a printer. */
export type DispatchView = Pick<PrinterView, 'mode' | 'needsCheck' | 'state' | 'snapshot'>;

/** Why the scheduler may not act on a printer, as `dispatchRefusal` names it. */
export type DispatchRefusal =
  | 'printer_gone'
  | 'manual'
  | 'out_of_service'
  | 'needs_check'
  | 'offline'
  | 'error'
  | 'not_cleared'
  | 'printing'
  | 'paused'
  | 'heating_by_hand';

/** Why a printer is no longer the scheduler's to act on, as `takenFromScheduler` names it. */
export type DispatchTaken = Extract<
  DispatchRefusal,
  'printer_gone' | 'manual' | 'out_of_service' | 'needs_check'
>;

/**
 * Why the printer is no longer the scheduler's, or null while it is: it is gone, a person took it
 * into manual mode or out of service, or a check was latched on it. Unlike the rest of
 * `dispatchRefusal`, each of these holds until a person acts, so a dispatch job under way stops at
 * once on it instead of at its next command. A printer that heats or drops off for a moment is left
 * to the job, whose own wait and checks deal with it.
 */
export function takenFromScheduler(
  view: Pick<PrinterView, 'mode' | 'needsCheck'> | null,
): DispatchTaken | null {
  if (view === null) return 'printer_gone';
  if (view.mode === 'out_of_service') return 'out_of_service';
  if (view.mode !== 'auto') return 'manual';
  if (view.needsCheck !== null) return 'needs_check';
  return null;
}

/**
 * Why the scheduler may not send the printer the command of `step` now, or null when it may
 * (scheduler spec 4.1.3, M3 plan Review Focus 3). Only a printer in auto mode, without a check to
 * do, online, with its plate cleared and nothing running takes a scheduled command. Before the
 * pre-heat the printer must be cold: any bed or tool target, the farm's own included, means someone
 * or something else heats it (I1). Right before the print the beds may hold the farm's own targets
 * and nothing else (`readyForCommand`). `ourBedTargets` are the targets the farm set, by heater.
 *
 * A bed measurement has no state of its own in the printer view yet (C4); one that heats the bed
 * reads as `heating_by_hand` here, and one that runs cold is not seen.
 */
export function dispatchRefusal(
  view: DispatchView | null,
  ourBedTargets: ReadonlyMap<string, number> | null,
  step: DispatchStep,
): DispatchRefusal | null {
  if (view === null) return 'printer_gone';
  const taken = takenFromScheduler(view);
  if (taken !== null) return taken;
  const { snapshot } = view;
  if (snapshot.connection !== 'online' || snapshot.klippy !== 'ready') return 'offline';
  switch (view.state) {
    case 'offline':
      return 'offline';
    case 'error':
      return 'error';
    case 'awaiting_clear':
      return 'not_cleared';
    case 'printing':
      return 'printing';
    case 'paused':
      return 'paused';
    default:
      break;
  }
  if (snapshot.job.state === 'printing') return 'printing';
  if (snapshot.job.state === 'paused') return 'paused';
  if (step !== 'start') {
    return view.state === 'idle' ? null : 'heating_by_hand';
  }
  return readyForCommand(view, ourBedTargets) ? null : 'heating_by_hand';
}
