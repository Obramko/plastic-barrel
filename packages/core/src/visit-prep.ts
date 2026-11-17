import type { PrinterView } from './hooks.ts';
import type { SlotFeed } from './printing/gcode-read.ts';
import {
  longestTarget,
  nextChangeSlot,
  type PauseChangePlan,
  type PrintRun,
  printingSlot,
} from './printing/run.ts';
import { readyEntriesOf, type VisitOptions, waitsForPerson } from './visit.ts';

/** Preparation ends this long after the person's last action at the location (preparation spec 2). */
export const PREP_IDLE_END_S = 600;
/** A printer's light goes off this long after its work is done (preparation spec 3). */
export const LIGHT_OFF_AFTER_S = 120;
/** Past this gap between the file's temperature and the job's, the lower one is used (P4.2). */
export const NOZZLE_SPREAD_C = 15;

/**
 * The printers to get ready for a visit (preparation spec 3): those that wait for a person now (a
 * plate, a pause, a check), in service, with print blocks applied as the visit's call applies them.
 * A printer that still prints stays dark until it waits.
 */
export function prepPrinters(
  views: PrinterView[],
  now: Date,
  options: Pick<VisitOptions, 'blocks' | 'blockedPrintsCall'>,
): string[] {
  const ready = new Set(readyEntriesOf(views, now, options).ready.map((entry) => entry.id));
  return views.filter((view) => ready.has(view.id) && waitsForPerson(view)).map((view) => view.id);
}

/**
 * The nozzle temperature to heat to (P4.2): the file's for the slot, else the target the job held
 * longest; the lower of the two when they are more than `NOZZLE_SPREAD_C` apart. Null when neither
 * is known.
 */
export function nozzleTarget(fileC: number | null, heldC: number | null): number | null {
  if (fileC === null) return heldC;
  if (heldC === null) return fileC;
  return Math.abs(fileC - heldC) > NOZZLE_SPREAD_C ? Math.min(fileC, heldC) : fileC;
}

/** What a run and its version say about the slots, for the temperature of the paused one. */
type HeatRun = Pick<PrintRun, 'changesPassed' | 'nozzleTargets'>;
type HeatVersion = Pick<PauseChangePlan, 'pauseChanges'> & {
  slots: Array<{ slot: number; feed?: SlotFeed; nozzleC: number | null }>;
};

/** The nozzle heater of the tool the printer names, or its only nozzle; null when unclear. */
function activeNozzle(view: PrinterView): { heater: string; tool: number } | null {
  const nozzles = view.snapshot.heaters.filter((heater) => heater.kind === 'extruder');
  const tool = view.snapshot.activeTool;
  if (tool === null) {
    const only = nozzles.length === 1 ? nozzles[0] : undefined;
    return only === undefined ? null : { heater: only.id, tool: 0 };
  }
  const heater = tool === 0 ? 'extruder' : `extruder${tool}`;
  return nozzles.some((reading) => reading.id === heater) ? { heater, tool } : null;
}

/**
 * The nozzle the farm heats for a person on the way, and to what, or null (P4.1, P4.2, R25, R28).
 * Only a pause about filament heats: a runout, a jam or a filament change. The nozzle is the
 * active tool's, since a change at a pause loads the nozzle that prints; the temperature is the
 * file's for the next slot at a filament change and for the printing slot otherwise, or what the
 * job held longest on that tool. A nozzle whose target already reaches it is left alone.
 */
export function nozzleHeat(
  view: PrinterView,
  run: HeatRun | null,
  version: HeatVersion | null,
): { heater: string; targetC: number } | null {
  const cause = view.pauseCause ?? null;
  if (view.state !== 'paused' || cause === null) return null;
  const nozzle = activeNozzle(view);
  if (nozzle === null) return null;
  let fileC: number | null = null;
  if (run !== null && version !== null) {
    const slot =
      cause === 'filament_change'
        ? nextChangeSlot(run, version)
        : printingSlot(run, version, nozzle.tool);
    fileC = version.slots.find((candidate) => candidate.slot === slot)?.nozzleC ?? null;
  }
  const targetC = nozzleTarget(fileC, run === null ? null : longestTarget(run, nozzle.tool));
  if (targetC === null) return null;
  const now = view.snapshot.heaters.find((heater) => heater.id === nozzle.heater);
  if (now !== undefined && now.target >= targetC) return null;
  return { heater: nozzle.heater, targetC };
}

/**
 * The target to set when the farm takes its heat back (P4.3), or null for nothing: the target it
 * found, only while the job is paused in the pause the farm heated, the nozzle's target is still
 * exactly the one the farm set and nobody replaced the spool since. A target anyone changed, a
 * print that resumed and a replaced spool all leave the heat as it is.
 */
export function heatBack(input: {
  samePause: boolean;
  targetNow: number;
  setC: number;
  foundC: number;
  spoolReplaced: boolean;
}): number | null {
  if (!input.samePause || input.spoolReplaced || input.targetNow !== input.setC) return null;
  return input.foundC;
}
