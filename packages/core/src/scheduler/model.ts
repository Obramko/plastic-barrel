/**
 * The scheduler's model (scheduler spec section 2): every type the decision engine reads and writes.
 * Instants are `Date`s and durations are seconds ending in `S`, as elsewhere in core. M2 builds
 * the input from its entities; the types it must provide are marked "From M2".
 */

import type { ActionVia } from '../farm-action.ts';
import type { SlotFeed } from '../printing/gcode-read.ts';
import type { RunOverrides, RunSlot } from '../printing/run.ts';
import type { AllocationLine } from '../production/order-book.ts';
import type { VisitValues } from '../visit.ts';

/** How the idle-versus-priority rule walks the options (scheduler spec 6.3, 12.1). */
export type SwapStrategy = 'step_by_step' | 'cheapest_saving' | 'priority_only';

/** How a predicted runout weighs against priority (scheduler spec 8.4, 12.1). */
export type RunoutPolicy = 'product_first' | 'spool_timing_first';

/** A plate as the engine sees it (spec 3.8, 4.6.3). From M2a and M2b. */
/** One filament slot of a plate version: a tool, a lane of a multi-material unit or a pause change. */
export interface PlateSlot {
  /** The slot index as the file numbers it, from 0. */
  slot: number;
  /** Spoolman filaments linked to the slot's filament profile; null when the profile has no links yet. */
  compatibleFilamentIds: string[] | null;
  /** The material of the slot's filament profile, as the file states it. */
  material: string;
  filamentG: number;
  /** How the slot is fed: its own tool, a manual change at a pause, or a multi-material unit. */
  feed: SlotFeed;
}

/** Which slot prints which colour role (in the UI, colour of the part) of a part the plate yields. */
export interface PlateRole {
  partId: string;
  roleId: string;
  slot: number;
}

/**
 * How much of a person's attention a plate takes per hour of print (scheduler spec 17.3): how often
 * someone has to come to the printer, and how fiddly its parts are to take off and sort. The engine
 * treats calm and normal alike (17.5).
 */
export type Hassle = 'calm' | 'normal' | 'hassle';

export interface SchedulerPlate {
  id: string;
  /** The immutable file version queued work refers to (spec 4.6.1). */
  versionId: string;
  name: string;
  /** The printer profile the file was sliced for (spec 3.8). A plate without one never fits a printer. */
  profileId: string;
  /** Tags a printer must have, such as a bed size class. */
  requiredTags: string[];
  /** The slicer's print time. */
  durationS: number;
  /**
   * The print time from the finished runs of this version (scheduler spec 17.7); null while there
   * are none, and the engine plans with `durationS`.
   */
  historyS: number | null;
  /** The sum of the slots' grams. */
  filamentG: number;
  /** First-layer bed temperature, what pre-heat targets (spec 4.10.1). */
  bedTempC: number;
  /** Parts one print yields, by part id. */
  yields: Record<string, number>;
  /** The filament slots (M2a spec section 7). */
  slots: PlateSlot[];
  /** Set by a person on the plate (scheduler spec 17.3). */
  hassle: Hassle;
  /** Which slot prints which colour of each part it yields. */
  roles: PlateRole[];
}

/** What an order accepts for one colour role of a part (M2a spec section 7). */
export interface RoleRule {
  roleId: string;
  /**
   * The materials the slot and the spool may have, compared without regard to case; never empty.
   * Null means "Any material", which a person chose on purpose (or the role has no rule).
   */
  materials: string[] | null;
  /** Groups of acceptable Spoolman filament ids, one per value the order named; null means any filament. */
  accepts: string[][] | null;
  /** True: a print may move to another group when a spool runs out. False: it stays in one group. */
  mixing: boolean;
}

/** Parts still to print for one part of an order. */
export interface PartDemand {
  partId: string;
  count: number;
  /** How many of this part one kit takes: the BOM quantity, 1 for an order of one part. */
  perKit: number;
  /** One rule per role of the part; a role without a rule from the order gets `accepts: null`. */
  roles: RoleRule[];
}

/** A spool on hand that a printer could get after a runout (M2a plan R3). */
export interface SpareSpool {
  id: string;
  filamentId: string;
  material: string;
  remainingG: number | null;
}

/** An order with the demand of its open batches (spec 3.9, 4.3.13 to 4.3.15). From M2a. */
export interface SchedulerOrder {
  id: string;
  name: string;
  queueId: string;
  /** 1 is the highest, within the queue. */
  priority: number;
  deadline: Date | null;
  /**
   * A need without an end (scheduler spec 17.2): its quantity is a placeholder, and `demand` is what
   * its stock targets still lack (`standingCount`), not what its open batches need.
   */
  standing: boolean;
  /**
   * The order's own limit on the pause for a spool swap (scheduler spec 17.6), which wins over the
   * printer's; null: the printer's.
   */
  runoutIdleMaxS: number | null;
  /**
   * Parts still to print with the colour rules of their roles: demand minus stock minus every plate
   * running. M3's own reservations are NOT subtracted here; the engine subtracts and gives back its
   * own (I17).
   */
  demand: PartDemand[];
}

