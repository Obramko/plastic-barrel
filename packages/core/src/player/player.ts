import {
  type Candidate,
  type CandidateSet,
  candidatesOf,
  leftOf,
  passes,
  type RowLeft,
} from './candidates.ts';
import { type Choice, chooseOne, lands, visitDistance } from './choose.ts';
import { nothingSentence, startSentence } from './explain.ts';
import type {
  ConfirmReason,
  DecideInput,
  DecideLocation,
  DecidePrinter,
  Decision,
  LostCandidate,
  NothingDecision,
  Scheduler,
  StartDecision,
} from './model.ts';

/** Options of a decision run; tests turn the shortcut of spec 7.6a off to compare. */
export interface DecideOptions {
  /** Work out the candidates once for printers that are alike (7.6a); on by default. */
  alike?: boolean;
}

/** The printers the player decides for now: ready, or under a block whose pre-heat lead began (7.7). */
function eligible(input: DecideInput): DecidePrinter[] {
  const now = input.now.getTime();
  return input.printers
    .filter(
      (printer) =>
        printer.block === null ||
        now >= printer.block.endsAt.getTime() - printer.block.preheatS * 1000,
    )
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

/** The candidate sets of one run, worked out once per kind of printer while the rows stay put (7.6a). */
class Candidates {
  readonly #input: DecideInput;
  readonly #alike: boolean;
  readonly #cache = new Map<string, CandidateSet>();
  readonly left: RowLeft = new Map();

  constructor(input: DecideInput, alike: boolean) {
    this.#input = input;
    this.#alike = alike;
  }

  of(printer: DecidePrinter): CandidateSet {
    if (!this.#alike) return candidatesOf(printer, this.#input, this.left);
    const cached = this.#cache.get(printer.kind);
    if (cached !== undefined) return cached;
    const set = candidatesOf(printer, this.#input, this.left);
    this.#cache.set(printer.kind, set);
    return set;
  }

  /** Whether the row still needs a plate after what this run gave out. */
  open(candidate: Candidate, left: RowLeft = this.left): boolean {
    return Object.values(leftOf(candidate.row, left)).some((count) => count > 0);
  }

  /** Counts the candidate's plate as printing in its row (7.4); the cache is stale after it. */
  take(candidate: Candidate, left: RowLeft = this.left): void {
    const plate = this.#input.plates.get(candidate.plateId);
    const now = { ...leftOf(candidate.row, left) };
    for (const [partId, count] of Object.entries(plate?.yields ?? {})) {
      if (partId in now) now[partId] = Math.max(0, (now[partId] ?? 0) - count);
    }
    left.set(candidate.rowId, now);
    if (left === this.left) this.#cache.clear();
  }
}

interface Assignment {
  printer: DecidePrinter;
  set: CandidateSet;
  choice: Choice;
  withPrinterIds: string[];
}

/**
 * The common end of printers ready together (spec 7.3 rule 2): each candidate's clear time (its
 * ready time, or for a plate ready while nobody is there the first visit of the next window) opens
 * a window of the visit tolerance, and every printer joins with its candidate inside it that rules
 * 3 and 4 prefer, while its row still needs the plate. The window with the most printers wins, then
 * the smallest spread of their ready times, then the smallest summed distance to planned visits,
 * then the order the windows were found in (printers by name, candidates in row and variant order).
 */
function commonEnd(
  printers: DecidePrinter[],
  sets: Map<string, CandidateSet>,
  pool: Candidates,
  location: DecideLocation,
): {
  members: Array<{ printer: DecidePrinter; candidate: Candidate; others: Candidate[] }>;
  visitAt: Date | null;
} {
  let best: {
    members: Array<{ printer: DecidePrinter; candidate: Candidate; others: Candidate[] }>;
    spreadMs: number;
    distanceS: number;
  } | null = null;
  const toleranceMs = location.toleranceS * 1000;
  // A plate ready while nobody is there is cleared by the first visit of the next window: that is
  // the visit it shares with the others (spec 7.3 step 3, the owner's "ends without people").
  // Worked out once per candidate: the loops below ask for it for every pair of printers.
  const clears = new Map<Candidate, number>();
  const clearAt = (candidate: Candidate): number => {
    const known = clears.get(candidate);
    if (known !== undefined) return known;
    const at = inPresence(candidate.readyAt, location)
      ? candidate.readyAt.getTime()
      : (visitDistance(candidate.readyAt, location)?.visitAt.getTime() ??
        candidate.readyAt.getTime());
    clears.set(candidate, at);
    return at;
  };
  // A window depends only on where it opens, so an anchor that opens one already tried adds
  // nothing: the first window found keeps winning its ties.
  const tried = new Set<number>();
  for (const anchorPrinter of printers) {
    for (const anchor of sets.get(anchorPrinter.id)?.candidates ?? []) {
      const from = clearAt(anchor);
      if (tried.has(from)) continue;
      tried.add(from);
      const left: RowLeft = new Map(pool.left);
      const members: Array<{ printer: DecidePrinter; candidate: Candidate; others: Candidate[] }> =
        [];
      for (const printer of printers) {
        const candidates = sets.get(printer.id)?.candidates ?? [];
        const inside = candidates.filter(
          (candidate) =>
            clearAt(candidate) >= from &&
            clearAt(candidate) <= from + toleranceMs &&
            pool.open(candidate, left),
        );
        if (inside.length === 0) continue;
        const { chosen } = chooseOne(inside, location);
        pool.take(chosen, left);
        members.push({
          printer,
          candidate: chosen,
          others: candidates.filter((candidate) => candidate !== chosen),
        });
      }
      const times = members.map((member) => clearAt(member.candidate));
      const spreadMs = Math.max(...times) - Math.min(...times);
      const distanceS = members.reduce(
        (sum, member) => sum + (visitDistance(member.candidate.readyAt, location)?.distanceS ?? 0),
        0,
      );
      if (
        best === null ||
        members.length > best.members.length ||
        (members.length === best.members.length &&
          (spreadMs < best.spreadMs || (spreadMs === best.spreadMs && distanceS < best.distanceS)))
      ) {
        best = { members, spreadMs, distanceS };
      }
    }
  }
  if (best === null || best.members.length < 2) return { members: [], visitAt: null };
  return {
    members: best.members,
    visitAt: new Date(Math.max(...best.members.map((member) => clearAt(member.candidate)))),
  };
}

const MS = 1000;

function inPresence(at: Date, location: DecideLocation): boolean {
  const time = at.getTime();
  return location.presence.some(
    (window) => window.from.getTime() <= time && time <= window.to.getTime(),
  );
}

/** Moves a candidate's times to a print that begins at `printAt`. */
function shifted(candidate: Candidate, printer: DecidePrinter, printAt: Date): Candidate {
  const lengthMs = candidate.endsAt.getTime() - candidate.printAt.getTime();
  const endsAt = new Date(printAt.getTime() + lengthMs);
  return {
    ...candidate,
    printAt,
    endsAt,
    readyAt: new Date(endsAt.getTime() + printer.coolingS * MS),
  };
}

/**
 * A due or forced bed measurement in front of the chosen plate (spec 10.6, bed level 6.2 to 6.7):
 * a due one only when the plate after it still meets the same visit and its queue's conditions, a
 * forced one anyway; neither inside a block that forbids measurements.
 */
function withMeasurement(
  printer: DecidePrinter,
  candidate: Candidate,
  input: DecideInput,
  location: DecideLocation,
): { candidate: Candidate; measurement: StartDecision['measurementFirst'] } {
  const need = printer.measurement;
  if (need === null || (!need.due && !need.forced)) return { candidate, measurement: null };
  if (printer.block !== null && !printer.block.measurementsAllowed) {
    return { candidate, measurement: null };
  }
  const endsAt = new Date(input.now.getTime() + (need.heatUpS + need.expectedS) * MS);
  const after = shifted(
    candidate,
    printer,
    new Date(Math.max(endsAt.getTime(), candidate.printAt.getTime())),
  );
  if (!need.forced) {
    // The visit that clears the plate: one it lands in, the first of the next window for a plate
    // ready while nobody is there, or none for one a visit of its own clears.
    const visitOf = (readyAt: Date): number | null => {
      const landed = lands(readyAt, location);
      if (landed !== null) return landed.at.getTime();
      return inPresence(readyAt, location)
        ? null
        : (visitDistance(readyAt, location)?.visitAt.getTime() ?? null);
    };
    const queue = input.queues.get(candidate.queueId);
    const sameVisit = visitOf(candidate.readyAt) === visitOf(after.readyAt);
    const stillPasses =
      queue !== undefined &&
      passes(queue, candidate.plateId, after.endsAt, after.readyAt, location, printer) &&
      printer.fits(after.printAt, after.endsAt);
    if (!sameVisit || !stillPasses) return { candidate, measurement: null };
  }
  return { candidate: after, measurement: { endsAt, forced: need.forced } };
}

function startOf(
  assignment: Assignment,
  input: DecideInput,
  location: DecideLocation,
): StartDecision {
  const { printer, set, choice } = assignment;
  const { candidate, measurement } = withMeasurement(printer, choice.chosen, input, location);
  const plate = input.plates.get(candidate.plateId);
  const confirm: ConfirmReason[] = [...(plate?.confirm ?? [])];
  if (printer.block !== null && !printer.block.autoStart) confirm.push('block');
  const decision: StartDecision = {
    kind: 'start',
    printerId: printer.id,
    queueId: candidate.queueId,
    rowId: candidate.rowId,
    orderId: candidate.row.orderId,
    plateId: candidate.plateId,
    versionId: candidate.versionId,
    group: candidate.group,
    heatAt: input.now,
    printAt: candidate.printAt,
    blockEndsAt: printer.block?.endsAt ?? null,
    endsAt: candidate.endsAt,
    readyAt: candidate.readyAt,
    rule: choice.rule,
    visitAt: choice.visitAt,
    withPrinterIds: assignment.withPrinterIds,
    others: choice.others,
    measurementFirst: measurement,
    awaitsConfirmation: confirm,
    passedOver: set.passedOver,
    sentence: '',
  };
  return { ...decision, sentence: startSentence(decision, printer, input, location.zone) };
}

function lostTo(candidates: Candidate[], why: LostCandidate['why']): LostCandidate[] {
  return candidates.map((candidate) => ({
    rowId: candidate.rowId,
    plateId: candidate.plateId,
    readyAt: candidate.readyAt,
    why,
  }));
}

/**
 * What each ready printer starts now (spec 7.2 to 7.7). Printers whose candidate lands in a planned
 * visit take it first, by name; the rest of a location are assigned together by their common end
 * when two or more are ready (7.3a), and one by one otherwise. A plate given out counts against its
 * row at once, so a printer whose row ran out walks its queues again (7.4).
 */
export function decide(input: DecideInput, options: DecideOptions = {}): Decision[] {
  const pool = new Candidates(input, options.alike ?? true);
  const decisions = new Map<string, Decision>();
  const assign = (assignment: Assignment, location: DecideLocation) => {
    pool.take(assignment.choice.chosen);
    decisions.set(assignment.printer.id, startOf(assignment, input, location));
  };
  const nothing = (printer: DecidePrinter, set: CandidateSet) => {
    const decision: NothingDecision = {
      kind: 'nothing',
      printerId: printer.id,
      why: set.why ?? 'empty',
      passedOver: set.passedOver,
      sentence: '',
    };
    decisions.set(printer.id, { ...decision, sentence: nothingSentence(decision, printer) });
  };
  const printers = eligible(input);
  const byLocation = new Map<string, DecidePrinter[]>();
  for (const printer of printers) {
    byLocation.set(printer.locationId, [...(byLocation.get(printer.locationId) ?? []), printer]);
  }
  for (const [locationId, group] of byLocation) {
    const location = input.locations.get(locationId);
    if (location === undefined) continue;
    // Rule 1 first: each printer with a candidate that lands in a planned visit takes it.
    const rest: DecidePrinter[] = [];
    for (const printer of group) {
      const set = pool.of(printer);
      if (set.candidates.some((candidate) => lands(candidate.readyAt, location) !== null)) {
        const choice = chooseOne(set.candidates, location);
        const visit = lands(choice.chosen.readyAt, location);
        assign({ printer, set, choice, withPrinterIds: visit?.printerIds ?? [] }, location);
      } else {
        rest.push(printer);
      }
    }
    // Rule 2 for the rest when several are ready together.
    let alone = rest;
    if (rest.length >= 2) {
      const sets = new Map(rest.map((printer) => [printer.id, pool.of(printer)]));
      const { members, visitAt } = commonEnd(rest, sets, pool, location);
      const ids = members.map((member) => member.printer.id);
      for (const member of members) {
        const set = sets.get(member.printer.id) as CandidateSet;
        const others = lostTo(member.others, 'not_in_common_end');
        assign(
          {
            printer: member.printer,
            set,
            choice: { chosen: member.candidate, rule: 'common_end', visitAt, others },
            withPrinterIds: ids.filter((id) => id !== member.printer.id),
          },
          location,
        );
      }
      alone = rest.filter((printer) => !ids.includes(printer.id));
    }
    // Rules 3 and 4 one by one, each walking again with what the others took.
    for (const printer of alone) {
      const set = pool.of(printer);
      if (set.candidates.length === 0) {
        nothing(printer, set);
        continue;
      }
      assign(
        { printer, set, choice: chooseOne(set.candidates, location), withPrinterIds: [] },
        location,
      );
    }
  }
  return printers.flatMap((printer) => {
    const decision = decisions.get(printer.id);
    return decision === undefined ? [] : [decision];
  });
}

/** The simple player (spec 7): the first scheduler behind the switch. */
export const player: Scheduler = { id: 'player', decide: (input) => decide(input) };
