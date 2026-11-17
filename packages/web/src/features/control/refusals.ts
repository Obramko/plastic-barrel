import { useLingui } from '@lingui/react/macro';
import type { ControlActionName } from './queries.ts';

/**
 * Refusals that hold for the whole printer rather than one action: the tab says them once at the top
 * and greys every control without a line of its own.
 */
export const PRINTER_REFUSALS: ReadonlySet<string> = new Set([
  'offline',
  'not_ready',
  'start_in_progress',
  'action_in_progress',
  'action_waiting',
  'stop_in_progress',
  'print_writes_off',
]);

/** Why the whole printer takes no action now, as one sentence; null for any other code. */
export function usePrinterRefusalText(): (code: string | null | undefined) => string | null {
  const { t } = useLingui();
  return (code) => {
    switch (code) {
      case 'offline':
        return t`The printer is offline, so it takes no action from here.`;
      case 'not_ready':
        return t`Klipper on this printer is not ready, so it takes no action from here.`;
      case 'start_in_progress':
        return t`A print is being started on this printer. The controls wait until it runs.`;
      case 'action_in_progress':
        return t`Another action is under way on this printer. The controls wait until it is done.`;
      case 'action_waiting':
        return t`Klipper is still running a command, and a pause or cancel waits for it. The controls wait until it ends.`;
      case 'stop_in_progress':
        return t`An emergency stop or a restart is finishing. The controls come back in a moment.`;
      case 'print_writes_off':
        return t`This server may not write to this printer, so it takes no action from here.`;
      default:
        return null;
    }
  };
}

/** The actions that need an idle printer and say so in the same words. */
const IDLE_ONLY: ReadonlySet<ControlActionName> = new Set([
  'level',
  'bed_mesh',
  'screws_tilt',
  'save_config',
  'macro',
]);

/**
 * Why one action is refused now, as the line under its control (printer control spec 12.4): the
 * job's state and what it would do to the print. Null when it is allowed or the refusal belongs to
 * the whole printer.
 */
export function useRefusalText(): (
  action: ControlActionName,
  code: string | null | undefined,
) => string | null {
  const { t } = useLingui();
  return (action, code) => {
    if (code == null || PRINTER_REFUSALS.has(code)) return null;
    if (code === 'needs_check') return t`Waits for a check: mark the printer as checked first`;
    if (code === 'nothing_to_save') return t`Nothing to save: the Z offset is unchanged`;
    if (code === 'no_print') return t`Only during a print`;
    if (code === 'printing') {
      if (action === 'move') return t`Printing: moves are not available`;
      if (action === 'cool_down') {
        return t`Printing: the heaters stay on until the print ends; set a target for one instead`;
      }
      if (IDLE_ONLY.has(action)) return t`Printing: only when the printer is idle`;
      return t`Printing: not available`;
    }
    if (code === 'paused') {
      if (action === 'home') return t`Paused: the nozzle would come down on the print`;
      if (action === 'motors_off') return t`Paused: the head would lose its place`;
      if (IDLE_ONLY.has(action)) return t`Paused: only when the printer is idle`;
      return t`Paused: not available`;
    }
    return t`Not available now`;
  };
}