/** The parts of one plate that go to one order (scheduler spec 9.5). */
export interface OrderShare {
  orderId: string;
  parts: Record<string, number>;
}

/** Who gets a plate's parts, in allocation order; only orders that get at least one part. */
export type Allocation = OrderShare[];

/** A queue and the printers that serve it (spec 3.4, 4.3.7). From M2c. */
export interface SchedulerQueue {
  id: string;
  name: string;
  /** 1 is the highest. */
  priority: number;
  partsOrder: 'balanced_kits' | 'part_by_part';
  printerIds: string[];
}

/**
 * A start the scheduler chose and keeps from one decision run to the next (scheduler spec 3.5),
 * until the printer's run opens or a later run drops it. It has an order and no batch: the run
 * gets its batches when it opens (M2b spec 11.1, item 1).
 */
export interface Reservation {
  printerId: string;
  plateId: string;
  /** The plate version the start prints. */
  versionId: string;
  /** The lead order: the one that set the plate's rank (scheduler spec 9.6). */
  orderId: string;
  /** Who gets the plate's parts, fixed when the start was chosen (scheduler spec 9.5). */
  allocation: Allocation;
  heatAt: Date;
  printAt: Date;
  endsAt: Date;
  /** The start waits for a person to confirm it. */
  awaitsConfirmation: boolean;
  /** When someone confirmed the start; null before. */
  confirmedAt: Date | null;
  /** Who confirmed it; null before, and once that account is deleted. */
  confirmedById: string | null;
  /** Their username at the time; null before a confirmation. */
  confirmedBy: string | null;
  /** A confirmation froze the plate: a better one only gives a hint (H12). */
  frozen: boolean;
  /** When the heater command was acknowledged (H11); null before pre-heat. */
  preheatSentAt: Date | null;
  /**
   * What the decision run that chose the start recorded: its rule, confirmation reasons, power
   * wait (`powerWaitS`) and explanation. Kept as JSON, so instants come back as ISO strings; older
   * rows have no power wait.
   */
  decision: Record<string, unknown>;
  createdAt: Date;
}

/** Where the scheduler keeps its reservations: one per printer at most. */
export interface ReservationStore {
  list(): Promise<Reservation[]>;
  /** Writes the printer's reservation, replacing the one it had. */
  save(reservation: Reservation): Promise<void>;
  /** Drops the printer's reservation; nothing happens without one. */
  remove(printerId: string): Promise<void>;
  /** Records when pre-heat was sent; null when the printer has no reservation. */
  markPreheatSent(printerId: string, at: Date): Promise<Reservation | null>;
  /**
   * Records a confirmation and freezes the plate (H12); null when the printer has no reservation.
   * `by` is null for a confirmation given at the printer, where nobody is signed in.
   */
  markConfirmed(
    printerId: string,
    at: Date,
    by: { userId: string; username: string } | null,
  ): Promise<Reservation | null>;
}

/** What a busy printer prints, for visits and same-part visits (spec 4.2.4). From M2b. */
export interface RunningPrint {
  printerId: string;
  runId: string;
  /** Null for an external print with no known version. */
  plateId: string | null;
  versionId: string | null;
  /** Where the parts go (M2a 3.8): one line per batch and part; empty when no batch takes them. */
  allocation: Array<{ orderId: string; batchId: string; partId: string; count: number }>;
  /** Parts the print will deliver, by part id; empty for an external print. */
  yields: Record<string, number>;
  /** Kept for the rounds' same-part rule: the keys of `yields`. */
  parts: string[];
  /**
   * When the print ends. Before `printing` it is an estimate (M2b spec 11.1, item 2); an invalid
   * `Date` when the version has no print time.
   */
  endsAt: Date;
  /** Grams the running print still needs, from gcode metadata and progress; null when unknown. */
  filamentRemainingG: number | null;
  /**
   * The slot printing now, the filament on it and, for every order in the allocation, that order's
   * rules for the roles the slot prints.
   */
  slot: {
    slot: number;
    filamentId: string | null;
    roles: Array<{ orderId: string; partId: string; rule: RoleRule }>;
  } | null;
}

/** Which batches a new run's parts go to. */
export type RunAllocation =
  /** A start by hand: the lines the person confirmed. */
  | { kind: 'batches'; lines: AllocationLine[] }
  /** The scheduler's reservation, turned into batches when the run is created (M2b spec 11.1). */
  | { kind: 'orders'; allocation: Allocation; leadOrderId: string };

