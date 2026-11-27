import type { BedRunState } from './bed-measurement.ts';

/**
 * The check before every command of a manual bed measurement (bed level 5.9): the printer is
 * online, Klipper ready, no print runs or is paused, and the plate is cleared, since a print may
 * still be on the bed. Mode, a needs-check and print blocks do not count: the person decided.
 */
export function manualGuard(
  state: BedRunState,
  printerName = 'the printer',
): { ok: true } | { ok: false; reason: string } {
  const { snapshot, runtime } = state;
  if (snapshot.connection !== 'online') return { ok: false, reason: `${printerName} is offline` };
  if (snapshot.klippy !== 'ready') {
    return { ok: false, reason: `Klipper on ${printerName} is not ready` };
  }
  if (snapshot.job.state === 'printing' || snapshot.job.state === 'paused') {
    return { ok: false, reason: `A print runs on ${printerName}` };
  }
  if (!runtime.plateCleared) return { ok: false, reason: `${printerName} awaits clearing` };
  return { ok: true };
}
