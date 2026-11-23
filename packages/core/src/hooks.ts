import {
  AsyncParallelHook,
  AsyncSeriesBailHook,
  AsyncSeriesWaterfallHook,
  SyncWaterfallHook,
} from 'tapable';
import type { Capability } from './adapter.ts';
import type { BedMeasurementKind } from './bed-level.ts';
import type { Camera } from './camera.ts';
import type { ActionVia, FarmAction } from './farm-action.ts';
import type { OpenWarning } from './health.ts';
import type { ClearingHold } from './hold.ts';
import type { CloseReason } from './notification-closing.ts';
import type { Shelf } from './notification-route.ts';
import type { OnMyWay, OnMyWayEnd } from './on-my-way.ts';
import type { PresenceChange } from './presence/model.ts';
import type {
  ControlVia,
  NeedsCheckReason,
  PauseCause,
  PrinterMode,
  PrinterSnapshot,
  TechnicalState,
} from './printer.ts';
import type { ClearOutcome } from './printing/outcome.ts';
import type { ServiceAction } from './printing/service-files.ts';
import type { SchedulerMode } from './scheduler/loop.ts';
import type { Decision, Option, SchedulerInput } from './scheduler/model.ts';
import type { CameraAccess } from './settings.ts';
import type { SpoolChangeCause } from './spool-history.ts';
import type { Spool } from './spools.ts';

/** The cell a printer stands in (spec 3.1a); `row` and `column` count from 0. */
export interface PrinterPlace {
  id: string;
  /** The place's name, so a client can show it without another request. */
  name: string;
  row: number;
  column: number;
}

/** The location a printer is in (spec 3.1, 5.1.7), with its name so a client need not ask for it. */
export interface PrinterLocation {
  id: string;
  name: string;
}

/**
 * The power source a printer draws from while it heats and what that costs (spec 4.4, scheduler spec
 * 7), with the source's name so a client need not ask for it. A printer without one has no limit.
 */
export interface PrinterPower {
  sourceId: string;
  sourceName: string;
  /** Units of the source's capacity the printer holds while it heats. */
  cost: number;
  /** Where the source is set: on the printer itself, on its place or on its location. */
  from: 'printer' | 'place' | 'location';
}

/** Who is on the way to one location after a change (spec 4.8.6a). */
export interface OnMyWayChange {
  locationId: string;
  /** The answer in force there now, or null when nobody is on the way. */
  onMyWay: OnMyWay | null;
  /**
   * The answer this change ended, why and whose it was (notifications plan R27): `replaced` when
   * someone else answered, so a listener tells a takeover from a cancel. Null when none ended.
   */
  ended: { reason: OnMyWayEnd; userId: string | null } | null;
}

/** A power source that came, went or changed its capacity (spec 4.4); a plan that counted on it is stale. */
export interface PowerChange {
  sourceId: string;
}

/** Presence at one location changed (scheduler spec 4.1, 4.2). */
export interface PresenceChanged {
  locationId: string;
  /** The announced change that caused it, or null for a schedule, hours or exception write. */
  change: PresenceChange | null;
}

/**
 * What a printer looks like (spec 3.2c): a picture served by the manager under its id, either the
 * printer's own photo or, when `inherited`, its model's picture.
 */
export interface PrinterPhoto {
  id: string;
  inherited: boolean;
}

/** The newest bed measurement of one kind, as a printer's view shows it. */
export interface BedSummary {
  /** When the measurement started. */
  at: Date;
  /** The highest probed point minus the lowest, in millimetres. */
  deviationMm: number;
  /** The limit it was judged against when it was taken, in millimetres. */
  limitMm: number;
}

/** Whether a printer can take part in the bed level check (bed level spec 10.1). */
export type BedLevelAvailability = 'available' | 'no_bed_mesh' | 'no_probe' | 'unknown';

/** What the bed level check says about one printer. */
export interface BedLevelView {
  /** Whether the check is on for this printer. */
  enabled: boolean;
  /** `unknown` until the printer's capabilities are known. */
  availability: BedLevelAvailability;
  /** The limit for a controlled measurement that applies to the printer, in millimetres. */
  limitMm: number;
  /** The limit for a quick mesh from a print that applies to the printer, in millimetres. */
  quickLimitMm: number;
  /** The newest finished measurement of each kind; null for none yet. */
  latest: { quick: BedSummary | null; controlled: BedSummary | null };
}

/**
 * "Spool replaced?" asked about a printer whose print resumed after a runout (main design 4.5.16):
 * since when, and the spool that ran out (null for a filament entered by hand).
 */
export interface SpoolQuestion {
  since: Date;
  spoolId: string | null;
}

/** The period a spool may run out in, while a print runs (main design 4.5.14). */
export interface SpoolRunoutView {
  from: Date;
  to: Date;
  /** The end of the period is the end of the print: the spool may also last. */
  untilEnd: boolean;
  /** The tool whose spool runs out, from 0; null for a plate of one filament. */
  tool: number | null;
}