/** What a run begins with (M2b spec 4.1). */
export interface RunOpening {
  allocation: RunAllocation;
  slots: RunSlot[];
  startedBy: string | null;
  /**
   * Where the start came from: an action channel, or the slicer for a file sent with a printer
   * chosen; left out for a start the scheduler made.
   */
  startedVia?: ActionVia | 'slicer';
  overrides: RunOverrides;
}

/** What a dispatch job asks a printer to do (spec 4.2.1 to 4.2.3). From M2b, except the last two. */
export interface Dispatcher {
  /**
   * Creates the printer's run with its allocation, before anything is sent; null while the printer
   * has an open run. The other methods act on the printer's open run (M2b spec 11.1).
   */
  openRun(
    printerId: string,
    plate: SchedulerPlate,
    opening: RunOpening,
  ): Promise<{ runId: string; allocation: AllocationLine[] } | null>;
  /** Ends the printer's open run before its print started. */
  endRun(printerId: string, outcome: 'cancelled' | 'error', reason: string): Promise<void>;
  /** Puts the plate's file on the printer when a file of its unique name is not there; resolves when it is. */
  uploadPlate(printerId: string, plate: SchedulerPlate, signal: AbortSignal): Promise<void>;
  /** Heats every bed zone to `bedTempC` (clamped to each heater's max_temp) with non-blocking commands; resolves on the acknowledgement. */
  preheat(printerId: string, bedTempC: number, signal: AbortSignal): Promise<void>;
  /** Resolves when every bed zone is within tolerance of its target, or rejects on `signal`. */
  waitForBed(printerId: string, bedTempC: number, signal: AbortSignal): Promise<void>;
  cancelPreheat(printerId: string): Promise<void>;
  /** Sends the print; resolves once Moonraker reports it running (spec 4.4.2); rejects with `StartRefused` on a definite refusal, `StartUnclear` otherwise (spec 4.2.3). */
  startPrint(printerId: string, plate: SchedulerPlate): Promise<void>;
  /** Switches off the heaters the farm turned on; a no-op when a job runs or the targets are not ours (I3). */
  heatersOff(printerId: string): Promise<void>;
  /** Bed level 5.3 to 5.5; the bed plan implements it. Resolves once the run is under way. */
  runMeasurement(
    printerId: string,
    options: { thenPlate: SchedulerPlate | null; preheatAt: Date | null },
  ): Promise<void>;
}

/** One weekly stretch in a location's local time (scheduler spec 4.1, 5.2). */
export interface WeeklyStretch {
  /** ISO weekday the stretch starts on: 1 is Monday, 7 is Sunday. */
  day: 1 | 2 | 3 | 4 | 5 | 6 | 7;
  /** Local start, "HH:MM". */
  from: string;
  /** Local end, "HH:MM"; at or before `from` it ends the next day. */
  to: string;
  /**
   * A flexible end (shift-end spec 2): the person may stay until this local "HH:MM", within 24
   * hours of `from`. The planner plans with `to`; this only bounds the question until when.
   */
  latest?: string;
}

/**
 * A pause that repeats every week inside a weekly schedule, such as lunch (scheduler spec 4.1b). It
 * cuts the weekly stretches on its days, and nothing else.
 */
export interface WeeklyBreak {
  /** ISO weekdays it falls on: 1 is Monday, 7 is Sunday. */
  days: Array<WeeklyStretch['day']>;
  /** Local start, "HH:MM". */
  from: string;
  /** Local end, "HH:MM", later than `from` on the same day. */
  to: string;
}

/**
 * Hours that repeat every week in which whoever the schedule belongs to has time for hassle plates
 * (scheduler spec 17.4). They mark the weekly stretches on their days and add no presence.
 */
export interface WeeklyFreeHours {
  /** ISO weekdays they fall on: 1 is Monday, 7 is Sunday. */
  days: Array<WeeklyStretch['day']>;
  /** Local start, "HH:MM". */
  from: string;
  /** Local end, "HH:MM", later than `from` on the same day. */
  to: string;
}

/**
 * A span during which someone is at a location and can clear plates (scheduler spec 4.1). `userId`
 * null is the location's staffed hours: "someone", with the farm's visit values (H3).
 */
export interface Presence {
  locationId: string;
  userId: string | null;
  from: Date;
  to: Date;
  /** Marked free, with time for hassle plates (scheduler spec 17.4); absent or false is busy. */
  free?: boolean;
  /**
   * The latest the person may stay past `to` when their end is flexible and not known yet
   * (shift-end spec 2); absent once a change moved the end, and on every other stretch.
   */
  latestEnd?: Date;
}

