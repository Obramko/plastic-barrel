import {
  type Clock,
  type FarmRuntime,
  farmWaitHeat,
  type PrinterView,
  preparationHeat,
} from '@plastic-barrel/core';

export interface PreparationHeatDeps {
  farm: Pick<FarmRuntime, 'printerSettings' | 'preparedAt'>;
  clock: Clock;
  /**
   * The bed targets the farm holds on a printer (`MoonrakerDispatcher.ourBedTargets`); no heat
   * counts as a wait's when left out.
   */
  bedTargets?: (printerId: string) => ReadonlyMap<string, number> | null;
}

/**
 * Whether the heat on a printer is the farm's own, set while it waits for the rest of its visit
 * (rethink spec 7.3a, `farmWaitHeat`): the printer stays ready, and the start goes on over it.
 */
export function waitHeat(deps: PreparationHeatDeps, view: PrinterView, openRun: boolean): boolean {
  return farmWaitHeat(view, openRun, deps.bedTargets?.(view.id) ?? null);
}

/**
 * Whether the heat on a printer is its own preparation for a print that the farm may start over
 * (F139, farm printer config 7.10): the printer has the quirk "Starting from the printer's screen
 * prepares the print" and wrote "print prepared" a short while ago (`preparationHeat`). A Creality
 * printer prepares every file a person starts on its screen, "Cleared" and "Cleared, repeat"
 * included, and leaves that heat on, so a start of the farm's own goes on over it. `openRun` says
 * whether the printer has an open run of the farm's; heat behind one is no preparation's.
 */
export function screenPreparationHeat(
  deps: PreparationHeatDeps,
  view: PrinterView,
  openRun: boolean,
): boolean {
  const { farm, clock } = deps;
  if (farm.printerSettings(view.id)?.quirkScreenPrepares.value !== 'on') return false;
  return preparationHeat(view, openRun, farm.preparedAt(view.id), clock.now());
}