/** A person's command that waits for Klipper; see `PrinterView.queuedAction`. */
export interface QueuedAction {
  action: 'pause' | 'cancel';
  since: Date;
}

/** Everything a client needs to show one printer. Contains no secrets. */
export interface PrinterView {
  id: string;
  name: string;
  tags: string[];
  place: PrinterPlace | null;
  /** The location of the printer's place; the default location for a printer without a place. */
  location: PrinterLocation;
  /** The printer's power source and start cost; null without a source, which means no limit. */
  power: PrinterPower | null;
  /** The printer's profile (spec 3.2b), or null for none. */
  profileId: string | null;
  photo: PrinterPhoto | null;
  /**
   * Temperature series, by their id in the temperature history, that the printer page leaves off
   * its chart. Shared by everyone who looks at the printer.
   */
  hiddenTemperatureSeries: string[];
  /**
   * Cameras, by name, that the printer page leaves out, for everyone. A camera the printer adds
   * later is shown until someone hides it.
   */
  hiddenCameras: string[];
  /** The printer whose `gcodes` folder this one shares; null for a folder of its own. */
  filesFromPrinterId: string | null;
  mode: PrinterMode;
  needsCheck: { reason: NeedsCheckReason } | null;
  state: TechnicalState;
  snapshot: PrinterSnapshot;
  capabilities: Capability[];
  /** The printer's cameras as it lists them, disabled ones included (spec 4.9). */
  cameras: Camera[];
  /** How a browser loads the cameras' pictures: through the server or from the printer (spec 4.9.6). */
  cameraAccess: CameraAccess;
  remainingS: number | null;
  /**
   * When the current print should end by the server's clock, or null without an estimate. Unlike
   * `remainingS` it stays right while a client shows an old view, such as during a dropped stream.
   */
  endsAt: Date | null;
  /**
   * The print's whole time from the finished prints of the run's plate version, in seconds, when
   * `remainingS` and `endsAt` count with it in place of the slicer's estimate (spec 4.2.4); null or
   * missing when they count with the slicer's, or there is no end.
   */
  historyTotalS?: number | null;
  /**
   * When the loaded spool may run out during the print (main design 4.5.14), by the server's clock
   * like `endsAt`; null or missing when it lasts, is unknown or nothing prints.
   */
  spoolRunout?: SpoolRunoutView | null;
  /**
   * "Spool replaced?" while the farm waits for an answer (main design 4.5.16); null or missing when
   * nothing is asked.
   */
  spoolQuestion?: SpoolQuestion | null;
  /**
   * When the printer began to wait for a person (a check, a plate to clear or a pause), or null when
   * it does not wait. Kept in memory, except for a pause, which counts from when it began (spec
   * 4.8.7); any other wait counts from when the manager started after a restart.
   */
  waitingSince: Date | null;
  /**
   * A person's pause or cancel that Klipper has not answered after a few seconds, with when it was
   * sent: it waits behind the command Klipper runs, such as a bed mesh, and goes when that ends
   * (F188). The emergency stop and a firmware restart still go at once. Null or missing when nothing
   * waits.
   */
  queuedAction?: QueuedAction | null;
  /**
   * Who switched the printer to manual by acting on it from the farm, how and when (printer control
   * spec 3.2); null or missing while it is not in manual that way.
   */
  manualBy?: { name: string | null; via: ControlVia; action: string; since: Date } | null;
  /**
   * Why the print is paused, as far as the farm knows: the cause the readings showed during this
   * pause, even after they stopped showing it (spec 4.8.7), or `filament_change` for a pause the
   * print makes to load another filament (M2b spec 6.1). Null while the print is not paused or
   * nothing is known; missing reads as null.
   */
  pauseCause?: PauseCause | 'filament_change' | null;
  /**
   * When the plate of a finished print is cool enough to clear (spec 4.1.8): the end of the print
   * plus the printer's cooling time (`coolingS`). The printer cools while this is in the future; its state stays
   * `awaiting_clear`. Null without a cooling time, when no plate waits, while a check is latched (a
   * person should look now) and when the end of the print is unknown. Like `endsAt` it is a time by
   * the server's clock, so it stays right in an old view.
   */
  coolingUntil: Date | null;
  /**
   * How long a plate of this printer cools after a print ends, in seconds; 0 for none. The printer's
   * own `coolingMin`, else its model's, else the farm's (spec 4.1.8).
   */
  coolingS: number;
  /** Trouble the printer reports about itself that has not cleared yet, oldest first (spec 4.12). */
  warnings: OpenWarning[];
  /** The bed level check for this printer (bed level spec 3 and 10.1). */
  bedLevel: BedLevelView;
  /**
   * The filament loaded (scheduler spec 8.1): the active Spoolman spool, or a filament a person
   * entered by hand (I18), which wins; null when neither is known.
   */
  spool: Spool | null;
}