/**
 * A change someone announces during the day (scheduler spec 4.2). `stay_until`: "today I'll stay
 * until 23:00", also when it is earlier than planned. `leave_at`: "I'm leaving at 18:00"; at now it
 * is "leaving now". `not_coming`: removes presence between `from` and `to`; `userId` null is the
 * location's staffed hours ("nobody tomorrow"). `coming`: "tomorrow I'll be here 10 to 20", also a
 * drop-in. `free` and `busy` mark presence without changing it (scheduler spec 17.4): `free` is "I
 * have time until 14:00" from `from` to `to`, `busy` ends the person's free time from `at` on.
 */
export type PresenceChange =
  | { kind: 'stay_until'; userId: string; locationId: string; until: Date }
  | { kind: 'leave_at'; userId: string; locationId: string; at: Date }
  | { kind: 'not_coming'; userId: string | null; locationId: string; from: Date; to: Date }
  | { kind: 'coming'; userId: string; locationId: string; from: Date; to: Date }
  | { kind: 'free'; userId: string; locationId: string; from: Date; to: Date }
  | { kind: 'busy'; userId: string; locationId: string; at: Date };

export type { VisitValues };

/** The values of the planner, and how long a spool change takes (scheduler spec 4.3, H13). */
export type EngineValues = VisitValues & {
  /** The longest time a person needs to change a spool. */
  spoolChangeMaxS: number;
  /**
   * What one visit to the printers is worth, in seconds of printer idle time (scheduler spec
   * 18.2). Absent or 0: visits are free.
   */
  visitCostS?: number;
};

/**
 * What a person does at a printer in the walk of a visit (scheduler spec 4.13): clear its plate (or
 * check it), change the spool of a print paused for one, or look at a print paused for a reason the
 * farm does not know as a runout.
 */
export type WalkKind = 'clear' | 'spool_change' | 'look';

/** A planned visit at one location (spec 3.12, scheduler spec 4.3). */
export interface SchedulerVisit {
  locationId: string;
  opensAt: Date;
  /** When the person is called: the visit's time; every clear time of the visit follows it. */
  at: Date;
  windowEndsAt: Date | null;
  /** The last ready time the visit can take (`PlannedVisit.latestAt`). */
  latestAt: Date;
  /** The people present at `at`; empty for the staffed hours (H33). */
  userIds: string[];
  /** What the person does, in walk order. */
  printers: Array<{
    printerId: string;
    action: WalkKind;
    readyAt: Date;
    doneAt: Date;
  }>;
}

/** How a print block behaves (scheduler spec 5.3). New prints never start inside a block. */
export interface PrintBlockPolicy {
  /** Prints may run on into the block for at most this many minutes; 0 means they end before it. */
  overrunMin: number;
  /** Pre-heat may begin this many minutes before the block ends, so the print begins as it ends. */
  preheatBeforeEndMin: number;
  /**
   * Whether the scheduler starts prints by itself when the block ends. When false, a plate reserved
   * for after the block waits for a start confirmation (scheduler spec 5.4).
   */
  autoStartAfter: boolean;
  /** Whether bed measurements may run inside the block (bed level 13.6). */
  measurementsAllowed: boolean;
}

/** Where a print block applies, from the broadest level to the narrowest (scheduler spec 5.1). */
export type BlockScope =
  | { kind: 'farm' }
  | { kind: 'location'; id: string }
  | { kind: 'place'; id: string }
  | { kind: 'printer'; id: string };

/** When a print block is in force (scheduler spec 5.2). */
export type BlockTiming =
  /** From `from` (null: already) until `until` (null: until someone lifts it). */
  | { kind: 'once'; from: Date | null; until: Date | null }
  /** Every week, in the scope's time zone; a farm-wide block uses the farm's (H15). */
  | { kind: 'weekly'; stretches: WeeklyStretch[] };

/**
 * Whom the author of a block or a clearing hold tells when they set, change or lift it (scheduler
 * spec 5.9): nobody, the people on shift during the window, everyone who works at the location, the
 * admins, or people picked by hand; and whether the group chats get it too.
 */
export interface Announcement {
  recipients: 'nobody' | 'on_shift' | 'location' | 'admins' | { userIds: string[] };
  groupChats: boolean;
}

/** A window in which no new prints start, on the farm, a location, a place or a printer (section 5). */
export interface PrintBlock {
  id: string;
  scope: BlockScope;
  /** Why, in the author's words: "neighbours sleep", "planned power cut". */
  note: string;
  timing: BlockTiming;
  policy: PrintBlockPolicy;
  announce: Announcement;
  /** Who set the block; null once that account is deleted. */
  setById: string | null;
  /** Their username at the time. */
  setBy: string;
  createdAt: Date;
  /** When someone lifted it; null while it is in force or scheduled. */
  liftedAt: Date | null;
  liftedBy: string | null;
}

/**
 * A span in which a printer may not start: the blocks on its chain that overlap, merged, with the
 * strictest policy per field (scheduler spec 5.16). `to` null means until someone lifts it.
 */
export interface BlockedStretch {
  from: Date;
  to: Date | null;
  blockIds: string[];
  notes: string[];
  policy: PrintBlockPolicy;
}

