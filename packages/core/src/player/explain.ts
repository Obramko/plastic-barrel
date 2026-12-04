import type { Queue, QueuePreset } from '../queues.ts';
import type {
  DecideInput,
  DecideLocation,
  DecidePrinter,
  NothingDecision,
  PassedQueue,
  StartDecision,
  TogetherWait,
} from './model.ts';
import type { ShiftMiss } from './shift.ts';

/**
 * The English sentences of the player's decisions (rethink spec 12.1). The log and the API carry
 * them; the web and the bots build their own words from the reasons.
 */

const PRESET_NAMES: Record<QueuePreset, string> = {
  manual: 'Manual',
  day: 'Day',
  night: 'Night',
  rest: 'The rest',
};

/** A queue's name as people see it: the one a person gave, or its preset's. */
export function queueName(queue: Pick<Queue, 'name' | 'preset'> | undefined): string {
  if (queue === undefined) return 'a queue';
  return queue.name ?? (queue.preset === null ? 'a queue' : PRESET_NAMES[queue.preset]);
}

/** One formatter per time zone: making one costs far more than using it. */
const clockFormats = new Map<string, Intl.DateTimeFormat>();

/** "16:40" in the location's time zone. */
export function clockTime(at: Date, zone: string): string {
  let format = clockFormats.get(zone);
  if (format === undefined) {
    format = new Intl.DateTimeFormat('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZone: zone,
    });
    clockFormats.set(zone, format);
  }
  return format.format(at);
}

/** "Mittens", "Mittens and Tom", "Mittens, Tom and Luna". */
function names(list: string[]): string {
  if (list.length <= 1) return list.join('');
  return `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`;
}

/** Why the chosen variant won, the half of the sentence after the colon. */
function why(decision: StartDecision, input: DecideInput, zone: string): string {
  const ends = `it ends at ${clockTime(decision.endsAt, zone)}`;
  const others = names(decision.withPrinterIds.map((id) => input.printerNames.get(id) ?? id));
  const with_ = others === '' ? '' : ` with ${others}`;
  switch (decision.rule) {
    case 'planned_visit':
      return `${ends}${with_}, in the visit at ${clockTime(decision.visitAt ?? decision.readyAt, zone)}`;
    case 'common_end':
      return `${ends}, in one visit${with_} at ${clockTime(decision.visitAt ?? decision.readyAt, zone)}`;
    case 'nearest_visit':
      return `${ends}, nearest the visit at ${clockTime(decision.visitAt ?? decision.readyAt, zone)}`;
    case 'order':
      if (decision.others.length === 0) return `${ends}, the only plate that fits`;
      return decision.others.every((other) => other.rowId === decision.rowId)
        ? `${ends}, first in its row`
        : `${ends}, first in its group`;
  }
}

/** "Whiskers takes Wand handles x10 from Day: it ends at 16:40 with Mittens, in the visit at 16:45." */
export function startSentence(
  decision: StartDecision,
  printer: DecidePrinter,
  input: DecideInput,
  zone: string,
): string {
  const plate = input.plates.get(decision.plateId)?.name ?? 'a plate';
  const queue = queueName(input.queues.get(decision.queueId));
  let sentence = `${printer.name} takes ${plate} from ${queue}: ${why(decision, input, zone)}.`;
  if (decision.measurementFirst !== null) sentence += ' A bed measurement goes first.';
  if (decision.awaitsConfirmation.length > 0) sentence += ' It waits for someone to confirm.';
  return sentence;
}

/** "Nothing in Whiskers's queues fits its white PLA." */
export function nothingSentence(decision: NothingDecision, printer: DecidePrinter): string {
  const name = printer.name;
  switch (decision.why) {
    case 'no_queues':
      return `${name} looks in no queue.`;
    case 'empty':
      return `${name}'s queues hold nothing to print.`;
    case 'taken':
      return `Printers decided before ${name} took what its queues still needed.`;
    case 'paused':
      return `What ${name}'s queues hold for it is paused.`;
    case 'no_fit':
      return `Nothing in ${name}'s queues fits it.`;
    case 'conditions':
      return `Nothing in ${name}'s queues passes their conditions now.`;
    case 'together':
      return `${name} chooses its plate together with the rest of its visit.`;
    case 'colour': {
      const spool = printer.spool;
      const loaded =
        spool === null
          ? 'spool'
          : [spool.colour, spool.material].filter((word) => word !== null).join(' ');
      return `Nothing in ${name}'s queues fits its ${loaded}.`;
    }
  }
}

