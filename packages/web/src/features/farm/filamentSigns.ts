import { sensorHead } from '@plastic-barrel/core';
import type { PrinterView } from '../../app/api.ts';

export type FilamentSensor = PrinterView['snapshot']['filamentSensors'][number];

/**
 * What a printer's filament sensors say of one head. `needed` is `empty` on a printer that has to
 * print, the one that calls a person. `stuck` is a paused or running print whose filament stopped
 * moving; `still` is the same reading with no print, which says nothing of whether filament is in.
 */
export type FilamentState = 'loaded' | 'empty' | 'needed' | 'stuck' | 'still' | 'off' | 'unknown';

/** The states from the one a person has to see to first to the one that asks for nothing. */
export const FILAMENT_STATE_ORDER: readonly FilamentState[] = [
  'needed',
  'stuck',
  'empty',
  'unknown',
  'still',
  'off',
  'loaded',
];

export interface FilamentSign {
  /** The head the sensors watch; null for the whole printer. */
  tool: number | null;
  state: FilamentState;
  sensors: FilamentSensor[];
}

/** Whether a print runs, or stands paused, on this head. */
function printsOn(printer: PrinterView, tool: number | null): boolean {
  const active = printer.state === 'printing' || printer.state === 'paused';
  return active && (tool === null || tool === (printer.snapshot.activeTool ?? 0));
}

/**
 * Whether an empty head has to be loaded, by the rules of "Needs you" (`attentionList`): a print is
 * on it, the last print ended on a runout, or the printer is in auto and starts nothing without it.
 * A printer in manual is empty on purpose.
 */
function needsFilament(
  printer: PrinterView,
  tool: number | null,
  lacking: readonly number[],
): boolean {
  if (printer.mode === 'out_of_service') return false;
  if (printsOn(printer, tool)) return true;
  if (printer.state === 'printing' || printer.state === 'paused') return false;
  if (tool !== null) return printer.mode === 'auto' && lacking.includes(tool);
  const ranOut = printer.filamentOut === true && (printer.filamentOutTool ?? null) === null;
  return printer.mode === 'auto' || ranOut;
}

function stateOf(
  printer: PrinterView,
  tool: number | null,
  sensors: readonly FilamentSensor[],
  lacking: readonly number[],
): FilamentState {
  const { connection, klippy } = printer.snapshot;
  // The last readings outlive a lost connection, so they may be old.
  if (connection !== 'online' || klippy !== 'ready') return 'unknown';
  // An off sensor's reading says nothing (spec 4.10.7).
  const on = sensors.filter((sensor) => sensor.enabled);
  if (on.length === 0) return 'off';
  const switches = on.filter((sensor) => sensor.kind === 'switch');
  if (switches.some((sensor) => !sensor.filamentDetected)) {
    return needsFilament(printer, tool, lacking) ? 'needed' : 'empty';
  }
  const still = on.some((sensor) => sensor.kind === 'motion' && !sensor.filamentDetected);
  if (still && printsOn(printer, tool)) return 'stuck';
  return still && switches.length === 0 ? 'still' : 'loaded';
}

/**
 * What the filament sensors of a printer say, one sign per head they watch: the whole printer's
 * first, then the heads in order. Empty for a printer without sensors. `lacking` holds the empty
 * heads that keep a printer in auto from starting anything (`useLackingHeads`).
 */
export function filamentSigns(
  printer: PrinterView,
  lacking: readonly number[] = [],
): FilamentSign[] {
  const byHead = new Map<number | null, FilamentSensor[]>();
  for (const sensor of printer.snapshot.filamentSensors) {
    const tool = sensorHead(printer, sensor.name);
    byHead.set(tool, [...(byHead.get(tool) ?? []), sensor]);
  }
  return [...byHead]
    .sort(([a], [b]) => (a ?? -1) - (b ?? -1))
    .map(([tool, sensors]) => ({
      tool,
      state: stateOf(printer, tool, sensors, lacking),
      sensors,
    }));
}
