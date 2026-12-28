/**
 * The scheduler interface and the decisions of the simple player (scheduler rethink spec 7, 11, 12).
 * A scheduler is a pure function of a snapshot of the farm: what each ready printer should start now,
 * with one sentence for people and the reasons as data.
 */
import type { FileRepeat } from '../printing/repeat.ts';
import type { OrderState } from '../production/model.ts';
import type { ConditionResult } from '../queue-conditions.ts';
import type { PassedOverWhy, WalkPlate } from '../queue-walk.ts';
import type { Queue, QueueRow } from '../queues.ts';
import type { MeasurementNeed } from '../scheduler/model.ts';
import type { GroupPick } from '../settings.ts';
import type { Span } from '../visit.ts';
import type { PersonStretch } from './shift.ts';

/** Why a start needs a person to confirm it (spec 10.4). */
export type ConfirmReason = 'block' | 'pause_change' | 'filament_unmapped' | 'filament_not_linked';

/** A plate as a scheduler sees it: what it fits, how long it prints, what it asks of a start. */
export interface DecidePlate extends WalkPlate {
  name: string;
  /** Parts one print gives, by part id. */
  yields: Record<string, number>;
  /** Why its start needs a person whatever printer takes it, such as a change at a pause. */
  confirm: ConfirmReason[];
  /** The bed temperature it prints at, for a bed measurement in front of it; unknown when left out. */
  bedTempC?: number;
  /** The loop of a file that prints its plate several times; every number here is for one pass. */
  repeat?: FileRepeat | null;
  /** The code of the plate takes the parts off, so nobody clears it (repeated G-code design 5.3). */
  clearsItself?: boolean;
}

/** A visit the location's visit plan already holds, from the other printers' ready times. */
export interface PlannedVisitTime {
  /** When the person is called. */
  at: Date;
  /** The first ready time it takes, or its window's start. */
  opensAt: Date;
  /** The last ready time it can take. */
  latestAt: Date;
  /** The printers it clears. */
  printerIds: string[];
}

/** A location as a scheduler sees it. */
export interface DecideLocation {
  id: string;
  /** Its time zone, for the sentences. */
  zone: string;
  /** The windows when someone is there, from now on, merged. */
  presence: Span[];
  /**
   * The same presence per person, with the location's working hours as `userId` null, for the
   * condition "who is on shift"; nobody is known when left out.
   */
  people?: PersonStretch[];
  /** When today's presence ends (spec 6.3a); null when nobody is expected for the rest of the day. */
  presenceEnd: Date | null;
  /** The planned visits, in time order. */
  visits: PlannedVisitTime[];
  /** The visit tolerance in force, in seconds. */
  toleranceS: number;
  /**
   * How long a cleared printer waits for the rest of its visit before it chooses, in seconds
   * (`chooseTogetherMin`, spec 7.3a); no wait when 0 or left out.
   */
  togetherS?: number;
}

/** A print block a printer is under now (spec 7.7). */
export interface DecideBlock {
  endsAt: Date;
  /** The block's pre-heat lead before its end, in seconds. */
  preheatS: number;
  /** Whether a start after the block begins by itself; false waits for a person (spec 10.4). */
  autoStart: boolean;
  /** Whether a bed measurement may run inside it (bed level 13.6). */
  measurementsAllowed: boolean;
}

/** One tool of a printer that keeps a spool per tool. */
export interface DecideHead {
  tool: number;
  /** Whether it is known to hold nothing. */
  empty: boolean;
  /** What is on it, as `DecidePrinter.spool` says it; null when it is empty or not known. */
  spool: DecidePrinter['spool'];
}