/** "Whiskers chooses its plate together with Murka and Barsik, by 12:07." (spec 7.3a) */
export function togetherSentence(
  printer: DecidePrinter,
  wait: TogetherWait,
  input: DecideInput,
  zone: string,
): string {
  const others = names(wait.withPrinterIds.map((id) => input.printerNames.get(id) ?? id));
  return `${printer.name} chooses its plate together with ${others}, by ${clockTime(wait.until, zone)}.`;
}

/** "Barsik and Murka is", "Barsik and Murka are". */
function are(list: string[]): string {
  return `${names(list)} ${list.length > 1 ? 'are' : 'is'}`;
}

/**
 * "Barsik's evening: no plate is ready while only Barsik is here; Murka is here at 20:30." The
 * people go by the names in `people`, by user id.
 */
function shiftText(
  name: string,
  miss: ShiftMiss,
  queue: Queue | undefined,
  zone: string,
  people: ReadonlyMap<string, string>,
): string {
  const named = (ids: readonly string[]) => ids.map((id) => people.get(id) ?? 'someone');
  const listed = queue?.shift?.[miss.line] ?? [];
  const ready = `when a plate is ready at ${clockTime(miss.readyAt, zone)}`;
  switch (miss.line) {
    case 'only': {
      if (miss.at === null) return `${name}: nobody is known to be here ${ready}.`;
      const others = named(miss.userIds.filter((id) => !listed.includes(id)));
      if (miss.unnamed) others.push('someone else');
      return `${name}: no plate is ready while only ${names(named(listed))} is here; ${are(others)} here at ${clockTime(miss.at, zone)}.`;
    }
    case 'notOnly':
      return `${name}: nobody but ${names(named(listed))} is here ${ready}.`;
    case 'someOf': {
      const list = named(listed);
      return list.length === 1
        ? `${name}: ${list[0]} is not here ${ready}.`
        : `${name}: none of ${names(list)} is here ${ready}.`;
    }
    case 'noneOf':
      return `${name}: ${are(named(miss.userIds.filter((id) => listed.includes(id))))} here ${ready}.`;
  }
}

/** "Night: every plate ends before people leave at 18:00." People go by the names in `people`. */
export function passedOverText(
  passed: PassedQueue,
  queue: Queue | undefined,
  location: Pick<DecideLocation, 'presenceEnd' | 'zone'>,
  people: ReadonlyMap<string, string> = new Map(),
): string {
  const name = queueName(queue);
  switch (passed.why) {
    case 'empty':
      return `${name}: empty.`;
    case 'taken':
      return `${name}: printers decided before took what it needed.`;
    case 'no_fit':
      return `${name}: no plate fits the printer.`;
    case 'colour':
      return `${name}: no row takes the loaded spool.`;
    case 'declined':
      return `${name}: its scheduler gave the printer nothing.`;
    case 'paused':
      return `${name}: paused.`;
    case 'conditions': {
      if (passed.shift !== undefined) {
        return shiftText(name, passed.shift, queue, location.zone, people);
      }
      const end = location.presenceEnd;
      if (queue?.ends === 'here') {
        return end === null
          ? `${name}: nobody is expected for the rest of the day.`
          : `${name}: no plate ends before people leave at ${clockTime(end, location.zone)}.`;
      }
      if (queue?.ends === 'away' && end !== null) {
        return `${name}: every plate ends before people leave at ${clockTime(end, location.zone)}.`;
      }
      return `${name}: the spool would run out before people come.`;
    }
  }
}
