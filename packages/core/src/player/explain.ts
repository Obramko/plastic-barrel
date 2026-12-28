import { evaluateConditions } from '../queue-conditions.ts';
import { failedText, namesWithTeams, passedBranch } from '../queue-conditions-text.ts';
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

/**
 * Whether another variant of the started plate's row dropped out for it while people are here
 * (spec 7.3d), which the sentence then says.
 */
export function longestOfRow(decision: Pick<StartDecision, 'rowId' | 'others'>): boolean {
  return decision.others.some(
    (other) =>
      other.rowId === decision.rowId &&
      (other.why === 'shorter' || other.why === 'ends_without_people'),
  );
}

/** One formatter per time zone, as for the clock. */
const dayFormats = new Map<string, Intl.DateTimeFormat>();

/** "28 December" in the location's time zone. */
function dayName(at: Date, zone: string): string {
  let format = dayFormats.get(zone);
  if (format === undefined) {
    format = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', timeZone: zone });
    dayFormats.set(zone, format);
  }
  return format.format(at);
}

/** Why the chosen variant won, the half of the sentence after the colon. */
function why(decision: StartDecision, input: DecideInput, zone: string): string {
  const ends = `it ends at ${clockTime(decision.endsAt, zone)}`;
  const others = names(decision.withPrinterIds.map((id) => input.printerNames.get(id) ?? id));
  const with_ = others === '' ? '' : ` with ${others}`;
  const longest = longestOfRow(decision);
  const here = longest ? ', the longest while people are here' : '';
  switch (decision.rule) {
    case 'planned_visit': {
      const lands = longest ? ', the longest that lands in a visit' : '';
      return `${ends}${with_}, in the visit at ${clockTime(decision.visitAt ?? decision.readyAt, zone)}${lands}`;
    }
    case 'common_end':
      return `${ends}, in one visit${with_} at ${clockTime(decision.visitAt ?? decision.readyAt, zone)}${here}`;
    case 'nearest_visit':
      return `${ends}, nearest the visit at ${clockTime(decision.visitAt ?? decision.readyAt, zone)}${here}`;
    case 'order':
      if (longest) return `${ends}${here}`;
      if (decision.others.length === 0) return `${ends}, the only plate that fits`;
      if (decision.others.every((other) => other.why === 'not_for_date')) return ends;
      if (decision.others.some((other) => other.why === 'more_kits_made')) {
        return `${ends}, the part its order has the fewest kits of`;
      }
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
  const queue = input.queues.get(decision.queueId);
  const branch = queue === undefined ? null : branchOf(queue, decision, printer, input, zone);
  const from = branch === null ? queueName(queue) : `${queueName(queue)} (${branch})`;
  const lacks =
    decision.lackingBy === null
      ? ''
      : `the order lacks its parts for ${dayName(decision.lackingBy, zone)}; `;
  let sentence = `${printer.name} takes ${plate} from ${from}: ${lacks}${why(decision, input, zone)}.`;
  if (decision.measurementFirst !== null) sentence += ' A bed measurement goes first.';
  if (decision.awaitsConfirmation.length > 0) sentence += ' It waits for someone to confirm.';
  return sentence;
}

/** The branch of the queue's tree the started plate passed through; null when it has no OR. */
function branchOf(
  queue: Queue,
  decision: StartDecision,
  printer: DecidePrinter,
  input: DecideInput,
  zone: string,
): string | null {
  const { plateId, printAt, endsAt, readyAt } = decision;
  const location = input.locations.get(printer.locationId);
  const ctx = { plateId, printAt, endsAt, readyAt, location, printer, teams: queue.teams };
  const result = evaluateConditions(queue.conditions, ctx);
  const names = namesWithTeams(input.personNames ?? new Map(), queue.teams);
  return passedBranch(queue.conditions, result, zone, names);
}

/** "white PLA"; "spool" when none is known. */
function loadedWords(spool: DecidePrinter['spool']): string {
  if (spool === null) return 'spool';
  return [spool.colour, spool.material].filter((word) => word !== null).join(' ');
}

/**
 * What kept a printer from the plates of the queues it passed over (untracked filament per head
 * design 10.4): on a printer that keeps a spool per tool only the tools that did not suit, "T1
 * orange PLA", with the empty ones apart; on another its one spool.
 */
export function misfitSpool(
  printer: Pick<DecidePrinter, 'spool' | 'heads'>,
  passedOver: readonly PassedQueue[],
): { spool: DecidePrinter['spool']; emptyTools: number[] } {
  const tools = new Set(passedOver.flatMap((passed) => passed.misfits ?? []));
  const heads = (printer.heads ?? []).filter((head) => tools.has(head.tool));
  if (heads.length === 0) return { spool: printer.spool, emptyTools: [] };
  const named = heads.flatMap((head) =>
    head.spool === null ? [] : [`T${head.tool} ${loadedWords(head.spool)}`],
  );
  return {
    spool: named.length === 0 ? null : { material: named.join('; '), colour: null },
    emptyTools: heads.filter((head) => head.empty).map((head) => head.tool),
  };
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
    case 'heat':
      return heatSentence(name);
    case 'colour': {
      const { spool, emptyTools } = misfitSpool(printer, decision.passedOver);
      const empty =
        emptyTools.length === 0
          ? null
          : `${names(emptyTools.map((tool) => `T${tool}`))} ${emptyTools.length === 1 ? 'is' : 'are'} empty`;
      if (empty !== null && spool === null)
        return `Nothing in ${name}'s queues can print: ${empty}.`;
      const rest = empty === null ? '' : `, and ${empty}`;
      return `Nothing in ${name}'s queues fits its ${loadedWords(spool)}${rest}.`;
    }
  }
}

/** "Whiskers has heaters on with no print behind them, so nothing starts on it until they are off." */
export function heatSentence(name: string): string {
  return `${name} has heaters on with no print behind them, so nothing starts on it until they are off.`;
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
    case 'filament':
      return `${name}: a person has to say whether the loaded filament suits its plates.`;
    case 'conditions': {
      if (passed.tried === undefined || queue === undefined) {
        return `${name}: no plate passes its conditions now.`;
      }
      const ctx = {
        tried: passed.tried,
        zone: location.zone,
        presenceEnd: location.presenceEnd,
        people: namesWithTeams(people, queue.teams),
        teams: queue.teams,
      };
      return `${name}: ${failedText(queue.conditions, passed.tried.result, ctx)}.`;
    }
  }
}