/** A printer a scheduler decides for: in auto, idle, cleared, with no latch (spec 6.5). */
export interface DecidePrinter {
  id: string;
  name: string;
  locationId: string;
  profileId: string | null;
  tags: string[];
  /** How long a finished plate cools before it can be taken off. */
  coolingS: number;
  /** From the decision to the print's first layer: heating and the start mesh, in seconds. */
  startS: number;
  /** The queues it walks, in the order of spec 4.5. */
  queueIds: string[];
  /**
   * The queues the farm walked before the ones in `queueIds`, when it hands the printer to the
   * scheduler of the queue it reached (spec 11.6b); none when left out.
   */
  walked?: PassedQueue[];
  /**
   * Whether its loaded spools take a row's colour rules for one of the row's plates and are of the
   * material the plate was sliced for (spec 6.5a): on a printer that keeps a spool per tool, the
   * tool that prints the plate. The player never swaps a spool.
   */
  takes(row: Pick<QueueRow, 'rules' | 'orderId'>, plateId: string): boolean;
  /**
   * Whether its loaded spools take the row's colour rules alone, for a print a person starts, which
   * counts for its row whatever the material (6.5a); as `takes` says when left out.
   */
  meetsRules?(row: Pick<QueueRow, 'rules' | 'orderId'>, plateId: string): boolean;
  /** Why its filament needs a person for this plate of the row (6.5a, 10.4); none when left out. */
  confirms?(row: Pick<QueueRow, 'rules' | 'orderId'>, plateId: string): ConfirmReason[];
  /**
   * Whether it also gets the plates whose filament needs a person (6.5b). The farm sets it once
   * nothing else is left for the printer; without it such a plate is passed over.
   */
  asksFilament?: boolean;
  /** The plate whose filament a person confirmed for the start that waits here: it asks no more. */
  confirmedPlateId?: string;
  /**
   * The tools whose filament does not suit the row's plate, on a printer that keeps a spool per
   * tool; `takes` is false when there are any. Left out on a printer with one.
   */
  misfits?(row: Pick<QueueRow, 'rules' | 'orderId'>, plateId: string): number[];
  /**
   * When its spools may run out in a print of the plate from `printAt` to `endsAt`: the period of
   * each one's estimate, the first to begin first; none when they last or their weight is unknown.
   */
  runouts(plateId: string, printAt: Date, endsAt: Date): Span[];
  /** Whether a print from `from` to `to` respects its print blocks (blocks 5.5). */
  fits(from: Date, to: Date): boolean;
  /** The print block it is under now; null when none. */
  block: DecideBlock | null;
  /** A bed measurement it needs; null when none or when the farm cannot run one. */
  measurement: MeasurementNeed | null;
  /** The spool on it, for "nothing fits its white PLA"; null when none is known. */
  spool: { material: string; colour: string | null } | null;
  /**
   * What it holds as a key: another one means other filament, so a person's confirmation of the
   * start before it no longer counts (10.4). The weight of a spool is no part of it.
   */
  filament?: string;
  /** What each tool holds, on a printer that keeps a spool per tool; left out on another. */
  heads?: DecideHead[];
  /**
   * Printers with the same `kind` have the same candidates at the same moment (spec 7.6a): the same
   * profile, tags, loaded filament and spool weight, queues, location, cooling, start time and
   * blocks. The snapshot builds it; a printer with a kind of its own is never grouped.
   */
  kind: string;
  /** When its plate was last cleared, for the wait of spec 7.3a; unknown when left out. */
  clearedAt?: Date | null;
  /**
   * The file it prints, when that could print its plate once more (repeated G-code design 5.4): the
   * printer is decided for as if it were free at `freeAt`, the end of the pass under way. Choosing
   * `versionId` lets the file go on, so that print needs no heating, and its filament was settled
   * with the first pass unless it was changed since (`refilled`).
   */
  loop?: { versionId: string; freeAt: Date; refilled?: boolean };
}

/**
 * What is paused, by id, with when each pause ends; null for one a person resumes (spec 11.7). A
 * queue's and a row's pause hold in their queue, a part's and a product's across the farm.
 */
export interface Paused {
  queues: ReadonlyMap<string, Date | null>;
  rows: ReadonlyMap<string, Date | null>;
  parts: ReadonlyMap<string, Date | null>;
  products: ReadonlyMap<string, Date | null>;
}

/** Whether `id` is paused in `pauses` at `at`. */
export function pausedAt(pauses: ReadonlyMap<string, Date | null>, id: string, at: Date): boolean {
  if (!pauses.has(id)) return false;
  const until = pauses.get(id) ?? null;
  return until === null || until.getTime() > at.getTime();
}

/** Everything one decision run reads, as a snapshot taken at `now` (spec 11.1). */
export interface DecideInput {
  now: Date;
  /** The printers to decide for: ready now, or under a block whose pre-heat lead has begun. */
  printers: DecidePrinter[];
  /**
   * The printers whose plate waits for a person in the visit under way and which choose a plate
   * themselves once it is cleared, as if they were ready now (spec 7.3a); none when left out.
   */
  clearing?: DecidePrinter[];
  /** Every queue a printer walks, by id. */
  queues: ReadonlyMap<string, Queue>;
  plates: ReadonlyMap<string, DecidePlate>;
  /** The state of each order a row prints for. */
  orders: ReadonlyMap<string, OrderState>;
  locations: ReadonlyMap<string, DecideLocation>;
  /** The name of every printer of the farm, by id, for the sentences ("with Mittens"). */
  printerNames: ReadonlyMap<string, string>;
  /** People's names by user id, for the conditions a start's sentence names; left out: "someone". */
  personNames?: ReadonlyMap<string, string>;
  /** What is paused (spec 11.7); nothing when left out. */
  paused?: Paused;
  /** What each queue takes from a group first, by queue id; `missing_part` for one left out. */
  groupPick?: ReadonlyMap<string, GroupPick>;
}

