import { plural } from '@lingui/core/macro';
import { useLingui } from '@lingui/react/macro';
import { useClock } from '../../app/clock.ts';
import { useDates } from '../../app/dates.ts';
import { useCalendar } from '../calendar/data.ts';
import { useTimeText } from '../farm/time.ts';
import { useQueueName } from '../queues/queueText.ts';
import type { Decision, PassedOver, StartDecision } from './queries.ts';

/** "Wand handles x10", or "a plate that left the catalog" when the plate is gone. */
export function usePlateName(): (name: string | null) => string {
  const { t } = useLingui();
  return (name) => name ?? t`a plate that left the catalog`;
}

/** "Mittens", "Mittens and Tom", "Mittens, Tom and Luna". */
function useNames(): (names: string[]) => string {
  const { t } = useLingui();
  return (names) => {
    if (names.length <= 1) return names.join('');
    const head = names.slice(0, -1).join(', ');
    const last = names.at(-1) ?? '';
    return t`${head} and ${last}`;
  };
}

/**
 * A cleared printer that waits for the rest of its visit (rethink spec 7.3a): "Chooses its plate
 * together with Murka and Barsik, by 12:07". Null for any other decision.
 */
function useTogether(): (decision: Decision) => string | null {
  const { t } = useLingui();
  const time = useTimeText();
  const names = useNames();
  return (decision) => {
    const wait = decision.nothing?.why === 'together' ? decision.nothing.together : undefined;
    if (wait === undefined) return null;
    const until = new Date(wait.until);
    const by = time.clock(until, until);
    const others = names(wait.withPrinters.map((printer) => printer.name));
    return t`Chooses its plate together with ${others}, by ${by}`;
  };
}

/**
 * Why the scheduler chose the plate, the half of its sentence after the plate (rethink spec 12.1):
 * "ends at 16:40 with Mittens, in the visit at 16:45".
 */
export function useStartWhy(): (start: StartDecision, now: Date) => string {
  const { t } = useLingui();
  const time = useTimeText();
  const names = useNames();
  return (start, now) => {
    const ends = time.clock(new Date(start.endsAt), now);
    const visit = time.clock(new Date(start.visitAt ?? start.readyAt), now);
    const others = names(start.withPrinters.map((printer) => printer.name));
    switch (start.rule) {
      case 'planned_visit':
        return others === ''
          ? t`ends at ${ends}, in the visit at ${visit}`
          : t`ends at ${ends} with ${others}, in the visit at ${visit}`;
      case 'common_end':
        return t`ends at ${ends}, in one visit with ${others} at ${visit}`;
      case 'nearest_visit':
        return t`ends at ${ends}, nearest the visit at ${visit}`;
      case 'order':
        if (start.others.length === 0) return t`ends at ${ends}, the only plate that fits`;
        return start.others.every((other) => other.rowId === start.rowId)
          ? t`ends at ${ends}, first in its row`
          : t`ends at ${ends}, first in its group`;
    }
  };
}

/** Why a printer starts nothing (rethink spec 7.5): "Nothing in its queues fits its white PLA". */
export function useNothingWhy(): (decision: Decision) => string {
  const { t } = useLingui();
  const together = useTogether();
  return (decision) => {
    const spool = decision.nothing?.spool ?? null;
    const waits = together(decision);
    if (waits !== null) return waits;
    switch (decision.nothing?.why) {
      case 'no_queues':
        return t`It looks in no queue.`;
      case 'taken':
        return t`Printers decided before it took what its queues still needed.`;
      case 'paused':
        return t`What its queues hold for it is paused.`;
      case 'no_fit':
        return t`Nothing in its queues fits it.`;
      case 'conditions':
        return t`Nothing in its queues passes their conditions now.`;
      case 'colour': {
        if (spool === null) return t`Nothing in its queues fits the loaded spool.`;
        const loaded = spool.colour === null ? spool.material : `${spool.colour} ${spool.material}`;
        return t`Nothing in its queues fits its ${loaded}.`;
      }
      default:
        return t`Its queues hold nothing to print.`;
    }
  };
}

/**
 * Why a queue was passed over for who is on shift (queue who is on shift spec): "Barsik's evening:
 * no plate is ready while only Barsik is here; Murka is here at 20:30".
 */
