import { visitForecast } from '../visits/forecast.ts';
import { decide } from './decide.ts';
import type { DecideOptions, Decision, SchedulerInput } from './model.ts';

/**
 * What each printing printer would most likely be given once its plate is cleared (M3 plan Task
 * 7.6a): the decision a run would take for it alone at the end of the visit that clears it, with
 * the plates the run of `input.now` already gave to ready printers out of the demand. A paused
 * printer, one whose end is unknown and one no forecast visit clears get none. The answer is a
 * forecast for people to read; nothing reserves or starts it.
 */
export function likelyDecisions(
  input: SchedulerInput,
  decisions: Decision[],
  options: Pick<DecideOptions, 'allowed' | 'atRisk' | 'rank'> = {},
): Map<string, Decision> {
  const clearedAt = new Map<string, Date>();
  for (const location of visitForecast(input, decisions).locations) {
    for (const visit of location.visits) {
      for (const entry of visit.printers) {
        if (entry.action === 'clear' && !clearedAt.has(entry.printerId)) {
          clearedAt.set(entry.printerId, entry.doneAt);
        }
      }
    }
  }
  const taken = decisions.flatMap((decision) =>
    decision.kind === 'start' ? [decision.chosen.allocation] : [],
  );
  const likely = new Map<string, Decision>();
  for (const printer of input.printers) {
    const { state } = printer;
    if (state.kind !== 'busy' || state.paused) continue;
    const at = clearedAt.get(printer.id);
    if (at === undefined) continue;
    const [decision] = decide(
      { ...input, now: at, printers: [{ ...printer, state: { kind: 'ready' } }] },
      { ...options, taken },
    );
    if (decision !== undefined) likely.set(printer.id, decision);
  }
  return likely;
}
