import { AsyncParallelHook, AsyncSeriesBailHook } from 'tapable';
import type { Capability, KlipperRestartKind } from './adapter.ts';
import type { BedMeasurementKind, BedMeasurementTrigger } from './bed-level.ts';
import type { BedRunPhase } from './bed-measurement.ts';
import type { Camera, FarmWebcam } from './camera.ts';
import type { ActionVia, FarmAction } from './farm-action.ts';
import type { FilamentChange } from './filament-change.ts';
import type { OpenWarning } from './health.ts';
import type { ClearingHold } from './hold.ts';
import type { CloseReason } from './notification-closing.ts';
import type { Shelf } from './notification-route.ts';
import type { OnMyWay, OnMyWayEnd } from './on-my-way.ts';
import type { PresenceChange } from './presence/model.ts';
import type {
  ControlVia,
  EmptyBy,
  NeedsCheckReason,
  PauseCause,
  PrinterMode,
  PrinterSnapshot,
  RepairRecord,
  TechnicalState,
} from './printer.ts';
import type { FarmConfigView } from './printer-config/sync.ts';
import type { ClearOutcome } from './printing/outcome.ts';
import type { ServiceAction } from './printing/service-files.ts';
import type { CameraAccess } from './settings.ts';
import type { SpoolChangeCause, UntrackedEntry } from './spool-history.ts';
import type { SpoolView } from './spools.ts';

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
  /** A controlled measurement under way; null when none runs. */
  running: BedRunView | null;
  /**
   * Whole days since the last controlled measurement while automatic measurement is on and it is
   * older than twice the interval (bed level 6.6); null otherwise.
   */
  overdueDays: number | null;
}

/** A controlled bed measurement under way (bed level 5.9): who started it and where it stands. */
export interface BedRunView {
  trigger: BedMeasurementTrigger;
  phase: BedRunPhase;
  startedAt: Date;
}

/**
 * "Spool replaced?" asked about a printer whose print resumed after a runout (main design 4.5.16):
 * since when, and the spool that ran out (null for a filament entered by hand).
 */
export interface SpoolQuestion {
  since: Date;
  spoolId: string | null;
  /**
   * Asked about filament without tracking (untracked filament design 8.5): "Same filament
   * loaded?". Missing reads as false.
   */
  untracked?: boolean;
  /** The tool it is about, on a printer with tool macros; missing or null without them. */
  tool?: number | null;
}

/** What one tool of a printer with tool macros holds (untracked filament per head design 8.2). */
export interface ToolView {
  /** The tool, from 0. */
  tool: number;
  /**
   * The spool the printer keeps for the tool, or its active spool while the tool is the active one
   * and names none. Null without one, and while the tool is empty or not tracked.
   */
  spool: SpoolView | null;
  /** As `PrinterView.untracked`, of this tool. */
  untracked: { since: Date; changedAt: Date; entries: UntrackedEntry[] } | null;
  /** As `PrinterView.untrackedLast`, of this tool. */
  untrackedLast: UntrackedEntry[] | null;
  /** As `PrinterView.empty`, of this tool. */
  empty: { since: Date; by: EmptyBy } | null;
}

/** The period a spool may run out in, while a print runs (main design 4.5.14). */
export interface SpoolRunoutView {
  from: Date;
  to: Date;
  /** The end of the period is the end of the print: the spool may also last. */
  untilEnd: boolean;
  /** The tool whose spool runs out, from 0; null for a plate of one filament. */
  tool: number | null;
  /**
   * The moment a spool of the print most likely runs out, and on which tool, by how much such spools
   * usually give; null when it more likely lasts. In the past while a print outlives it.
   */
  likely: { at: Date; tool: number | null } | null;
}

/** A person's command that waits for Klipper; see `PrinterView.queuedAction`. */
export interface QueuedAction {
  action: 'pause' | 'cancel';
  since: Date;
}