export type NotificationKind =
  | 'print_finished'
  | 'print_failed'
  | 'print_cancelled'
  /** A print paused (spec 4.8.7); `reason` is its cause, such as `runout`, when known. */
  | 'print_paused'
  /**
   * A print paused at a filament change (M2b spec 6.1); it replaces `print_paused`, and `reason` says
   * what to load, as "Cat PLA Pink (ears)".
   */
  | 'filament_change_needed'
  | 'needs_check'
  | 'printer_offline'
  | 'printer_online'
  | 'printer_warning'
  /** A printer database stopped answering an import because of its rate limit (spec 4.12.5). */
  | 'catalog_rate_limited'
  | 'clearing_hold_set'
  | 'clearing_hold_changed'
  | 'clearing_hold_ended'
  /** A print block was set, changed or lifted (scheduler spec 5.8); about the farm, not a printer. */
  | 'print_block_set'
  | 'print_block_changed'
  | 'print_block_lifted'
  /** An order's forecast misses its deadline (scheduler spec 6.8). */
  | 'deadline_at_risk'
  /** An uploaded file needs a person to confirm it (M2b spec 2.4); about the farm, not a printer. */
  | 'upload_waiting'
  /**
   * A one-off file was left to the farm to print (plain printing 4.5): it waits for a person who
   * starts prints to pick a printer. About the farm, not a printer.
   */
  | 'one_off_waiting'
  /** A plate version was made from a re-sliced file without a person (M2b spec 2.4). */
  | 'plate_version_added'
  /** A print started by hand was refused, timed out or is unclear (M2b spec 9). */
  | 'print_start_failed'
  /** Printers of a distribution did not get the file (M2b spec 9); about the farm, not a printer. */
  | 'distribution_failed'
  /** A run is settled but its rejected parts are not counted yet (M2c); `reason` is empty. */
  | 'run_needs_details'
  /**
   * A repeat of the last print did not start (M2c spec 6). `reason` lists why as codes joined by
   * commas, such as `needs_check,may_run_short`: a start refusal, `needs_check`, `not_cleared`,
   * `print_blocked`, `spool_unknown`, `several_tools`, a spool warning (`not_linked`,
   * `colour_refused`, `may_run_short`), `no_version` or `start_failed`.
   */
  | 'repeat_not_started'
  /**
   * A print resumed after a runout and the farm cannot tell whether the spool was replaced: "Spool
   * replaced?" (spec 4.5.16). `reason` is the id of the spool that ran out, null for a filament
   * entered by hand.
   */
  | 'spool_replaced_question'
  /**
   * A printer the farm switched to manual because a person acted on it has sat without a job and
   * without another action for `manualReminderMin` (printer control spec 3.4): "Tiger is still in
   * manual since 14:10. Return it to auto?". `reason` is when the switch happened, as an ISO time.
   * It goes to the person who switched it; a switch from a kiosk goes to everyone the printer's
   * notifications reach.
   */
  | 'manual_left'
  /**
   * Someone switched the scheduler's mode (scheduler switch spec 7.3); about the farm. `reason` is
   * the mode after the change (`off`, `shadow` or `on`) and `hold.by` who switched it.
   */
  | 'scheduler_mode_changed'
  /**
   * Everyone on site said "Not going" to a visit's call (notifications plan R11); about the farm.
   * `reason` names the visit's printers, joined by commas.
   */
  | 'visit_declined';

/**
 * What a notification about the clearing hold (spec 4.2.15) or a print block says: who and why. A
 * print block's notice has no end, since a weekly block has many.
 */
export interface HoldNotice {
  /**
   * Who set, changed or ended the hold, or set, changed or lifted the block; null when a hold ran
   * out at its end time.
   */
  by: string | null;
  note: string;
  endsAt: Date | null;
}

/** What a notification about a bed that is out of level says. */
export interface BedNotice {
  /** Which kind of measurement found it; the two are judged against different limits. */
  kind: BedMeasurementKind;
  /** How far the bed deviates, in millimetres. */
  deviationMm: number;
  /** The limit it was judged against, in millimetres. */
  limitMm: number;
}

/** How far a file got on its way to a printer. */
export interface UploadProgress {
  sentBytes: number;
  totalBytes: number;
}

/** What a notification about an uploaded file says (M2b spec 9). */
export interface UploadNotice {
  /** The upload that waits for a person; null for a version that was made by itself. */
  uploadId: string | null;
  fileName: string;
  /** The plate it belongs to; null for a file that would make a new plate. */
  plateId: string | null;
  plateName: string | null;
  /** The version it became, for `plate_version_added`; null otherwise. */
  versionNumber: number | null;
  /** The slicer that wrote it, such as OrcaSlicer; null when the file does not say. */
  slicer: string | null;
  /** Why it waits (`new_plate`, `profile_mismatch` and so on); empty for a version. */
  reasons: string[];
  /** The printer the file names and the one it came through, when they disagree. */
  mismatch: { slicedFor: string; sentThrough: string } | null;
  /** Whether the slicer asked to print it, so the notification links to the start. */
  printRequested: boolean;
}