/** A queue a printer passed over, and why (spec 12.1). */
export interface PassedQueue {
  queueId: string;
  /**
   * As the walk says, or `colour` when only the loaded spool kept the printer from a row, or `taken`
   * when printers decided earlier in the same run took what the rows still needed (spec 7.4), or
   * `declined` when the queue's scheduler gave the printer nothing (spec 11.6b), or `paused` when
   * the queue or every row that could print is paused (11.7), or `filament` when all it could start
   * waits for a person to say whether the loaded filament suits the plate (6.5b).
   */
  why: PassedOverWhy | 'colour' | 'taken' | 'declined' | 'paused' | 'filament';
  /**
   * For `conditions`: the first plate that fitted the printer, when it would print and be ready,
   * and the result of every node of the queue's tree for it. Left out otherwise, and for a queue an
   * outside scheduler walked.
   */
  tried?: TriedConditions;
  /**
   * The tools whose filament kept the printer from a plate of the queue that fits it (untracked
   * filament per head design 10.4), whatever `why` says; left out when there are none.
   */
  misfits?: number[];
}

/** The plate a walk tried first in a queue whose conditions held none (queue condition groups spec). */
export interface TriedConditions {
  printAt: Date;
  endsAt: Date;
  readyAt: Date;
  result: ConditionResult;
}

/** Which rule of spec 7.3 chose the variant. */
export type ChoiceRule = 'planned_visit' | 'common_end' | 'nearest_visit' | 'order';

/** A candidate that lost, and to what (spec 7.3). */
export interface LostCandidate {
  rowId: string;
  plateId: string;
  readyAt: Date;
  /**
   * `shorter` and `ends_without_people`: another variant of its row stood for the row while people
   * are here (spec 7.3d). `not_for_date`: it makes nothing its order lacks for the nearest date,
   * and another candidate of the order does. `more_kits_made`: it was as good as the chosen plate,
   * whose part has fewer kits in the order they share (order dates spec).
   */
  why:
    | 'misses_visit'
    | 'farther_from_visit'
    | 'not_in_common_end'
    | 'later_in_order'
    | 'shorter'
    | 'ends_without_people'
    | 'not_for_date'
    | 'more_kits_made';
}

/** A start a scheduler asks for. */
export interface StartDecision {
  kind: 'start';
  printerId: string;
  queueId: string;
  rowId: string;
  /** The row's order; null for a row a person added by hand. */
  orderId: string | null;
  plateId: string;
  versionId: string;
  group: number;
  /** When the bed starts to heat: now. */
  heatAt: Date;
  /** When the print begins: after heating, or at the end of a block. */
  printAt: Date;
  /**
   * The end of the print block the printer is under: the start heats now and sends the print
   * then (spec 7.7). Null without a block, when the print goes as soon as the bed is hot.
   */
  blockEndsAt: Date | null;
  endsAt: Date;
  /** When a visit can take the plate: its end plus cooling. */
  readyAt: Date;
  rule: ChoiceRule;
  /** The visit the plate lands in or is nearest to; null when none is planned. */
  visitAt: Date | null;
  /** Printers whose plates end in the same visit, for "with Mittens". */
  withPrinterIds: string[];
  others: LostCandidate[];
  /**
   * The date its order lacks parts for, when that dropped other plates of the order from the choice
   * (order dates spec); null otherwise.
   */
  lackingBy: Date | null;
  /** A due or forced bed measurement goes first (spec 10.6); null when none. */
  measurementFirst: { endsAt: Date; forced: boolean } | null;
  /** Why the start waits for a person; empty when it starts by itself. */
  awaitsConfirmation: ConfirmReason[];
  passedOver: PassedQueue[];
  sentence: string;
}

/** Why a ready printer gets nothing (spec 7.5). */
export type NothingWhy =
  /** It walks no queue. */
  | 'no_queues'
  /** Its queues hold no row that needs parts. */
  | 'empty'
  /** No variant fits its profile, tags or blocks. */
  | 'no_fit'
  /** No variant that fits passes the conditions. */
  | 'conditions'
  /** No row takes its loaded spool. */
  | 'colour'
  /** Printers decided before it in this run took what was left. */
  | 'taken'
  /** Its queues, or what they hold for it, are paused (spec 11.7). */
  | 'paused'
  /** It waits for the rest of its visit to be cleared, to choose with them (spec 7.3a). */
  | 'together'
  /** Its heaters are on with no print behind them, so it is not ready: a person set them. */
  | 'heat';

/** A ready printer that starts nothing. */
export interface NothingDecision {
  kind: 'nothing';
  printerId: string;
  why: NothingWhy;
  passedOver: PassedQueue[];
  /** For `together`: until when it waits at most, for whom, and the bed heat it may take meanwhile. */
  together?: TogetherWait;
  sentence: string;
}

/** A cleared printer's wait for the rest of its visit (spec 7.3a). */
export interface TogetherWait {
  /** When it chooses even if the visit still has plates to clear. */
  until: Date;
  /** The printers whose plates the visit still has to clear. */
  withPrinterIds: string[];
  /** The lowest bed temperature among the plates it could take; null when none is known. */
  bedTempC: number | null;
}

export type Decision = StartDecision | NothingDecision;

/** One scheduler behind the switch (spec 11.1). */
export interface Scheduler {
  /** Stable id, stored in the setting `schedulerMode`, such as `player`. */
  id: string;
  /** What each printer of the input should start now, with the reasons. */
  decide(input: DecideInput): Decision[];
}