/** The pass under way of a print that repeats its plate, and the progress of the whole print. */
export interface PrinterPasses {
  /** The pass, from 1. */
  number: number;
  /** The passes the print takes; null while their number is open. */
  planned: number | null;
  /** The share of the pass that is done, from 0 to 1. */
  progress: number | null;
  remainingS: number | null;
  endsAt: Date | null;
  /** The share of the whole print that is done; null while the number of passes is open. */
  printProgress: number | null;
  /** The code of the plate takes the parts off, so no visit is planned for it. */
  clearsItself: boolean;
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
   * A print that repeats its plate (repeated G-code design 5.6): the pass under way, with its own
   * progress and end, while `remainingS` and `endsAt` are the whole print's, both null while the
   * number of passes is open. `historyTotalS` is the time of one pass then. Null or missing for any
   * other print.
   */
  passes?: PrinterPasses | null;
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
   * Where the farm's `plastic-barrel.cfg` stands on the printer (F213 design 3.4); null or missing
   * when the farm does not manage it there, as on a printer it may not write to.
   */
  farmConfig?: FarmConfigView | null;
  /**
   * When the printer began to wait for a person (a check, a plate to clear or a pause), or null when
   * it does not wait. Kept in memory, except for a pause, which counts from when it began (spec
   * 4.8.7); any other wait counts from when the manager started after a restart.
   */
  waitingSince: Date | null;
  /**
   * When the farm saw the print go into the pause it is in, which tells one pause from the next; null
   * or missing when it is not paused.
   */
  pausedSince?: Date | null;
  /**
   * A person's pause or cancel that Klipper has not answered after a few seconds, with when it was
   * sent: it waits behind the command Klipper runs, such as a bed mesh, and goes when that ends
   * (F188). The emergency stop and a firmware restart still go at once. Null or missing when nothing
   * waits.
   */
  queuedAction?: QueuedAction | null;
  /**
   * The guided filament change under way (filament change design), with the step it stands at; null
   * or missing when there is none. No print starts meanwhile.
   */
  filamentChange?: FilamentChange | null;
  /**
   * Until when heat with no print behind it is the printer's own preparation for one (F139): the
   * printer has the quirk "Starting from the printer's screen prepares the print" and wrote that it
   * prepared one. Null or missing without such a preparation.
   */
  preparedUntil?: Date | null;
  /**
   * Who switched the printer to manual by acting on it from the farm, how and when (printer control
   * spec 3.2); null or missing while it is not in manual that way.
   */
  manualBy?: { name: string | null; via: ControlVia; action: string; since: Date } | null;
  /**
   * The restart a person armed to run once the printer is free (F208), with its kind, who armed it
   * and when; null or missing when none waits. Every start waits until it went through.
   */
  restartAfterPrint?: { kind: KlipperRestartKind; name: string | null; since: Date } | null;
  /**
   * The printer's latest repair (clear-to-repair spec 9): who sent it, when and why. Shown while
   * the printer is out of service and on the check after it; null or missing when none is known.
   */
  repair?: RepairRecord | null;
  /**
   * The filament ran out while the printer printed on after its sensor saw the end, and nothing says
   * it was loaded since (F213 design 4.5); no print starts. Missing reads as false.
   */
  filamentOut?: boolean;
  /**
   * The head `filamentOut` is about, when a filament sensor watches it alone; null or missing for
   * the whole printer.
   */
  filamentOutTool?: number | null;
  /**
   * The head each filament sensor watches, by the sensor's name (untracked filament per head design
   * 11); a sensor left out watches the whole printer. Missing reads as none.
   */
  sensorTools?: Record<string, number>;
  /**
   * The printer is empty (untracked filament design 6): since when and how, `by_hand` when a person
   * said nothing is loaded, `taken` when its spool went to another printer. No print starts. Null or
   * missing when it is not empty. A printer with tool macros is empty when each of its tools is.
   */
  empty?: { since: Date; by: EmptyBy } | null;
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
   * entered by hand (I18), which wins; null when neither is known, and while the active tool of a
   * printer with tool macros is empty or not tracked.
   */
  spool: SpoolView | null;
  /**
   * What each tool holds on a printer with tool macros and Spoolman, in tool order; empty or missing
   * on any other printer. `loadedOn` reads it.
   */
  tools?: ToolView[];
  /**
   * Filament the farm does not track (untracked filament design 7): what a person said may be
   * loaded, since when tracking is off and when the list was last saved. `spool` is null meanwhile.
   * Null or missing when the printer is tracked, empty or has no spool chosen.
   */
  untracked?: { since: Date; changedAt: Date; entries: UntrackedEntry[] } | null;
  /** The list `untracked` held last, which the dialog offers again; null or missing before the first. */
  untrackedLast?: UntrackedEntry[] | null;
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
  /** A printer whose own offline notification was raised answers again; its people hear it. */
  | 'printer_online'
  /**
   * The server reaches no printer of a location: they all dropped within a short time, most likely
   * because the server lost its network or VPN path there. It stands for the offline notice of each
   * of them. `printerName` is the location's name, `reason` its id and `detail` the printers' names
   * joined by ", ".
   */
  | 'printers_unreachable'
  /**
   * The printers of a `printers_unreachable` answer again; `detail` names those that are back, with
   * `printerName` and `reason` as there.
   */
  | 'printers_reachable'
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
   * `print_blocked`, `spool_unknown`, `not_on_list`, `several_tools`, a spool warning (`not_linked`,
   * `colour_refused`, `may_run_short`), `no_version` or `start_failed`. A code about one head of a
   * printer with several carries its number: `not_on_list@1`.
   */
  | 'repeat_not_started'
  /**
   * A file that repeats its plate goes on although its row has what it needs: the printer refused to
   * end the repeats, or began another pass after it was asked (repeated G-code design 5.5).
   */
  | 'repeats_go_on'
  /**
   * A print resumed after a runout and the farm cannot tell whether the spool was replaced: "Spool
   * replaced?" (spec 4.5.16). `reason` is the id of the spool that ran out, null for a filament
   * entered by hand.
   */
  | 'spool_replaced_question'
  /**
   * Someone said on the printer that the spool was replaced, and the farm could not record it.
   * `reason` is a `SpoolRefusal`, such as `no_unused_spool`: the farm counts on the old spool, or on
   * none, until a person says in the app what is loaded.
   */
  | 'spool_replaced_refused'
  /**
   * The spool of a running print will likely run out while nobody is at the location, and the
   * printer would then wait long (spool runout warning design): change it before leaving. For the
   * people on site who asked to hear of it at once (`spoolRunoutAway`). `detail` holds the likely
   * time and the next arrival (`spoolChangeDetail`).
   */
  | 'spool_change_now'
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
   * the mode after the change (`off` or `on`; one from before the rethink may say `shadow`) and
   * `hold.by` who switched it.
   */
  | 'scheduler_mode_changed'
  /**
   * Everyone on site said "Not going" to a visit's call (notifications plan R11); about the farm.
   * `reason` names the visit's printers, joined by commas.
   */
  | 'visit_declined'
  /**
   * A printer went out of service, to repair (clear-to-repair spec 7). `reason` holds the repair's
   * reason keys joined by commas, such as `clogged_nozzle,other`, null without reasons; `hold.by`
   * names who sent it and `detail` keeps the note of "Other", null without one. It closes when the
   * printer leaves out of service and then stays in the printer's history as the record of the
   * repair.
   */
  | 'sent_to_repair'
  /**
   * An AI connection's key is near the date the person entered for it, or past it (AI key expiry
   * spec): a month before, renewed a week before. About the farm: `reason` is the connection's id,
   * `printerName` its name, and `detail` the date followed by the uses that pick it (`keyDetail`).
   * It closes when the key or the date changes, or the connection goes.
   */
  | 'ai_key_expiring'
  /**
   * The provider rejected an AI connection's key at a check (AI key expiry spec). Fields as for
   * `ai_key_expiring`, with the day the check first failed as the date. It closes when a check works,
   * the key changes or the connection goes.
   */
  | 'ai_key_rejected';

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
  /**
   * Empty for a notification about the farm; the location's name for one about a location
   * (`printers_unreachable`, `printers_reachable`).
   */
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
   * The run, for `run_needs_details`: each run that waits for its numbers has one of its own;
   * missing or null for every other kind and for one stored before it was kept.
   */
  runId?: string | null;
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
  /**
   * The locations it is about when it was raised: the printer's, the one whose printers cannot be
   * reached, or the one a print block covers. A group chat that follows a location gets those of its
   * own. Missing or null means the whole farm, which every group chat hears of (group chat location
   * spec 2).
   */
  locationIds?: string[] | null;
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

/** Extension points of the core (spec 5.1.4). Events are parallel; guards run in order and the first veto wins. */
export interface FarmHooks {
  printerUpdated: AsyncParallelHook<[PrinterView]>;
  /** A printer the farm ran is gone from storage; no `printerUpdated` follows for it. */
  printerRemoved: AsyncParallelHook<[RemovedPrinter]>;
  notification: AsyncParallelHook<[FarmNotification]>;
  /**
   * A notification closed because its state ended; it carries `closedAt` and `closedReason`. Called
   * once more when the reason is corrected, as for a spool replacement recorded after the resume.
   */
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
  /**
   * Someone replaced the spool on a printer (spec 4.5.5), on `tool` when it has tool macros; the
   * plan that ran it out is stale.
   */
  spoolReplaced: AsyncParallelHook<[{ printerId: string; tool?: number }]>;
  /**
   * A print paused for a runout prints on (spec 4.5.16): someone loaded filament and resumed it.
   * `pausedSince` is when the pause began.
   */
  runoutResumed: AsyncParallelHook<[{ printerId: string; pausedSince: Date }]>;
  /**
   * The spool history recorded that these Spoolman spools left a tool of the printer (spec 4.5.13),
   * for `cause` at `at`. A spool may still sit on another tool or printer.
   */
  spoolsUnloaded: AsyncParallelHook<[SpoolsMoved]>;
  /**
   * Spools went on a printer, by the spool history (spec 4.5.13); raised after `spoolsUnloaded` of the
   * same change. A spool that only changed its tool is in both.
   */
  spoolsLoaded: AsyncParallelHook<[SpoolsMoved]>;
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
   * The farm's own webcam entries on a printer were read (cameras in other apps spec, section 7):
   * the first read after each connection, and every change after it. Carries the keys, so it is
   * never sent to clients.
   */
  farmWebcamsChanged: AsyncParallelHook<[{ printerId: string; webcams: FarmWebcam[] }]>;
  /** What the list of cameras for other apps shows of a printer changed; clients read it again. */
  cameraFeedsChanged: AsyncParallelHook<[{ printerId: string }]>;
  /**
   * The farm's Spoolman was added, changed or removed (M2a plan R2a); every printer was checked
   * against it again before this runs.
   */
  spoolmanChanged: AsyncParallelHook<[SpoolmanChange]>;
  /**
   * An order changed: created, changed, paused, resumed, cancelled or done (M2a spec 6, plan R26).
   */
  orderChanged: AsyncParallelHook<[{ orderId: string }]>;
  /**
   * A queue changed: created, renamed, given another parts order or customer, moved in the priority
   * order, removed, or the printers that serve it changed (M2c spec 3.4). Clients read the queues again.
   */
  queueChanged: AsyncParallelHook<[{ queueId: string }]>;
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
        printers: Array<{
          id: string;
          outcome: ClearOutcome;
          runId?: string;
          rejectReasonId?: string;
        }>;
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

/** Spools the spool history put on, or took off, one printer's tools at once. */
export interface SpoolsMoved {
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
    spoolsLoaded: new AsyncParallelHook(['change']),
    presenceChanged: new AsyncParallelHook(['change']),
    beforeStart: new AsyncSeriesBailHook(['context']),
    pauseChange: new AsyncSeriesBailHook(['context']),
    lightChanged: new AsyncParallelHook(['change']),
    farmWebcamsChanged: new AsyncParallelHook(['read']),
    cameraFeedsChanged: new AsyncParallelHook(['printer']),
    spoolmanChanged: new AsyncParallelHook(['change']),
    orderChanged: new AsyncParallelHook(['change']),
    queueChanged: new AsyncParallelHook(['change']),
    plateCleared: new AsyncParallelHook(['change']),
    actionRecorded: new AsyncParallelHook(['action']),
    serviceAction: new AsyncParallelHook(['change']),
    printerProbed: new AsyncParallelHook(['touch']),
    externalPrintAdopted: new AsyncParallelHook(['change']),
    runChanged: new AsyncParallelHook(['change']),
    printAnnounced: new AsyncParallelHook(['announcement']),
    uploadChanged: new AsyncParallelHook(['change']),
    distributionChanged: new AsyncParallelHook(['change']),
    importChanged: new AsyncParallelHook(['change']),
    fileRepackChanged: new AsyncParallelHook(['change']),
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