export interface FarmNotification {
  id: string;
  kind: NotificationKind;
  /**
   * The printer it is about; null for one about the farm, such as `catalog_rate_limited` or a
   * clearing hold.
   */
  printerId: string | null;
  /** Empty for a notification about the farm. */
  printerName: string;
  /**
   * Why: for `needs_check` the reason for the check, for `printer_warning` the condition; for
   * `catalog_rate_limited`, `token` when the refused requests carried a token and `anonymous` when
   * not; for the `print_block_*` kinds the block's note; for `print_paused` the cause of the pause,
   * such as `runout`, when known; for `filament_change_needed` what to load; null for every other
   * kind.
   */
  reason: string | null;
  /**
   * What the line adds: Klipper's own words for a failure, a cancel or a check its stop caused, such
   * as "Lost communication with MCU 'mcu'" (notifications plan R14), or the nozzle's temperature in
   * °C for a long pause with a hot nozzle; missing or null otherwise.
   */
  detail?: string | null;
  /**
   * The hold, for the `clearing_hold_*` kinds, and who changed the block and its note, for the
   * `print_block_*` kinds; null for every other kind and for a block notification raised before
   * it was kept.
   */
  hold: HoldNotice | null;
  /** The bed numbers, for a `printer_warning` about a bed out of level; null for every other kind. */
  bed: BedNotice | null;
  /**
   * The file, for `upload_waiting`, `one_off_waiting`, `plate_version_added` and
   * `distribution_failed`; missing or null for every other kind.
   */
  upload?: UploadNotice | null;
  /**
   * The print block, for the `print_block_*` kinds, so the set and changed ones close once it ends;
   * null for every other kind and for a block notification stored before it was kept.
   */
  blockId: string | null;
  /**
   * The people it is for (H10): the centre, its badge, the event stream and the bots show it only to
   * them. Null means everyone, as for every notification before recipients existed.
   */
  recipientIds: string[] | null;
  /** Whether the group chats get it too: every group chat whose binding covers its subject. */
  toGroupChats: boolean;
  /**
   * Whether the bots send it to private chats: each recipient's own linked chat. False keeps it to the
   * app and the group chats, for news only the people who look after printers need (spec 4.8.8).
   */
  toPrivateChats: boolean;
  /**
   * The people whose private chats get it, out of those it is for: the people on shift at the
   * printer's location when it was created (spec 4.8.9). Missing or null means all of them, as for a
   * notification about the farm or one that names its people.
   */
  privateChatIds?: string[] | null;
  createdAt: Date;
  /**
   * When the state it describes ended and it closed by itself (notification cleanup spec 1.2); null
   * while it is open. A closed notification is unread for nobody and never opens again.
   */
  closedAt: Date | null;
  /** Why it closed; null while it is open. */
  closedReason: CloseReason | null;
  /**
   * Where channels tell it (notifications design section 4): at once (`now`), with the next visit
   * (`visit`), to the dispatchers (`dispatcher`) or in the app only (`log`). Missing on one built
   * before routes existed, which channels treat as `now`.
   */
  shelf?: Shelf;
  /**
   * True for a `now` notification raised while nobody was on site, which waits for the first call
   * of the next shift instead of waking people (plan R6); missing or false otherwise.
   */
  held?: boolean;
  /**
   * When channels may send it; one that closes before is never sent (plan R17). Missing or null
   * means at once.
   */
  deliverAt?: Date | null;
}

/**
 * A `now` notification still open after `NOW_REPEAT_S` with someone on site: channels send it once
 * more to `privateChatIds` (plan R17).
 */
export interface NotificationRepeat {
  notification: FarmNotification;
  /** The people on site now, whose private chats get it again. */
  privateChatIds: string[];
}

/** A printer that left the farm: it was deleted, so clients drop it. */
export interface RemovedPrinter {
  id: string;
}

export interface GuardContext {
  printer: PrinterView;
}

export type GuardVerdict = { allow: false; reason: string };

/** A pause that waits for a filament change, and what to load, as a notification says it. */
export interface PauseChangeNotice {
  load: string;
}

/**
 * The plates each printer may consider in one decision run, by printer id: plate ids of the
 * scheduler's input (scheduler H7). A printer the record leaves out may consider every plate.
 */
export type CandidatePlates = Record<string, string[]>;

/** What a tap of `filterCandidates` may read besides the plates. */
export interface CandidateFilterContext {
  /** The input of the decision run, before any filtering. Read it; never change it. */
  input: Readonly<SchedulerInput>;
}

/** What a tap of `rankCandidates` may read besides the options. */
export interface CandidateRankContext {
  /** The printer whose options these are. */
  printerId: string;
  /**
   * The input the engine decides on. For a forecast it may be the decision run's input moved to a
   * later time. Read it; never change it.
   */
  input: Readonly<SchedulerInput>;
}