/** A power source of a location, in abstract units (scheduler spec 7.1). */
export interface PowerSource {
  id: string;
  locationId: string;
  name: string;
  capacity: number;
}

/** Power held by one heating printer, from the start of pre-heat until the bed stops drawing. */
export interface PowerHold {
  sourceId: string;
  cost: number;
  from: Date;
  to: Date;
}

/** The filament loaded on a printer (scheduler spec 8.1). */
export interface Spool {
  /** The Spoolman spool id; null for a manual filament (I18). */
  id: string | null;
  /**
   * The Spoolman id of the spool's filament; null for a manual filament, when Spoolman does not
   * say, and while the printer uses another Spoolman than the farm's (M2a plan R2a).
   */
  filamentId: string | null;
  material: string;
  colour: string;
  /** The low end of the remaining-weight estimate; null when unknown (spec 4.5.4). */
  remainingG: number | null;
  /** The spool's weight when full, from Spoolman; null when unknown (H18). */
  initialG: number | null;
  source: 'spoolman' | 'manual';
}

/** What the scheduler advises about a spool that will run out (scheduler spec 8.3). */
export interface RunoutAdvice {
  advice: 'change_now' | 'leave_it' | 'none';
  /** The idle time the runout would cause if the spool is left. */
  idleS: number;
  runoutAt: Date | null;
}

/** A bed measurement the printer needs (bed level 6.1, 6.5); null when the feature is off or there is no probe. */
export interface MeasurementNeed {
  /** The interval has passed. */
  due: boolean;
  /** The forced interval has passed: it may add idle time. */
  forced: boolean;
  /** How long the measurement takes once the bed is hot. */
  expectedS: number;
  /** How long the bed takes to heat for it. */
  heatUpS: number;
}

/** A printer's state as the engine sees it (scheduler spec 3.2). */
export type SchedulerPrinterState =
  /** In auto, idle and cleared (spec 4.1.3): the engine may give it a plate. */
  | { kind: 'ready' }
  /**
   * Printing, or paused (H13). `parts` are what the plate on it yields. A paused print waits for the
   * next visit: one that changes its spool when `needsSpool` is set (it paused for a runout, or for a
   * filament change), else one that looks at it, since nothing says a spool would help.
   */
  | {
      kind: 'busy';
      endsAt: Date;
      plateId: string | null;
      parts: string[];
      paused: boolean;
      needsSpool?: boolean;
    }
  /** A bed measurement runs (bed level): busy for the visits, never ready. */
  | { kind: 'measuring'; endsAt: Date }
  /**
   * A start decided earlier (scheduler spec 3.5). Until pre-heat begins a later run may change it;
   * once `preheatSentAt` is set it is locked and counts as busy.
   */
  | {
      kind: 'reserved';
      plateId: string;
      /** The lead order of `allocation`. */
      orderId: string;
      /** Who gets the plate's parts, fixed when the start was chosen (scheduler spec 9.5). */
      allocation: Allocation;
      heatAt: Date;
      printAt: Date;
      endsAt: Date;
      /** The plate waits for a start confirmation after a block that does not start by itself. */
      awaitsConfirmation: boolean;
      /** When someone confirmed the start; a confirmation freezes the plate (H12). */
      confirmedAt: Date | null;
      /** When the heater command was acknowledged (H11); null before pre-heat. */
      preheatSentAt: Date | null;
    }
  /** The engine leaves it alone, for this reason. */
  | {
      kind: 'unavailable';
      reason:
        | 'offline'
        | 'manual'
        | 'out_of_service'
        | 'needs_check'
        | 'not_cleared'
        | 'cooling'
        | 'heating_by_hand'
        | 'error';
      /** When a plate to clear or a check needs a person: a visit takes it, a print does not. */
      readyAt?: Date;
    };

/** A printer as the engine sees it. */
export interface SchedulerPrinter {
  id: string;
  name: string;
  locationId: string;
  placeId: string | null;
  tags: string[];
  /** The printer profile it prints with; a printer without one has no candidates (I21). */
  profileId: string | null;
  /** The queues it serves (spec 3.4). */
  queueIds: string[];
  /** Its power source and start cost; null means no limit. */
  power: { sourceId: string; cost: number } | null;
  /** How long its bed takes to heat for a print, the conservative `preheatMin` (H9). */
  preheatS: number;
  /** How long its own mesh at the start of a print takes, the conservative `startMeshMin` (H9). */
  startMeshS: number;
  /** How long a finished print cools before it can be taken off (spec 4.1.8, H23). */
  coolingS: number;
  spool: Spool | null;
  state: SchedulerPrinterState;
  settings: {
    /** How much idle time a lower-priority plate has to save to go first ("N", scheduler spec 6.2). */
    swapThresholdS: number;
    swapStrategy: SwapStrategy;
    /** How much a new choice must save to replace a reservation (scheduler spec 3.5). */
    reservationMinSavingS: number;
    /**
     * Use up the spool or leave a stub (scheduler spec 17.6): the longest pause from a runout to the
     * visit that swaps the spool; a longer one has the spool changed before the start. The farm's
     * `runoutIdleMaxMin`; `Infinity` is no limit, the spool is always used up.
     */
    runoutIdleMaxS: number;
  };
  measurement: MeasurementNeed | null;
}

