import { manualGuard } from './bed-guard.ts';
import type { BedRunState, RunGuard } from './bed-measurement.ts';
import type { BlocksAt } from './blocks/block-schedule.ts';
import type { Clock } from './clock.ts';

/**
 * The hard check before every command of an automatic or forced bed measurement (bed level 6.2a):
 * all of the manual one, and the printer in auto, with no needs-check, under no block that forbids
 * measurements. It reads the printer and the blocks anew on every call, never the plan.
 */
export function automaticGuard(deps: {
  /** What the blocks allow the printer at a moment. */
  blocks: (at: Date) => BlocksAt;
  clock: Clock;
  printerName?: string;
}): RunGuard {
  const name = deps.printerName ?? 'the printer';
  return (state: BedRunState) => {
    const manual = manualGuard(state, name);
    if (!manual.ok) return manual;
    if (state.runtime.mode !== 'auto') return { ok: false, reason: `${name} is not in auto` };
    if (state.runtime.needsCheck !== null) return { ok: false, reason: `${name} needs a check` };
    const blocks = deps.blocks(deps.clock.now());
    if (!blocks.measurementsAllowed) {
      const note = blocks.blocking.find((block) => block.note !== '')?.note;
      return {
        ok: false,
        reason:
          note === undefined
            ? `A block forbids measurements on ${name}`
            : `Block “${note}” forbids measurements on ${name}`,
      };
    }
    return { ok: true };
  };
}