/** One decision run of the scheduler's loop is done (scheduler spec 3.3). */
export interface SchedulerDecided {
  /** The mode the run took; `off` when the scheduler was switched off and its decisions went. */
  mode: SchedulerMode;
  /** The time the run decided for. */
  decidedAt: Date;
  /** One decision per printer the engine decided for, in no particular order; empty when off. */
  decisions: Decision[];
}

/** Extension points of the core (spec 5.1.4). Events are parallel; guards run in order and the first veto wins. */
export interface FarmHooks {
  printerUpdated: AsyncParallelHook<[PrinterView]>;
  /** A printer the farm ran is gone from storage; no `printerUpdated` follows for it. */
  printerRemoved: AsyncParallelHook<[RemovedPrinter]>;
  notification: AsyncParallelHook<[FarmNotification]>;
  /** A notification closed because its state ended; it carries `closedAt` and `closedReason`. */
  notificationClosed: AsyncParallelHook<[FarmNotification]>;
  /** A `now` notification is sent once more (plan R17). */
  notificationRepeat: AsyncParallelHook<[NotificationRepeat]>;
  /** The clearing hold was set, changed or ended; carries the hold now in force, or null. */
  holdChanged: AsyncParallelHook<[ClearingHold | null]>;
  /** A print block was set, changed or lifted; carries its id. The blocks in force are read afresh. */
  blockChanged: AsyncParallelHook<[{ blockId: string }]>;
  /**
   * Someone said they are on their way to a location, or stopped being on it; carries the location
   * and who is on the way there now, or null.
   */
  onMyWayChanged: AsyncParallelHook<[OnMyWayChange]>;
  /**
   * A power source was added or removed, or its capacity changed; carries the source. A change of
   * name raises nothing.
   */
  powerChanged: AsyncParallelHook<[PowerChange]>;
  /** Units of a power source became free (scheduler spec 3.1 `power_freed`); carries the source. */
  powerFreed: AsyncParallelHook<[PowerChange]>;
  /** Someone replaced the spool on a printer (spec 4.5.5); the plan that ran it out is stale. */
  spoolReplaced: AsyncParallelHook<[{ printerId: string }]>;
  /**
   * A print paused for a runout prints on (spec 4.5.16): someone loaded filament and resumed it.
   * `pausedSince` is when the pause began.
   */
  runoutResumed: AsyncParallelHook<[{ printerId: string; pausedSince: Date }]>;
  /**
   * The spool history recorded that these Spoolman spools left a tool of the printer (spec 4.5.13),
   * for `cause` at `at`. A spool may still sit on another tool or printer.
   */
  spoolsUnloaded: AsyncParallelHook<[SpoolsUnloaded]>;
  /**
   * A schedule, the staffed hours, an exception or an announced change was written at a location;
   * carries the location and, for an announced change, the change.
   */
  presenceChanged: AsyncParallelHook<[PresenceChanged]>;
  beforeStart: AsyncSeriesBailHook<[GuardContext], GuardVerdict | undefined>;
  /** Asked when a print goes into pause: an answer says it waits for a filament change (M2b 6.1). */
  pauseChange: AsyncSeriesBailHook<[GuardContext], PauseChangeNotice | undefined>;
  /**
   * A light's mode, its known state or its health changed (camera light spec, section 10). Carries
   * the light and the printers it serves; clients read the light again.
   */
  lightChanged: AsyncParallelHook<[LightChange]>;
  /**
   * The farm's Spoolman was added, changed or removed (M2a plan R2a); every printer was checked
   * against it again before this runs.
   */
  spoolmanChanged: AsyncParallelHook<[SpoolmanChange]>;
  /**
   * An order or its batches changed: created, changed, paused, resumed, cancelled, a batch opened,
   * completed, reopened or closed, or a batch took or released stock (M2a spec 6, plan R26). The
   * scheduler's loop listens for it.
   */
  orderChanged: AsyncParallelHook<[{ orderId: string }]>;
  /**
   * A queue changed: created, renamed, given another parts order or customer, moved in the priority
   * order, removed, or the printers that serve it changed (M2c spec 3.4). Clients read the queues again.
   */
  queueChanged: AsyncParallelHook<[{ queueId: string }]>;
  /** Stock of a part changed: a lot of it was made, moved or corrected (M2a spec 6). */
  stockChanged: AsyncParallelHook<[{ partId: string }]>;
  /**
   * People cleared the plates of these printers, which were not cleared before, each with what
   * they said of its parts and, when the person saw one, the run waiting on it (`runId`, M2c R3);
   * `by` is the account that did it, null when it is not known, and `via` where it came from. A
   * print started from the printer on a plate that waited raises it too, with `good`, no account
   * and `printer`. Runs that ended settle on it (M2b R13, M2c spec 9.2).
   */
  plateCleared: AsyncParallelHook<
    [
      {
        printers: Array<{ id: string; outcome: ClearOutcome; runId?: string }>;
        by: string | null;
        via: ActionVia;
      },
    ]
  >;
  /**
   * An action was recorded with the person and the channel it came from (notifications plan R3):
   * a plate that waited cleared, a check confirmed, a spool replaced. It is raised once the
   * printers are published.
   */
  actionRecorded: AsyncParallelHook<[FarmAction]>;
  /**
   * A printer reported a service action: a service file started printing or a macro said so on the
   * console (M2c ruling R9, R10). `by` is the account behind it, null when it is not known.
   */
  serviceAction: AsyncParallelHook<
    [{ printerId: string; action: ServiceAction; by: string | null }]
  >;
  /**
   * A printer's macro `PB_START_CONFIRM` said on the console that someone there confirms the start
   * that waits on it (M3 plan Task 7.6). Nobody is signed in at a printer.
   */
  startConfirmedAtPrinter: AsyncParallelHook<[{ printerId: string }]>;
  /**
   * A printer's probe touched the bed at `x`, `y` (mm), as its console said (bed screws 1.4). Raised
   * for every touch, whatever command probes.
   */
  printerProbed: AsyncParallelHook<[{ printerId: string; x: number; y: number }]>;
  /** A print that nobody started from the manager was recognised and given a run (M2c). */
  externalPrintAdopted: AsyncParallelHook<[{ runId: string; printerId: string }]>;
  /**
   * A print run changed its state or its spools (M2b spec 10); carries its id and printer, and how far
   * its file got while it uploads.
   */
  runChanged: AsyncParallelHook<
    [{ runId: string; printerId: string | null; upload?: UploadProgress }]
  >;
  /** A print said on the printer's console which plate version it is (M2b spec 4.4). */
  printAnnounced: AsyncParallelHook<[{ printerId: string; versionId: string }]>;
  /** The number of uploads that wait for a person changed (M2b spec 10). */
  uploadChanged: AsyncParallelHook<[{ waiting: number }]>;
  /** An import from a printer got further or ended; clients read the list again. */
  importChanged: AsyncParallelHook<[{ importId: string }]>;
  /**
   * A distribution of a plate moved on. With `upload` it only reports how far a file got on its way
   * through that printer, as often as the bytes go.
   */
  distributionChanged: AsyncParallelHook<
    [{ plateId: string; printerId?: string; upload?: UploadProgress }]
  >;
  /** A repack of the stored files started, got further or ended. */
  fileRepackChanged: AsyncParallelHook<[{ status: RepackStatus }]>;
  /**
   * Which plates each printer may consider (scheduler H7). Asked once for every decision run of the
   * scheduler, while its input is gathered; the engine then decides on the plain result. Taps run
   * one after another: each gets the plates the taps before it left, by printer id, and answers them
   * with fewer or the same. A plate a tap adds is ignored, and `undefined` keeps the plates as they
   * are. A tap that throws, takes longer than five seconds or answers anything else is skipped and
   * reported; the run goes on with the plates from before it. This is not a safety check: a print
   * that must never start needs a `beforeStart` guard.
   */
  filterCandidates: AsyncSeriesWaterfallHook<[CandidatePlates, CandidateFilterContext]>;
  /**
   * Reorders a printer's options before the engine applies its rule of what to start (scheduler
   * spec 3.4, between steps 3 and 4): the rule weighs them from the first. Called inside the engine
   * for every ready printer of a decision run and for every busy printer's likely next plate, so a
   * tap must be quick and synchronous. Each tap gets the options in the order the taps before it left and answers the same
   * options in another order, told apart by `plateId`; `undefined` keeps the order. What a tap
   * changes in an option is ignored. A tap that throws or answers anything but a reordering of the
   * same options is skipped and reported.
   */
  rankCandidates: SyncWaterfallHook<[Option[], CandidateRankContext]>;
  /**
   * A decision run of the scheduler's loop ended (scheduler spec 3.3); carries its mode and the
   * decisions, also when the scheduler was switched off and they went. The loop does not wait for
   * listeners, and each call carries its own copy of the decisions.
   */
  schedulerDecided: AsyncParallelHook<[SchedulerDecided]>;
}