/** Everything one decision run reads (scheduler spec 2.1), as a snapshot taken at `now`. */
export interface SchedulerInput {
  now: Date;
  printers: SchedulerPrinter[];
  plates: SchedulerPlate[];
  queues: SchedulerQueue[];
  orders: SchedulerOrder[];
  /** Spools on hand that a printer could get after a runout (M2a plan R3, R4). */
  spareSpools: SpareSpool[];
  powerSources: PowerSource[];
  /** Power already held: heat-ups the farm started that are still under way (scheduler spec 7.2). */
  powerHolds: PowerHold[];
  /** Expanded to the replay horizon (I11); people without printers.operate are left out (I13). */
  presence: Presence[];
  /** Each person's own visit values and name, by user id; values they leave out come from the farm. */
  people: Record<string, Partial<EngineValues> & { name: string }>;
  farmValues: EngineValues;
  /** The last visit per location id. */
  lastVisitAt: Record<string, Date | null>;
  /** Each location's time zone, by location id. */
  zones: Record<string, string>;
  farmZone: string;
  blocks: PrintBlock[];
  runoutPolicy: RunoutPolicy;
  /** Days flagged "avoid runouts", as local dates ("2026-11-06"), by location id (H31). */
  avoidRunoutsOn: Record<string, string[]>;
  /** A plate starts before a block only if it ends this margin before the block's start plus its overrun. */
  blockMargin: { share: number; minS: number };
  /** The weight of a full spool when Spoolman does not know it (H18). */
  fullSpoolG: number;
  /** The share of the work left that an order's last part must land before its deadline (H16). */
  deadlineMarginShare: number;
  /**
   * The plates each printer may consider, by printer id: what the `filterCandidates` hook left of
   * every plate (H7). A printer it leaves out, or a missing record, may consider every plate.
   */
  allowed?: Record<string, string[]>;
}

/** A plate after the chosen one, as the lookahead expects it. Not a commitment. */
export interface FollowUp {
  plateId: string;
  orderId: string;
  heatAt: Date;
  endsAt: Date;
  clearAt: Date | null;
  /** When the visit that clears it is called, or null after the last known window. */
  visitAt: Date | null;
  idleS: number;
}

/** One plate considered for a printer, with what the engine expects from it. */
export interface Option {
  plateId: string;
  /** The lead order: the one that ranks the plate (scheduler spec 9.6). */
  orderId: string;
  /** Every order the plate serves and the parts each gets, lead order first (scheduler spec 9.5). */
  allocation: Allocation;
  /** The lead order's queue priority. */
  queuePriority: number;
  /** The lead order's priority within its queue. */
  orderPriority: number;
  /** The lead order's forecast misses its deadline, so it ranks above every priority. */
  deadlineAtRisk: boolean;
  /** Every part type goes to orders at risk, so it ranks above a plate that also serves others (9.7). */
  onlyAtRisk: boolean;
  /**
   * For a lead order in a queue set to balanced kits, the most kits still missing of any part the
   * plate gives it, short of the stock target for a standing need; it ranks after priority and
   * before cost (scheduler spec 9.4, 17.10). 0 for part by part.
   */
  kitsShort: number;
  /** The plate's hassle level, normal when it has none (scheduler spec 17.3). */
  hassle: Hassle;
  /**
   * A hassle plate whose bed heats while someone free is on site, for an order not at risk: it
   * ranks above priority (scheduler spec 17.5).
   */
  freeTime: boolean;
  heatAt: Date;
  printAt: Date;
  /** When the spool is expected to run out mid-print, or null. */
  runoutAt: Date | null;
  /**
   * The spool would run out with a pause longer than the limit, so it is changed before the start
   * and the rest kept as a stub (scheduler spec 17.6); the plate plays with a full spool.
   */
  spoolFirst: boolean;
  endsAt: Date;
  /** When it is cleared, its place in the walk included; null after the last known window. */
  clearAt: Date | null;
  /** When the visit that clears it is called, or null after the last known window. */
  visitAt: Date | null;
  /** Idle time of this plate: waiting for a clear, plus waiting for a spool swap. */
  idleS: number;
  followUp: FollowUp | null;
  /**
   * What the choice compares: the idle time of this plate, the one likely to follow and, when their
   * chain is cleared before `spanEndsAt`, the plates after them, each counted up to that end
   * (scheduler spec 17.9). Without lookahead, `idleS`.
   */
  costS: number;
  /**
   * The time the plates counted in `costS` spend on pre-heat, start mesh and cooling, inside the
   * span when there is one (scheduler spec 18.10). A short plate pays it for fewer parts, so it is
   * what makes a plate of one cost more than a plate of five over the same hours.
   */
  setupS: number;
  /**
   * How many visits the plates counted in `costS` add: visits the location would not have without
   * them (scheduler spec 18.3).
   */
  addedVisits: number;
  /** The price of those visits, each at the value in force when it is called (scheduler spec 18.2). */
  visitCostS: number;
  /** Where the span every option of the printer is compared over ends; null without lookahead. */
  spanEndsAt: Date | null;
  /** The last ready time that visit can take: anything ready by then belongs to it. */
  visitLatestAt: Date | null;
  /** Another printer finishes the same part in the same visit (spec 4.3.16). */
  samePartInVisit: boolean;
  /** Parts the allocation gives to no order (spec 4.3.6, scheduler spec 9.2). */
  surplus: number;
  /** Why a person must confirm a start of this plate, apart from blocks (M2a plan R24). */
  confirmationReasons: ConfirmationReason[];
}

