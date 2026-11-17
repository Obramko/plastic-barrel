import { Time } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import type { PrinterView } from '../../app/api.ts';
import type { StateLook } from '../farm/states.tsx';
import { secondsUntil, useTimeText } from '../farm/time.ts';
import { useOpenRuns } from '../printing/useOpenRuns.ts';
import { type DecisionsAnswer, type ReservedStart, useSchedulerDecisions } from './queries.ts';

/**
 * The start the scheduler reserved for a printer that will begin without a person: held in the
 * mode `on`, and needing no confirmation or having one. It stays from the run that chose it until
 * its run opens, through every later run. Null otherwise; a start that waits for a confirmation is
 * the "Confirm start" list's.
 */
export function selfStartOf(
  answer: DecisionsAnswer | undefined,
  printerId: string,
): ReservedStart | null {
  if (answer === undefined || answer.mode !== 'on') return null;
  const start = (answer.reservations ?? []).find(
    (reservation) => reservation.printerId === printerId,
  );
  if (start === undefined) return null;
  if (start.awaitsConfirmation && start.confirmation === null) return null;
  return start;
}

/** A reserved start as a state, and its parts for a line too narrow for the whole label. */
export interface ScheduledLook extends StateLook {
  /** "Waiting for power" of a power wait whose pre-heat time is ahead, without the time. */
  word: string;
  /** That pre-heat time, "22:31"; null when the label holds no time to set apart. */
  at: string | null;
}

/**
 * What a free printer with a reserved start shows in place of "Idle" until the start opens its run:
 * "Waiting for power · pre-heat at 22:31" while the pre-heat waits for a power slot, "Starts at
 * 22:31" otherwise. Null for a printer that is not idle, has a run, or has no such start.
 */
export function useScheduledStep(): (printer: PrinterView, now: Date) => ScheduledLook | null {
  const { t } = useLingui();
  const time = useTimeText();
  const decisions = useSchedulerDecisions().data;
  const runs = useOpenRuns();
  return (printer, now) => {
    if (printer.state !== 'idle' || printer.mode !== 'auto' || printer.needsCheck !== null) {
      return null;
    }
    if (runs.has(printer.id)) return null;
    const start = selfStartOf(decisions, printer.id);
    if (start === null) return null;
    const heatAt = new Date(start.heatAt);
    const due = secondsUntil(heatAt, now) <= 0;
    const at = time.clock(heatAt, now);
    const look = { icon: Time, tone: 'text-busy' };
    if (start.waitsForPower) {
      const waiting = t`Waiting for power`;
      if (due) return { ...look, label: waiting, word: waiting, at: null };
      // Shorter where a language needs it, since a tile has room for little more.
      const word = t({ message: 'Waiting for power', context: 'a tile, beside the pre-heat time' });
      return { ...look, label: t`Waiting for power · pre-heat at ${at}`, word, at };
    }
    const label = due ? t`Starts now` : t`Starts at ${at}`;
    return { ...look, label, word: label, at: null };
  };
}