/** How the stored files stand against the storage settings, and how the last repack went. */
export interface RepackStatus {
  state: 'idle' | 'running' | 'cancelling';
  /** The files out of line with the settings; `neededBytes` is what unpacking them adds. */
  pending: { files: number; bytes: number; neededBytes: number };
  /** The run under way or the last one since the server started. */
  run: {
    doneFiles: number;
    totalFiles: number;
    /** Plain bytes of the files handled so far, failed ones included. */
    doneBytes: number;
    totalBytes: number;
    failedFiles: number;
    /** Null until the first file is done, and once the run is over. */
    etaSeconds: number | null;
    /** Null while the run lasts. */
    stopped: 'finished' | 'cancelled' | 'storage_full' | null;
  } | null;
}

/** Spools the spool history took off one printer's tools at once. */
export interface SpoolsUnloaded {
  printerId: string;
  /** Spoolman's ids of the spools, each once. */
  spoolIds: string[];
  cause: SpoolChangeCause;
  at: Date;
}

/** What the farm's Spoolman is after a change: `configured` is false once it was removed. */
export interface SpoolmanChange {
  configured: boolean;
}

/** Which light changed, and which printers it serves. */
export interface LightChange {
  lightId: string;
  printerIds: string[];
}

export function createFarmHooks(): FarmHooks {
  return {
    printerUpdated: new AsyncParallelHook(['printer']),
    printerRemoved: new AsyncParallelHook(['printer']),
    notification: new AsyncParallelHook(['notification']),
    notificationClosed: new AsyncParallelHook(['notification']),
    notificationRepeat: new AsyncParallelHook(['repeat']),
    holdChanged: new AsyncParallelHook(['hold']),
    blockChanged: new AsyncParallelHook(['change']),
    onMyWayChanged: new AsyncParallelHook(['change']),
    powerChanged: new AsyncParallelHook(['change']),
    powerFreed: new AsyncParallelHook(['change']),
    spoolReplaced: new AsyncParallelHook(['change']),
    runoutResumed: new AsyncParallelHook(['change']),
    spoolsUnloaded: new AsyncParallelHook(['change']),
    presenceChanged: new AsyncParallelHook(['change']),
    beforeStart: new AsyncSeriesBailHook(['context']),
    pauseChange: new AsyncSeriesBailHook(['context']),
    lightChanged: new AsyncParallelHook(['change']),
    spoolmanChanged: new AsyncParallelHook(['change']),
    orderChanged: new AsyncParallelHook(['change']),
    queueChanged: new AsyncParallelHook(['change']),
    stockChanged: new AsyncParallelHook(['change']),
    plateCleared: new AsyncParallelHook(['change']),
    actionRecorded: new AsyncParallelHook(['action']),
    serviceAction: new AsyncParallelHook(['change']),
    startConfirmedAtPrinter: new AsyncParallelHook(['change']),
    printerProbed: new AsyncParallelHook(['touch']),
    externalPrintAdopted: new AsyncParallelHook(['change']),
    runChanged: new AsyncParallelHook(['change']),
    printAnnounced: new AsyncParallelHook(['announcement']),
    uploadChanged: new AsyncParallelHook(['change']),
    distributionChanged: new AsyncParallelHook(['change']),
    importChanged: new AsyncParallelHook(['change']),
    fileRepackChanged: new AsyncParallelHook(['change']),
    filterCandidates: new AsyncSeriesWaterfallHook(['plates', 'context']),
    rankCandidates: new SyncWaterfallHook(['options', 'context']),
    schedulerDecided: new AsyncParallelHook(['decided']),
  };
}