/** Why the chosen option won (scheduler spec 11.1). */
export type Rule =
  /** Nothing else could print. */
  | 'only_option'
  /** The highest-priority option won. */
  | 'priority'
  /** A lower-priority option saved at least the printer's threshold of idle time. */
  | 'idle_swap'
  /** A lower-priority option went first for free: the plate it passed over is still taken by the same visit. */
  | 'free_swap'
  /** An order whose forecast misses its deadline went first. */
  | 'deadline'
  /** Someone on site has time, so a hassle plate went before higher priority (scheduler spec 17.5). */
  | 'free_time'
  /** The reserved plate stayed: the new pick saves less than the minimum to replace it. */
  | 'kept_reservation'
  /** A bed measurement went in front of the plate without adding idle time (scheduler spec 3.4.5). */
  | 'measurement_first'
  /** A start confirmation froze the reserved plate (H12). */
  | 'frozen'
  /** The farm plan step moved the printer off its own pick (scheduler spec 18.4). */
  | 'farm_plan';

/** An option the chosen one won against, and why (scheduler spec 11.1). */
export interface PassedOver {
  option: Option;
  /**
   * `swapped_out`: ranked higher, but the chosen option saves `savedS` of idle time against it.
   * `same_priority`: more idle time (`savedS` more) or a weaker tie-break. `lower_priority`: it
   * would save `savedS` (negative: cost more), short of the threshold. `runout_unattended`: its
   * spool would run out when nobody is there to swap it, and spool timing comes first; `savedS` is
   * 0. `kept_reservation`: it saves only `savedS` against the reserved plate, less than the minimum.
   * `hassle_busy`: a hassle plate while nobody on site is free (scheduler spec 17.5); `savedS` is 0.
   */
  reason:
    | 'swapped_out'
    | 'same_priority'
    | 'lower_priority'
    | 'runout_unattended'
    | 'kept_reservation'
    | 'hassle_busy';
  savedS: number;
}

/** A plate left out because it would still print too far into the next blocked stretch. */
export interface SkippedPlate {
  plateId: string;
  orderId: string;
  endsAt: Date;
}

/** What one decision run may be told besides the input (scheduler spec 3.4, H7). */
export interface DecideOptions {
  /** Look one plate ahead (spec 4.3.5). On by default. */
  lookahead?: boolean;
  /** The presence change that caused this run, so changed decisions can say so and bypass the minimum saving. */
  presenceChange?: PresenceChange;
  /** Which plates a printer may consider, from the `filterCandidates` hook (H7). */
  allowed?: (printerId: string, plateId: string) => boolean;
  /**
   * Reorders a printer's options before the swap rule, from the `rankCandidates` hook (H7). `input`
   * is the one the engine decides on, which a forecast moves to a later time.
   */
  rank?: (printerId: string, options: Option[], input: SchedulerInput) => Option[];
  /** Orders whose forecast misses their deadline (H16). */
  atRisk?: Set<string>;
  /** Plates already given elsewhere, such as the starts of the run a likely decision follows. */
  taken?: Allocation[];
  /**
   * The farm plan step (scheduler spec 18.4), on by default. It needs lookahead and a price on
   * visits; a forecast that replays the queue turns it off.
   */
  farmPlan?: boolean;
  /**
   * The plate a printer takes when it is among its options, whatever its own rule picks, by
   * printer id: how the farm plan step tries a plan. A plate frozen by a confirmation stays.
   */
  prefer?: ReadonlyMap<string, string>;
}