function useShiftText(): (name: string, shift: NonNullable<PassedOver['shift']>) => string {
  const { t } = useLingui();
  const dates = useDates();
  const today = dates.day(useClock().now());
  const operators = useCalendar(today, today).data?.operators ?? [];
  const nameOf = new Map(operators.map((one) => [one.userId, one.username]));
  const names = (ids: string[]) => ids.map((id) => nameOf.get(id) ?? t`someone`).join(', ');
  return (name, shift) => {
    const ready = dates.time(new Date(shift.readyAt));
    const listed = names(shift.listed);
    const count = shift.listed.length;
    switch (shift.line) {
      case 'only': {
        if (shift.at === null)
          return t`${name}: nobody is known to be here when a plate is ready at ${ready}`;
        const others = shift.userIds.filter((id) => !shift.listed.includes(id));
        const who = others.length === 0 ? t`someone else` : names(others);
        const at = dates.time(new Date(shift.at));
        return plural(Math.max(1, others.length), {
          one: `${name}: no plate is ready while only ${listed} is here; ${who} is here at ${at}`,
          other: `${name}: no plate is ready while only ${listed} is here; ${who} are here at ${at}`,
        });
      }
      case 'notOnly':
        return t`${name}: nobody but ${listed} is here when a plate is ready at ${ready}`;
      case 'someOf':
        return plural(count, {
          one: `${name}: ${listed} is not here when a plate is ready at ${ready}`,
          other: `${name}: none of ${listed} is here when a plate is ready at ${ready}`,
        });
      case 'noneOf': {
        const there = shift.userIds.filter((id) => shift.listed.includes(id));
        const who = names(there);
        return plural(there.length, {
          one: `${name}: ${who} is here when a plate is ready at ${ready}`,
          other: `${name}: ${who} are here when a plate is ready at ${ready}`,
        });
      }
    }
  };
}

/** A queue passed over, with why: "Night: no plate passes its conditions now". */
export function usePassedOverText(): (passed: PassedOver) => string {
  const { t } = useLingui();
  const queueName = useQueueName();
  const shiftText = useShiftText();
  return (passed) => {
    const name = queueName(passed.queue);
    if (passed.why === 'conditions' && passed.shift !== undefined) {
      return shiftText(name, passed.shift);
    }
    switch (passed.why) {
      case 'empty':
        return t`${name}: nothing to print`;
      case 'no_fit':
        return t`${name}: no plate fits the printer`;
      case 'conditions':
        return t`${name}: no plate passes its conditions now`;
      case 'colour':
        return t`${name}: no row takes the loaded spool`;
      case 'taken':
        return t`${name}: other printers took what it needed`;
      case 'declined':
        return t`${name}: its scheduler gave the printer nothing`;
      case 'paused':
        return t`${name}: paused`;
    }
  };
}

/** Why a start waits for a person (rethink spec 10.4), one line each, for the confirmation. */
export function useConfirmationLines(): (start: StartDecision) => string[] {
  const { t } = useLingui();
  return (start) => {
    const profiles = start.unmappedSlots.map((slot) => slot.filamentProfileName).join(', ');
    const lines: Record<StartDecision['awaitsConfirmation'][number], string> = {
      block: t`After a print block, a person confirms the start.`,
      filament_unmapped:
        profiles === ''
          ? t`The filament profile has no compatible filaments yet; a person confirms the spool.`
          : t`The filament profile ${profiles} has no compatible filaments yet; a person confirms the spool.`,
      pause_change: t`The plate has a filament change at a pause; someone has to be there.`,
    };
    return start.awaitsConfirmation.map((reason) => lines[reason]);
  };
}

/** Why a start waits for a person in a few words, for a row of "Needs you": "after a print block". */
export function useConfirmationShort(): (start: StartDecision) => string {
  const { t } = useLingui();
  return (start) => {
    const words: Record<StartDecision['awaitsConfirmation'][number], string> = {
      block: t`after a print block`,
      filament_unmapped: t`spool to confirm`,
      pause_change: t`filament change at a pause`,
    };
    return start.awaitsConfirmation.map((reason) => words[reason]).join(', ');
  };
}

/**
 * The tile's third line for a printer in auto while the player runs (owner, 24 November): "Next:
 * Feather clips x24 · Day", or in a few words why nothing would start. Null for a printer the
 * scheduler has nothing to say about.
 */
export function useNextLine(): (decision: Decision | undefined) => string | null {
  const { t } = useLingui();
  const plateName = usePlateName();
  const queueName = useQueueName();
  const together = useTogether();
  return (decision) => {
    if (decision === undefined) return null;
    const waits = together(decision);
    if (waits !== null) return waits;
    const start = decision.start;
    if (start !== null) {
      const plate = plateName(start.plateName);
      const queue = queueName(start.queue);
      return t({ context: 'printer tile', message: `Next: ${plate} · ${queue}` });
    }
    const spool = decision.nothing?.spool ?? null;
    switch (decision.nothing?.why) {
      case 'colour': {
        if (spool === null)
          return t({ context: 'printer tile', message: 'Nothing fits its spool' });
        const loaded = spool.colour === null ? spool.material : `${spool.colour} ${spool.material}`;
        return t({ context: 'printer tile', message: `Nothing for its ${loaded}` });
      }
      case 'conditions':
        return t({ context: 'printer tile', message: 'Nothing passes the conditions now' });
      case 'no_fit':
        return t({ context: 'printer tile', message: 'Nothing in its queues fits it' });
      case 'no_queues':
        return t({ context: 'printer tile', message: 'No queues' });
      default:
        return t({ context: 'printer tile', message: 'Queues are empty' });
    }
  };
}