interface TapLike {
  name: string;
  type: 'sync' | 'async' | 'promise';
  fn: (...args: unknown[]) => unknown;
}

function invokeTap(tap: TapLike, args: unknown[]): Promise<unknown> {
  if (tap.type === 'promise') {
    return Promise.resolve().then(() => tap.fn(...args));
  }
  if (tap.type === 'async') {
    return new Promise((resolve, reject) => {
      tap.fn(...args, (error: unknown, result: unknown) =>
        error ? reject(error) : resolve(result),
      );
    });
  }
  return Promise.resolve().then(() => tap.fn(...args));
}

function tapsOf(hook: { taps: unknown }): TapLike[] {
  return hook.taps as TapLike[];
}

/** How long an event listener may take before the caller stops waiting for it. */
export const DEFAULT_LISTENER_TIMEOUT_MS = 5000;

/**
 * Calls every tap of an event hook on its own, so a broken or hung extension cannot stop the others or
 * the caller (spec 5.1.5). Errors and timeouts go to `onError` with the tap's name. A listener that
 * times out keeps running in the background; only the wait for it ends.
 */
export async function callSafely<T>(
  hook: AsyncParallelHook<[T]>,
  value: T,
  onError: (error: unknown, tapName: string) => void,
  timeoutMs: number = DEFAULT_LISTENER_TIMEOUT_MS,
): Promise<void> {
  await Promise.all(
    tapsOf(hook).map(async (tap) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Hook listener timed out after ${timeoutMs} ms`)),
          timeoutMs,
        );
      });
      try {
        await Promise.race([invokeTap(tap, [value]), timeout]);
      } catch (error: unknown) {
        onError(error, tap.name);
      } finally {
        clearTimeout(timer);
      }
    }),
  );
}

/**
 * Runs guards one by one with a timeout each. A guard that times out or throws blocks or allows the
 * action according to `onTimeout`, so a dead extension can neither silently disable a safety check
 * nor stop the farm (spec 5.1.5).
 */
export async function runGuards(
  hook: AsyncSeriesBailHook<[GuardContext], GuardVerdict | undefined>,
  context: GuardContext,
  options: { timeoutMs: number; onTimeout: 'block' | 'allow' },
): Promise<{ allowed: boolean; reason: string | null }> {
  for (const tap of tapsOf(hook)) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), options.timeoutMs);
    });
    let outcome: unknown;
    try {
      outcome = await Promise.race([invokeTap(tap, [context]), timeout]);
    } catch {
      outcome = 'error';
    } finally {
      clearTimeout(timer);
    }
    if (outcome === 'timeout' || outcome === 'error') {
      if (options.onTimeout === 'block')
        return { allowed: false, reason: `${outcome}:${tap.name}` };
      continue;
    }
    const verdict = outcome as GuardVerdict | undefined;
    if (verdict !== undefined && verdict.allow === false) {
      return { allowed: false, reason: verdict.reason };
    }
  }
  return { allowed: true, reason: null };
}

/** A promise that rejects after `timeoutMs`, and a way to stop its timer. */
function deadline(timeoutMs: number): { promise: Promise<never>; clear: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const promise = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`Hook tap timed out after ${timeoutMs} ms`)),
      timeoutMs,
    );
  });
  return { promise, clear: () => clearTimeout(timer) };
}

/** A copy a tap may change without changing what the caller falls back to. */
function copyOf(plates: CandidatePlates): CandidatePlates {
  return Object.fromEntries(
    Object.entries(plates).map(([printerId, ids]) => [printerId, [...ids]]),
  );
}

/**
 * A tap's answer as the plates it leaves: for every printer of `before`, those of its plates the
 * answer keeps. Null when the answer is not plates for every one of those printers.
 */
function narrowed(before: CandidatePlates, answer: unknown): CandidatePlates | null {
  if (answer === undefined) return before;
  if (typeof answer !== 'object' || answer === null || Array.isArray(answer)) return null;
  const result: CandidatePlates = {};
  for (const [printerId, ids] of Object.entries(before)) {
    const given: unknown = Object.hasOwn(answer, printerId)
      ? (answer as Record<string, unknown>)[printerId]
      : undefined;
    if (!Array.isArray(given) || !given.every((id) => typeof id === 'string')) return null;
    const kept = new Set<string>(given);
    result[printerId] = ids.filter((id) => kept.has(id));
  }
  return result;
}

/**
 * Runs the taps of `filterCandidates` one after another, each with a timeout (spec 5.1.5). A tap
 * that throws, times out or answers anything but plates for every printer it was given is reported
 * to `onError` with its name and skipped: the next tap gets the plates from before it. A tap can
 * only take plates away.
 */
export async function filterSafely(
  hook: AsyncSeriesWaterfallHook<[CandidatePlates, CandidateFilterContext]>,
  plates: CandidatePlates,
  context: CandidateFilterContext,
  onError: (error: unknown, tapName: string) => void,
  timeoutMs: number = DEFAULT_LISTENER_TIMEOUT_MS,
): Promise<CandidatePlates> {
  let current = plates;
  for (const tap of tapsOf(hook)) {
    const timeout = deadline(timeoutMs);
    try {
      const answer = await Promise.race([
        invokeTap(tap, [copyOf(current), context]),
        timeout.promise,
      ]);
      const next = narrowed(current, answer);
      if (next === null) {
        onError(new Error('A filterCandidates tap answered something other than plates'), tap.name);
        continue;
      }
      current = next;
    } catch (error: unknown) {
      onError(error, tap.name);
    } finally {
      timeout.clear();
    }
  }
  return current;
}

/**
 * A tap's answer as `before` in its order, with the caller's own objects. Null when it is not the
 * same options, each once, told apart by `plateId`.
 */
function reordered(before: Option[], answer: unknown): Option[] | null {
  if (answer === undefined) return before;
  if (!Array.isArray(answer) || answer.length !== before.length) return null;
  const byPlate = new Map(before.map((option) => [option.plateId, option]));
  const result: Option[] = [];
  for (const entry of answer as unknown[]) {
    const plateId: unknown =
      typeof entry === 'object' && entry !== null ? (entry as { plateId?: unknown }).plateId : null;
    const option = typeof plateId === 'string' ? byPlate.get(plateId) : undefined;
    if (option === undefined) return null;
    byPlate.delete(plateId as string);
    result.push(option);
  }
  return result;
}

/**
 * Runs the taps of `rankCandidates` one after another. Each gets copies of the options, so what it
 * changes in them stays with it; its answer counts only as an order. A tap that throws or answers
 * anything but the same options in some order is reported to `onError` with its name and skipped.
 * Without taps the answer is `options` itself.
 */
export function rankSafely(
  hook: SyncWaterfallHook<[Option[], CandidateRankContext]>,
  options: Option[],
  context: CandidateRankContext,
  onError: (error: unknown, tapName: string) => void,
): Option[] {
  let current = options;
  for (const tap of tapsOf(hook)) {
    try {
      const answer = tap.fn(structuredClone(current), context);
      const next = reordered(current, answer);
      if (next === null) {
        onError(
          new Error('A rankCandidates tap answered something other than a reordering'),
          tap.name,
        );
        continue;
      }
      current = next;
    } catch (error: unknown) {
      onError(error, tap.name);
    }
  }
  return current;
}