/** What the farm plan step changed for a printer, and what the plan gains (scheduler spec 18.4). */
export interface FarmPlanNote {
  /** The plate the printer's own rule picked. */
  plateId: string;
  orderId: string;
  /** The visits the farm's plates add until `until` under the plan. */
  visits: number;
  /** The same count with every printer on its own pick. */
  visitsBefore: number;
  /** What the plan saves against the printers' own picks: idle time plus the price of visits. */
  savedS: number;
  /** The end of the span both were played over. */
  until: Date;
}

/** A printer gets a plate (scheduler spec 2.2). */
export interface StartDecision {
  printerId: string;
  kind: 'start';
  chosen: Option;
  rule: Rule;
  passedOver: PassedOver[];
  /** Seconds between now and the power slot (scheduler spec 7). */
  powerWaitS: number;
  thresholdS: number;
  /** The printer's minimum saving to replace a reservation (scheduler spec 3.5). */
  minReplaceSavingS: number;
  /** The start waits for a confirmation after a block that does not start by itself (scheduler spec 5.4). */
  awaitsConfirmation: boolean;
  /**
   * Why a person must confirm the start; empty when it starts by itself. `awaitsConfirmation` is
   * true exactly when this is not empty (M2a plan R24).
   */
  confirmationReasons: ConfirmationReason[];
  /** A confirmation froze the plate; a better one only produces a hint (H12). */
  frozen: boolean;
  /**
   * The reserved plate this decision replaces, or null when it is new or the same plate. The same
   * plate may serve other orders than before: `chosen.allocation` is always the one to keep.
   */
  replaces: { plateId: string; orderId: string } | null;
  /** The presence change that caused this run, when it changed the plate. */
  presenceChange: PresenceChange | null;
  /** The bed was heating for an earlier plate inside a block; that pre-heat stops first. */
  cancelsPreheat: boolean;
  /** The next blocked stretch that limited the choice, if a plate was left out for it. */
  stretch: BlockedStretch | null;
  /** Plates left out because they would print too far into `stretch`. */
  skipped: SkippedPlate[];
  /** A bed measurement in front of the plate (scheduler spec 3.4.5), or null. */
  measurementFirst: { at: Date; endsAt: Date } | null;
  /** Why a due measurement was not placed in front of the plate, or null. */
  measurementSkipped: 'would_add_idle' | 'deadline_at_risk' | 'block' | 'waiting_for_power' | null;
  /** Set when the farm plan step chose the plate over the printer's own pick; else null. */
  farmPlan: FarmPlanNote | null;
}

/** Why a ready printer gets no plate (scheduler spec 2.2, 11.2). */
export type WaitReason =
  | 'no_queue'
  | 'no_filament'
  | 'no_matching_plate'
  /** A plate passes profile, tags and demand, but no loaded filament matches the orders' colours. */
  | 'no_matching_colour'
  /** The plates that would serve are fed by several tools or a unit: a person starts them. */
  | 'starts_by_hand_only'
  | 'no_demand'
  | 'over_power_capacity'
  | 'print_block'
  | 'guard_vetoed'
  | 'cancelled_by_person'
  /**
   * The printer's last scheduled start ended without a print (M3 plan Task 7.4); it waits for its
   * next plate clear, or for the next tick when nothing reached the printer.
   */
  | 'start_failed'
  | 'better_plate_available'
  /**
   * The plate depends on until when a person on site stays, and the farm waits for their answer
   * (shift-end spec 5.1).
   */
  | 'awaits_shift_end';

/**
 * Why a start needs a person: a print block that does not start by itself, a slot whose filament
 * profile has no links yet, a plate with a filament change at a pause, where someone has to be
 * there (M2b spec 6.1), or a spool to change before the start (scheduler spec 17.6).
 */
export type ConfirmationReason = 'block' | 'filament_unmapped' | 'pause_change' | 'spool_first';

/** A ready printer waits, for one reason. */
export interface WaitDecision {
  printerId: string;
  kind: 'wait';
  reason: WaitReason;
  /** The blocked stretch for `print_block`. */
  stretch?: BlockedStretch;
  /** The bed was pre-heating for a reserved plate; the pre-heat stops and the plate goes back. */
  cancelsPreheat?: boolean;
  /** Plates that matched but would print too far into the stretch. */
  skipped?: SkippedPlate[];
  /** Free text, such as a guard's veto (H32). */
  text?: string;
  /** For `awaits_shift_end`: whose answer, and until when the farm waits for it. */
  awaits?: { userId: string; until: Date };
}

/** A printer with nothing to print, or a forced one, measures its bed (scheduler spec 2.2, bed level 6.2). */
export interface MeasureDecision {
  printerId: string;
  kind: 'measure';
  at: Date;
  endsAt: Date;
  reason: 'nothing_to_print' | 'forced';
}

/** One output per ready printer (scheduler spec 2.2). */
export type Decision = StartDecision | WaitDecision | MeasureDecision;
