/**
 * The scheduler's input (scheduler spec section 2): the snapshot of the farm that the visit forecast,
 * the shift-end question, the spool runout and the start path read. Instants are `Date`s and durations are seconds ending in `S`, as elsewhere in core. M2 builds
 * the input from its entities; the types it must provide are marked "From M2".
 */

import type { PrintBlock } from '../blocks/model.ts';
import type { ActionVia } from '../farm-action.ts';
import type { PowerHold, PowerSource } from '../power.ts';
import type { Presence } from '../presence/model.ts';
import type { SlotFeed } from '../printing/gcode-read.ts';
import type { RunOverrides, RunSlot } from '../printing/run.ts';
import type { AllocationLine } from '../production/order-book.ts';
import type { Spool } from '../spools.ts';
import type { VisitValues } from '../visit.ts';
import type { EngineValues } from '../visits/model.ts';

/** The farm setting `schedulerMode` (rethink spec 11.4): `off` alone until a scheduler returns. */
export type SchedulerMode = 'off';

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

export type { VisitValues };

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
  /** A plate starts before a block only if it ends this margin before the block's start plus its overrun. */
  blockMargin: { share: number; minS: number };
  /** The weight of a full spool when Spoolman does not know it (H18). */
  fullSpoolG: number;
}
