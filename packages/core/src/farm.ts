import {
  type AdapterEvent,
  type Capability,
  emptySnapshot,
  type LightCandidates,
  type PrinterAdapter,
  type SpoolmanSpool,
  type SpoolReading,
} from './adapter.ts';
import {
  type BedLimits,
  type BedMeasurement,
  type BedMeasurementKind,
  type BedMeshReading,
  deviationMm,
  limitFor,
} from './bed-level.ts';
import { BED_SETTING_KEYS, bedLevelSettingsOf } from './bed-level-settings.ts';
import { classifyMeshUpdate } from './bed-mesh-filter.ts';
import { bedWarningDue, bedWarningMessage, stepBedWarning } from './bed-warning.ts';
import type { PrinterChain } from './blocks/blocks.ts';
import type { Announcement } from './blocks/model.ts';
import {
  type Camera,
  type FarmWebcam,
  type FarmWebcamWriter,
  sameCameras,
  sameFarmWebcams,
} from './camera.ts';
import type { Clock } from './clock.ts';
import {
  type ControlAction,
  type ControlActor,
  stepManualReminder,
  takeForControl,
} from './control.ts';
import { estimateRemainingS, type PassTimes, passTimes, type RepeatNote } from './eta.ts';
import type { Actor, FarmAction, FarmActionKind, NewFarmAction } from './farm-action.ts';
import type { FilamentChange } from './filament-change.ts';
import {
  detectWarnings,
  type HealthLimits,
  type OpenWarning,
  type PrinterLogEvent,
  type PrinterLogStretch,
  type PrinterWarning,
  WARNING_CONDITIONS,
  type WarningRevision,
  WarningTracker,
} from './health.ts';
import {
  ANNOUNCE_NOBODY,
  type ClearingHold,
  HOLD_NOTE_MAX,
  type HoldActor,
  HoldRuleError,
  holdActive,
} from './hold.ts';
import {
  type BedLevelAvailability,
  type BedLevelView,
  type BedNotice,
  type BedRunView,
  type BedSummary,
  callSafely,
  type FarmHooks,
  type FarmNotification,
  type HoldNotice,
  type NotificationKind,
  type OnMyWayChange,
  type PauseChangeNotice,
  type PrinterLocation,
  type PrinterPasses,
  type PrinterPhoto,
  type PrinterPlace,
  type PrinterPower,
  type PrinterView,
  type QueuedAction,
  type SpoolQuestion,
  type ToolView,
  type UploadNotice,
} from './hooks.ts';
import type { HostInfo, PrinterFile } from './host.ts';
import { isLeftOn, pausedNozzleC, stepLeftOn, stepPausedHeat } from './left-on.ts';
import type { ResolvedLight } from './light/light.ts';
import type { LightDriver } from './light/runner.ts';
import { OUTAGE_WINDOW_MS, outageGroup } from './link-outage.ts';
import type { Location } from './location.ts';
import {
  archivePrinter,
  CLOSING_KINDS,
  type CloseReason,
  type Closing,
  type OpenBlock,
  type PrinterState,
  settleBlocks,
  settleFarm,
  settlePrinter,
} from './notification-closing.ts';
import {
  forControllers,
  groupChatsGet,
  type Route,
  routeOf,
  type Shelf,
} from './notification-route.ts';
import {
  type OnMyWay,
  type OnMyWayEnd,
  type OnMyWayKind,
  onMyWayActive,
  remindsAgain,
} from './on-my-way.ts';
import { stepPause, withPauseCause } from './pause.ts';
import {
  type ArmedRestart,
  applySnapshot,
  type CurrentPause,
  clearNeedsCheck,
  clearPlate,
  decidesSight,
  type EmptyMark,
  filamentLoaded,
  type JobSnapshot,
  type JobState,
  type KlippyState,
  type LinkLossLimits,
  latchNeedsCheck,
  type ManualByControl,
  markEmpty,
  type NeedsCheckReason,
  ownPauseCause,
  type PauseCause,
  PREPARATION_HEAT_MS,
  type PrinterMode,
  type PrinterRuntime,
  type PrinterSnapshot,
  type PrinterTrail,
  type PrintPreparation,
  plateInUse,
  printPrepared,
  type RepairRecord,
  type SightBefore,
  type SightRegained,
  sensorsOf,
  setMode,
  type TechnicalState,
  type TrailChange,
  technicalState,
  trailChange,
} from './printer.ts';
import type { FarmConfigView } from './printer-config/sync.ts';
import { announcedVersion } from './printing/gcode-mark.ts';
import type { ClearOutcome } from './printing/outcome.ts';
import {
  actionFromConsole,
  type ServiceAction,
  serviceActionNamed,
} from './printing/service-files.ts';
import type { SpoolmanDirectory, SpoolmanStockSpool } from './production/spoolman.ts';
import { announcesNothing, type RecipientContext, recipientsOf } from './recipients.ts';
import { probedAt } from './screws.ts';
import {
  PRINTER_SETTING_KEYS,
  type PrinterOverrides,
  type PrinterSettings,
  type ResolvedPrinterSettings,
  resolvePrinterSettings,
  SETTINGS,
} from './settings.ts';
import type { LoadedSpool, SpoolChangeCause, UntrackedEntry } from './spool-history.ts';
import { type SpoolView, spoolLabelFactsOf, spoolmanWeightOf, stockWeightOf } from './spools.ts';
import { TemperatureHistory, type TemperatureHistoryView } from './temperatures.ts';
import {
  foldToolMarks,
  isMarked,
  type StoredTool,
  toolsAfterActive,
  toolsAfterReport,
  withTool,
} from './tool-spools.ts';
import { waitsForPerson } from './visit.ts';

/** Why "spool replaced" changed nothing. */
export type SpoolRefusal = 'no_filament_known' | 'no_unused_spool' | 'spoolman_unreachable';

/**
 * What putting a spool on a printer did (M2a plan R34): the printer as it is now, or why nothing
 * changed. `spool_on_other_printer` and `spool_printing` name the printer the spool is on.
 */
/**
 * Filament the farm does not track on a printer (untracked filament design 7): what a person said
 * may be loaded, since when tracking is off, and when the list was last saved.
 */
export interface UntrackedFilament {
  since: Date;
  changedAt: Date;
  entries: UntrackedEntry[];
}

/** What a person says is on a printer once its spool is unlinked (untracked filament design 5). */
export type LoadedChoice = { kind: 'empty' } | { kind: 'untracked'; entries: UntrackedEntry[] };

/** The reason "Spool replaced?" carries when it asks about filament without tracking (8.5). */
const UNTRACKED_QUESTION = 'untracked';

/** What unlinking a spool did: the printer as it is now, or why nothing changed. */
export type SpoolUnlinked =
  | { ok: true; view: PrinterView }
  | {
      ok: false;
      reason: 'spoolman_unreachable' | 'several_tools' | 'no_such_tool' | 'tool_spool_kept';
    };

/**
 * Why a spool did not go on a tool: the printer kept another one there (`tool_spool_kept`), or the
 * tool's macro has no place for a spool and the tool is not the active one (`tool_keeps_no_spool`).
 */
export type ToolSpoolRefusal = 'tool_spool_kept' | 'tool_keeps_no_spool';

export type SpoolPut =
  | { ok: true; view: PrinterView }
  | { ok: false; reason: 'spoolman_unreachable' | 'no_such_tool' | ToolSpoolRefusal }
  | {
      ok: false;
      reason: 'spool_on_other_printer' | 'spool_printing';
      printer: { id: string; name: string };
    };

/** What "spool replaced" did: the printer as it is now, or why nothing changed. */
export type SpoolReplaced = { ok: true; view: PrinterView } | { ok: false; reason: SpoolRefusal };

/** A printer as storage knows it. The API key is fetched separately and only for the adapter. */
export interface StoredPrinter {
  id: string;
  name: string;
  adapter: string;
  baseUrl: string;
  tags: string[];
  place: PrinterPlace | null;
  /** The location the printer is in: its place's, else the default one. */
  location: PrinterLocation;
  /** The power source the printer draws from; null without one. The start cost is a setting. */
  power: Omit<PrinterPower, 'cost'> | null;
  profileId: string | null;
  photo: PrinterPhoto | null;
  mode: PrinterMode;
  needsCheck: { reason: NeedsCheckReason } | null;
  everConnected: boolean;
  plateCleared: boolean;
  lastJobState: JobState | null;
  lastJobFile: string | null;
  lastKlippy: KlippyState | null;
  finishedAt: Date | null;
  pause: CurrentPause | null;
  /** See `PrinterRuntime.manualBy`. */
  manualBy: ManualByControl | null;
  lastControlAt: Date | null;
  /** See `PrinterRuntime.restartAfterPrint`. */
  restartAfterPrint: ArmedRestart | null;
  /** See `PrinterRuntime.filamentOut`. */
  filamentOut: boolean;
  /** See `PrinterRuntime.filamentOutTool`; left out, the whole printer. */
  filamentOutTool?: number | null;
  /** See `PrinterRuntime.repair`; left out, none is known. */
  repair?: RepairRecord | null;
  /** See `PrinterRuntime.emptied`; left out, the printer is not empty. */
  emptied?: EmptyMark | null;
  /** Temperature series keys the printer page leaves off its chart, for everyone. */
  hiddenTemperatureSeries: string[];
  /** Cameras, by name, the printer page leaves out, for everyone. */
  hiddenCameras: string[];
  /** The printer whose `gcodes` folder this one shares; null for a folder of its own. */
  filesFromPrinterId: string | null;
  /** The setting values of the printer, its profile and the profile's model; see `PrinterOverrides`. */
  overrides: PrinterOverrides;
  /** A filament a person entered by hand for a printer without Spoolman (I18); null for none. */
  manualFilament: ManualFilament | null;
  /**
   * The Spoolman spool last active on the printer, as the manager bound it or Spoolman reported
   * it; kept so no other printer is given it while this one is away. Null for none.
   */
  spoolmanSpoolId: string | null;
  /** Filament without tracking (untracked filament design 7); left out or null when none. */
  untracked?: UntrackedFilament | null;
  /** The list `untracked` held last, offered again next time; left out or null before the first. */
  untrackedLast?: UntrackedEntry[] | null;
  /** What each tool of a printer with tool macros holds; left out or empty on any other printer. */
  tools?: StoredTool[];
  /** See `PrinterView.sensorTools`; left out, every sensor watches the whole printer. */
  sensorTools?: Record<string, number>;
}

/** A filament entered by hand (I18): what is loaded and, when known, how much is left. */
export interface ManualFilament {
  material: string;
  colour: string;
  remainingG: number | null;
  /** The weight of a full spool of it, when known. */
  initialG: number | null;
}

/** The whole printer runtime is stored, so a restart does not replay old jobs as new ones. */
export type StoredRuntime = PrinterRuntime;

/**
 * What a clean stop of the manager keeps for the next start (spec 4.1.4): when it stopped, and what
 * it last saw of each printer it could see then, by printer id. The next start times the loss from
 * the stop and lets be an idle printer that nothing changed on.
 */
export interface ManagerStop {
  at: Date;
  printers: Record<string, SightBefore>;
}

export interface FarmStore {
  listPrinters(): Promise<StoredPrinter[]>;
  getSecret(id: string): Promise<string | null>;
  saveRuntime(id: string, runtime: StoredRuntime): Promise<void>;
  /** Records that the manager is running; true when the previous run never stopped cleanly. */
  markRunning(): Promise<boolean>;
  /** Records a clean stop and keeps what it saw for the next start. */
  markStopped(stop: ManagerStop): Promise<void>;
  /** What the last clean stop kept, forgotten as it is taken; null when there is none. */
  takeLastStop(): Promise<ManagerStop | null>;
  /** Keeps a printer's hand-entered filament, or forgets it with null. */
  saveManualFilament(printerId: string, filament: ManualFilament | null): Promise<void>;
  /** Keeps the Spoolman spool active on a printer, or null for none. */
  saveSpoolmanSpool(printerId: string, spoolId: string | null): Promise<void>;
  /**
   * Keeps a printer's filament without tracking, or ends it with null; a list it keeps is also the
   * printer's last list (untracked filament design 11.1).
   */
  saveUntracked(printerId: string, untracked: UntrackedFilament | null): Promise<void>;
  /** Keeps what the tools of a printer with tool macros hold, in place of what was kept before. */
  saveTools(printerId: string, tools: StoredTool[]): Promise<void>;
  /**
   * Records what the tools of a printer hold at `at` (spec 4.5.13): a tool whose spool changed
   * starts a new stretch, one that holds none ends its stretch, the same spool changes nothing.
   * Returns the ids of the spools whose stretch ended, and of those a stretch began for.
   */
  recordSpools(
    printerId: string,
    loaded: LoadedSpool[],
    at: Date,
    cause: SpoolChangeCause,
  ): Promise<{ unloaded: string[]; loaded: string[] }>;
  /** The last time a person acted at each location, by location id; none for a location never visited. */
  lastVisits(): Promise<Map<string, Date>>;
  /** Keeps the last visit of a location across restarts. */
  saveLastVisitAt(locationId: string, at: Date): Promise<void>;
  /** When a print last started at each location, by location id; none for a location without one. */
  lastPrintStarts(): Promise<Map<string, Date>>;
  /** Keeps the last print start of a location across restarts. */
  saveLastPrintStartAt(locationId: string, at: Date): Promise<void>;
  addNotification(notification: Omit<FarmNotification, 'id'>): Promise<FarmNotification>;
  /** The notifications of the kinds that can close (`CLOSING_KINDS`) that are still open. */
  openNotifications(): Promise<FarmNotification[]>;
  /** Closes those of `ids` still open, at `at`, and returns the ids it closed. */
  closeNotifications(ids: string[], reason: CloseReason, at: Date): Promise<string[]>;
  /** Changes why a closed notification closed, and keeps when; false for one that is not closed. */
  correctClosing(id: string, reason: CloseReason): Promise<boolean>;
  /** Warnings of every printer that have not cleared, so a restart does not raise them again. */
  openWarnings(): Promise<Array<OpenWarning & { printerId: string }>>;
  /** Writes a new warning to the printer's error log and returns its id. */
  addWarning(printerId: string, warning: PrinterWarning, raisedAt: Date): Promise<string>;
  clearWarning(id: string, clearedAt: Date): Promise<void>;
  /**
   * Writes an event that lasted from `raisedAt` to `clearedAt` to the printer's log, such as a pause
   * (spec 4.8.7). An event that is a moment passes the same time twice.
   */
  addLogEvent(
    printerId: string,
    event: { condition: PrinterLogEvent; subject: string | null },
    raisedAt: Date,
    clearedAt: Date,
  ): Promise<void>;
  /**
   * Says what the printer's log holds open for `condition`: opens an entry at `at`, or with null
   * closes the open one then. An open entry with the same subject stays as it is, so the farm may
   * say it again after a restart; another subject closes the old entry and opens a new one.
   */
  setLogStretch(
    printerId: string,
    condition: PrinterLogStretch,
    open: { subject: string | null } | null,
    at: Date,
  ): Promise<void>;
  /** Changes the subject, words or value of a warning that is still open; a closed one is left alone. */
  reviseWarning(id: string, change: WarningRevision): Promise<void>;
  /** Stores a bed measurement and returns its id. */
  addBedMeasurement(measurement: Omit<BedMeasurement, 'id'>): Promise<string>;
  /** The newest measurement of each kind of one printer, and the newest of each kind that finished. */
  latestBedMeasurements(printerId: string): Promise<LatestBedMeasurements>;
  /** The hold that has not been ended yet, even when its end time has passed; null without one. */
  openHold(): Promise<ClearingHold | null>;
  startHold(hold: Omit<ClearingHold, 'id'>): Promise<ClearingHold>;
  changeHold(id: string, changes: HoldChanges): Promise<ClearingHold>;
  /** Closes the hold; `endedBy` is null when it ran out at its end time. */
  endHold(id: string, ended: { endedAt: Date; endedBy: string | null }): Promise<void>;
  /** The locations of the farm, the default one among them. */
  listLocations(): Promise<Location[]>;
  /** Each "on my way" not ended yet, even when its time has run out; at most one per location. */
  openOnMyWay(): Promise<OnMyWay[]>;
  /** When the last "on my way" that reminded everyone again ended, by location id; none for none. */
  lastMissedOnMyWayAt(): Promise<Map<string, Date>>;
  startOnMyWay(way: Omit<OnMyWay, 'id'>): Promise<OnMyWay>;
  endOnMyWay(
    id: string,
    ended: { endedAt: Date; reason: OnMyWayEnd; remindsAgain: boolean },
  ): Promise<void>;
  /** Records an action with the person and the channel it came from (notifications plan R3). */
  recordAction(action: NewFarmAction): Promise<FarmAction>;
}

/** The newest bed measurement of each sort of one printer; null where there is none. */
export interface LatestBedMeasurements {
  quick: BedMeasurement | null;
  controlled: BedMeasurement | null;
  /** The newest measurement of each kind that finished with outcome `done`. */
  done: { quick: BedMeasurement | null; controlled: BedMeasurement | null };
}

/** What a person says when they answer "I'm going" (spec 4.8.6a). */
export interface OnMyWayRequest {
  /** The person on the way. */
  by: HoldActor;
  /** Who answered for them, when that is someone else. */
  setBy?: HoldActor;
  /** The location they are on the way to; the default location when left out. */
  locationId?: string;
  /** How long they have to record a visit before everyone is reminded again, in seconds. */
  forS: number;
  /** Where the answer came from. */
  via: Actor['via'];
  /** `postponed` for "I'll go on the next one"; `going` when left out. */
  kind?: OnMyWayKind;
  /** For a postponed answer, when the person is called again; `forS` then counts from it. */
  callAt?: Date;
}

/** What changing a hold replaces; the start time stays. */
export type HoldChanges = Pick<ClearingHold, 'note' | 'endsAt' | 'setById' | 'setBy' | 'announce'>;

/** What a person asks for when they set or change the hold. */
export interface HoldRequest {
  note: string;
  /**
   * When the hold ends by itself; null for a hold only a person ends. Left out, a change keeps the
   * end of the hold in force, and a new hold has none.
   */
  endsAt?: Date | null;
  /**
   * Whom to tell (scheduler spec 5.8); it is stored with the hold. Left out, a change keeps the
   * hold's choice and a new hold tells nobody.
   */
  announce?: Announcement;
  by: HoldActor;
}

/** The time a hold's announcement is about; `to` is null for a hold only a person ends. */
export interface HoldWindow {
  from: Date;
  to: Date | null;
}

/**
 * Works out the people an announcement of the hold names for the window, such as who is on shift
 * during it; the server supplies it, since the farm knows no schedules or accounts.
 */
export type AudienceResolver = (
  announcement: Announcement,
  window: HoldWindow,
) => Promise<RecipientContext>;

/**
 * Works out the people on shift at a location at a moment (spec 4.8.9): each from the start of a
 * stretch of their presence to its end plus their own tolerance; nobody at a location without
 * presence data. The server supplies it, since the farm knows no schedules.
 */
export type ShiftResolver = (locationId: string, at: Date) => Promise<string[]>;

/**
 * Who hears of notifications whatever their shift (notifications plan R6, R7). The server supplies
 * it, since the farm knows no accounts.
 */
export interface NotificationAudiences {
  /** The people with `prints.dispatch`: failures and free printers at any hour. */
  dispatchers: () => Promise<string[]>;
  /** The people who asked to be woken by a failure at night (`wakeOnFailure`). */
  wakeOnFailure: () => Promise<string[]>;
  /** The people with `printers.manage`, who hear that a printer went to repair. */
  managers: () => Promise<string[]>;
  /**
   * The people with `printers.control`, the only ones who hear of a pause and of heat left on
   * ({12.4bg}).
   */
  controllers: () => Promise<string[]>;
}

/** Whom the private chats of a routed notification reach, and whether it waits for a shift. */
interface RoutedChats {
  privateChatIds: string[] | null;
  held: boolean;
}

/** Notifications about the farm whose `printerName` names their own subject, not a lost printer. */
const NAMES_ITS_OWN: ReadonlySet<NotificationKind> = new Set([
  'printers_unreachable',
  'ai_key_expiring',
  'ai_key_rejected',
]);

/** How long after a hold ends "on shift" looks ahead, in milliseconds. */
const HOLD_ENDED_WINDOW_MS = 60_000;
/**
 * How long after a print resumed a spool recorded as replaced still belongs to its pause: the farm
 * finds the old spool empty a moment after the resume, and a person may say so soon after.
 */
const LATE_SPOOL_MS = 2 * 60_000;

/** Refuses to clear plates that hold a running or paused print; nothing was cleared. */
export class PlateInUseError extends Error {
  readonly printers: Array<{ id: string; name: string }>;

  constructor(printers: Array<{ id: string; name: string }>) {
    super(`Printing or paused: ${printers.map((printer) => printer.name).join(', ')}`);
    this.name = 'PlateInUseError';
    this.printers = printers;
  }
}

/** Refuses to archive a printer that is printing or paused; nothing was archived. */
export class PrinterBusyError extends Error {
  readonly id: string;
  readonly printerName: string;
  readonly state: TechnicalState;

  constructor(id: string, printerName: string, state: TechnicalState) {
    super(`${printerName} is ${state}`);
    this.name = 'PrinterBusyError';
    this.id = id;
    this.printerName = printerName;
    this.state = state;
  }
}

export type AdapterFactory = (printer: StoredPrinter, secret: string | null) => PrinterAdapter;

/** When an adapter event arrived, when its printer's queue took it up and when it was done. */
export interface EventTiming {
  printerId: string;
  type: AdapterEvent['type'];
  arrivedAt: Date;
  startedAt: Date;
  endedAt: Date;
}

export interface FarmDeps {
  store: FarmStore;
  adapters: AdapterFactory;
  hooks: FarmHooks;
  clock: Clock;
  onHookError?: (error: unknown, tapName: string) => void;
  /** How often a hold and an "on my way" are checked for having run out; 15 s by default. */
  holdCheckMs?: number;
  /** Hears every printer snapshot as it arrives. */
  observeSnapshot?: (printerId: string, snapshot: PrinterSnapshot) => void;
  /** Hears how long each adapter event waited in its printer's queue and how long it took. */
  observeEvent?: (timing: EventTiming) => void;
  /**
   * The service files the manager put on a printer, by path under `gcodes` (M2c ruling R9). A job of
   * such a file is no print: it leaves no plate waiting, latches no check, and raises `serviceAction`
   * once when it starts printing. Must answer at once; none by default.
   */
  servicePaths?: (printerId: string) => ReadonlyMap<string, ServiceAction>;
}

const DEFAULT_HOLD_CHECK_MS = 15_000;

/** The window a hold's end is about: from now, a minute on. */
function endedWindow(now: Date): HoldWindow {
  return { from: now, to: new Date(now.getTime() + HOLD_ENDED_WINDOW_MS) };
}

/** What a printer's settings came to, and the values that were worked out from. */
interface ResolvedEntrySettings {
  farm: PrinterSettings;
  overrides: PrinterOverrides;
  settings: ResolvedPrinterSettings;
  bed: BedState['applied'];
}

interface Entry {
  printer: StoredPrinter;
  /** See `#resolved`; null until the first time something asks. */
  resolved: ResolvedEntrySettings | null;
  adapter: PrinterAdapter;
  unsubscribe: () => void;
  snapshot: PrinterSnapshot;
  runtime: PrinterRuntime;
  capabilities: Capability[];
  cameras: Camera[];
  /** The farm's own webcam entries as last read; null until the first read of this connection. */
  farmWebcams: FarmWebcam[] | null;
  /** When the farm stopped reaching the printer; null while it does. For the printer's log. */
  offlineSince: Date | null;
  /**
   * What the printer's log was last told of its stretches (`setLogStretch`); undefined until it was
   * told once, so an entry left open before a restart is closed or kept.
   */
  logged: { check: NeedsCheckReason | null | undefined; offline: boolean | undefined };
  /** Whether this outage of the printer was reported: on its own or in an outage of its location. */
  offlineNotified: boolean;
  /**
   * The printer's own offline notification of this outage, whose people hear that it is back
   * (`printer_online`); null when none was raised or the outage of its location tells of it.
   */
  offlineNotice: FarmNotification | null;
  /**
   * Klipper's own words when it last stopped (shutdown or error) since the current print began;
   * null when it has not. A failure or a check it caused carries them (notifications plan R14).
   */
  klipperStop: string | null;
  /** What the printer told of a change while the manager was off, for the check it latched. */
  restartChange: TrailChange | null;
  /** Since when an online printer has been unreachable; null while it is online. */
  unreachableSince: Date | null;
  /** Since when the printer has been left on; in memory only, see `stepLeftOn`. */
  leftOnSince: Date | null;
  /** The print the printer prepared by itself and nothing has used yet; see `preparation`. */
  preparation: PrintPreparation | null;
  /** When the print of a start under way should end, until the printer reports its own estimate. */
  startEndsAt: Date | null;
  /** See `PrinterView.queuedAction`; in memory only. */
  queuedAction: QueuedAction | null;
  /** The print time from history of the plate version the printer's open run prints; see `notePrintTime`. */
  printTimeS: number | null;
  /** How the print stands that repeats its plate; null for any other. */
  repeat: RepeatNote | null;
  /** When the spool runs out, as last estimated; see `noteSpoolRunout`. */
  spoolRunout: SpoolRunoutNote | null;
  /** When a spool was last recorded as replaced; in memory only. */
  spoolReplacedAt: Date | null;
  /** The last pause that closed as `resumed`, for a spool recorded a moment later; in memory only. */
  resumedPause: FarmNotification | null;
  /** Where the farm's config file stands; see `noteFarmConfig`. In memory only. */
  farmConfig: FarmConfigView | null;
  /**
   * Why and since when the manager has not seen the printer online with Klipper ready since it last
   * could; null while it can. A snapshot that `decidesSight` settles it (spec 4.1.4).
   */
  sightLost: SightLoss | null;
  /** Since when the printer waits for a person; see `PrinterView.waitingSince`. */
  waitingSince: Date | null;
  temperatures: TemperatureHistory;
  warnings: WarningTracker;
  bed: BedState;
  /** The active Spoolman spool as the adapter last reported it; null when none is known. */
  spoolman: SpoolReading | null;
  /** The last answer of `checkSpoolman` for the printer; null before it was checked. */
  spoolmanCheck: SpoolmanCheck | null;
  /** The check started when the printer said it has Spoolman; `whenIdle` waits for it. */
  spoolmanChecking: Promise<unknown>;
  /** The spools it keeps beside the active one; see `holdSpools`. */
  heldSpools: ReadonlySet<string>;
  /** The records of what its tools hold, one after the other; `whenIdle` waits for them. */
  spoolHistory: Promise<void>;
  /** Whether its tool macros were last read with spools in them; null before they were read. */
  toolMacros: boolean | null;
  /** The spools of its tools as the farm's Spoolman lists them, by spool id. */
  toolReadings: Map<string, SpoolReading>;
  /**
   * How many `tool_spools` events arrived, and the last of them that is older than what the farm
   * itself read after it set a tool's spool: those still in the queue say nothing new.
   */
  toolReports: { seen: number; outdated: number };
  queue: Promise<void>;
  /** How many adapter events wait in `queue` now. */
  waitingEvents: number;
  /** Set once the printer is archived; work still queued for it then does nothing. */
  retired: boolean;
}

/**
 * Whether a printer uses the farm's Spoolman (M2a plan R2a): `same` when a spool reads the same
 * through the printer, `other` when it does not, `unknown` when either side cannot say.
 */
export type SpoolmanCheck = 'same' | 'other' | 'unknown';

function sameTime(a: Date | null, b: Date | null): boolean {
  return a === null || b === null ? a === b : a.getTime() === b.getTime();
}

/** The spool with the lowest id, by number: the farm's spool a printer without one is checked with. */
function lowestSpool(spools: SpoolmanStockSpool[]): SpoolmanStockSpool | undefined {
  return [...spools].sort((a, b) => Number(a.id) - Number(b.id) || a.id.localeCompare(b.id))[0];
}

/**
 * How long a clean stop waits for the printers' trails, all asked at once. A host with hundreds of
 * config files takes about two seconds to list them, more while the stop asks every printer, and a
 * trail that comes too late latches the printer at the next start. The stop must still end inside the
 * 30 seconds the compose file gives it, after up to 16 seconds for requests and open web apps, or it
 * turns unclean.
 */
const STOP_TRAIL_MS = 8_000;
/** How long the first snapshot after a start waits for a printer's trail. */
const START_TRAIL_MS = 10_000;

/** A lost sight of a printer that no snapshot has decided yet. */
interface SightLoss {
  reason: SightRegained;
  /**
   * When the connection stopped being online, or when the manager stopped cleanly; null when
   * unknown, as after an unclean shutdown.
   */
  since: Date | null;
  /** What the manager last saw of the printer online before the loss; null when unknown. */
  before: SightBefore | null;
}

/** The part of a snapshot a regained sight compares with, as a clean stop keeps it. */
function sightBefore(snapshot: PrinterSnapshot): SightBefore {
  return {
    connection: snapshot.connection,
    klippy: snapshot.klippy,
    job: { state: snapshot.job.state, filename: snapshot.job.filename },
    health: {
      host: snapshot.health.host === null ? null : { bootedAtS: snapshot.health.host.bootedAtS },
    },
  };
}

/** The readings may trail the console line a preparation ends with by this much. */
const PREPARATION_READINGS_MS = 5_000;

function heaterTargets(snapshot: PrinterSnapshot): Record<string, number> {
  return Object.fromEntries(snapshot.heaters.map(({ id, target }) => [id, target]));
}

/**
 * A printer's preparation after a snapshot: it serves the one print that starts after it, where a
 * service job is no print, and ends when its heat goes off.
 */
function preparationAfter(
  preparation: PrintPreparation | null,
  snapshot: PrinterSnapshot,
  now: Date,
): PrintPreparation | null {
  if (preparation === null || snapshot.job.state === 'printing') return null;
  if (!decidesSight(snapshot)) return preparation;
  if (now.getTime() - preparation.at.getTime() <= PREPARATION_READINGS_MS) {
    return { ...preparation, targets: heaterTargets(snapshot) };
  }
  return snapshot.heaters.some(({ target }) => target > 0) ? preparation : null;
}

/** What the farm remembers of one printer's bed level check. */
interface BedState {
  /** Whether the printer has said what it can do; until then its availability is unknown. */
  capabilitiesKnown: boolean;
  /** The points of the last quick mesh recorded, so a loaded profile is not taken for a new mesh. */
  previousQuick: number[][] | null;
  /**
   * The newest finished measurement of each kind, with the limit it is judged by now: a changed limit
   * judges both again.
   */
  latest: { quick: BedSummary | null; controlled: BedSummary | null };
  /** Whether the farm's own measurement runs, whose mesh is no quick mesh. */
  ownRunActive: boolean;
  /** The farm's own measurement under way, as the view shows it. */
  running: BedRunView | null;
  /** The switch and limits the warning was last judged by. */
  applied: { checkOn: boolean; limits: BedLimits };
}

const NO_BED_STATE: Omit<BedState, 'applied'> = {
  capabilitiesKnown: false,
  previousQuick: null,
  latest: { quick: null, controlled: null },
  ownRunActive: false,
  running: null,
};

function sameBedSettings(a: BedState['applied'], b: BedState['applied']): boolean {
  return (
    a.checkOn === b.checkOn &&
    a.limits.controlledMm === b.limits.controlledMm &&
    a.limits.quickMm === b.limits.quickMm
  );
}

/**
 * What changes in an open bed warning that now stands on `measurement`: its kind, and words and value
 * with the measurement's numbers and limit. Null when it already says that.
 */
function bedWarningRevision(
  open: PrinterWarning,
  measurement: { kind: BedMeasurementKind; deviationMm: number; limitMm: number },
): WarningRevision | null {
  const wanted = {
    subject: measurement.kind,
    message: bedWarningMessage(measurement.deviationMm, measurement.limitMm),
    value: measurement.deviationMm,
  };
  const revision: WarningRevision = {};
  if (open.subject !== wanted.subject) revision.subject = wanted.subject;
  if (open.message !== wanted.message) revision.message = wanted.message;
  if (open.value !== wanted.value) revision.value = wanted.value;
  return Object.keys(revision).length === 0 ? null : revision;
}

/** A finished measurement as the view shows it, judged by `limitMm`, the limit in force now. */
function bedSummary(measurement: BedMeasurement | null, limitMm: number): BedSummary | null {
  if (measurement === null || measurement.deviationMm === null) return null;
  return { at: measurement.startedAt, deviationMm: measurement.deviationMm, limitMm };
}

function samePlace(a: PrinterPlace | null, b: PrinterPlace | null): boolean {
  if (a === null || b === null) return a === b;
  return a.id === b.id && a.name === b.name && a.row === b.row && a.column === b.column;
}

function samePower(
  a: Omit<PrinterPower, 'cost'> | null,
  b: Omit<PrinterPower, 'cost'> | null,
): boolean {
  if (a === null || b === null) return a === b;
  return a.sourceId === b.sourceId && a.sourceName === b.sourceName && a.from === b.from;
}

/**
 * The filament loaded: one entered by hand wins over the Spoolman spool (I18). While the printer
 * uses another Spoolman than the farm's, its spool's filament id means nothing to the farm.
 */
/** Who switched the printer to manual from the farm, while it stays in manual that way. */
function manualByOf(runtime: PrinterRuntime): NonNullable<PrinterView['manualBy']> | null {
  const by = runtime.manualBy;
  if (runtime.mode !== 'manual' || by === null) return null;
  return { name: by.name, via: by.via, action: by.action, since: by.since };
}

/** The restart armed after the print, as the view shows it. */
function armedOf(runtime: PrinterRuntime): NonNullable<PrinterView['restartAfterPrint']> | null {
  const armed = runtime.restartAfterPrint;
  if (armed === null) return null;
  return { kind: armed.kind, name: armed.name, since: armed.since };
}

function spoolOf(entry: Entry): SpoolView | null {
  const manual = entry.printer.manualFilament;
  if (manual !== null) {
    return {
      id: null,
      filamentId: null,
      ...manual,
      source: 'manual',
      ...spoolLabelFactsOf({}),
      ...spoolmanWeightOf({ source: 'manual', remainingG: null }),
    };
  }
  const reading = entry.spoolman;
  const active = toolsOf(entry).find(({ tool }) => tool === activeToolOf(entry));
  if (reading === null || (active !== undefined && isMarked(active))) return null;
  return spoolmanView(entry, reading);
}

function usesOtherSpoolman(entry: Entry): boolean {
  return entry.warnings.list().some((w) => w.condition === 'spoolman_mismatch');
}

/** The tools of a printer with tool macros; none on any other printer. */
function toolsOf(entry: Entry): StoredTool[] {
  return entry.printer.tools ?? [];
}

function activeToolOf(entry: Entry): number {
  return entry.snapshot.activeTool ?? 0;
}

/** The printer's sensors and the heads they watch, as `sensorsOf` reads them. */
function sensedEntry(entry: Entry) {
  const { sensorTools = {} } = entry.printer;
  return { snapshot: entry.snapshot, tools: toolsOf(entry), sensorTools };
}

/**
 * The spool on a tool: the one the farm keeps for it, else the active spool while it is the active tool
 * and no other tool names that spool. Null while the tool is empty or not tracked.
 */
function readingOn(entry: Entry, tool: StoredTool): SpoolReading | null {
  if (isMarked(tool)) return null;
  const active = entry.spoolman;
  if (tool.spoolId === null) {
    const others = toolsOf(entry).some(({ spoolId }) => spoolId === active?.id);
    return tool.tool === activeToolOf(entry) && !others ? active : null;
  }
  if (tool.spoolId === active?.id) return active;
  // Another Spoolman's ids mean nothing to the farm's.
  const reading = usesOtherSpoolman(entry) ? undefined : entry.toolReadings.get(tool.spoolId);
  return reading ?? unknownSpool(tool.spoolId);
}

/** Whether two readings of a spool show the same weight and the same reason for it. */
function sameWeight(
  a: Pick<SpoolReading, 'remainingG' | 'spoolmanG' | 'correction'>,
  b: Pick<SpoolReading, 'remainingG' | 'spoolmanG' | 'correction'>,
): boolean {
  const facts = (spool: typeof a) => {
    const { spoolmanG, correction } = spoolmanWeightOf({ ...spool, source: 'spoolman' });
    const { printerId = null, printerName = null, share = null } = correction ?? {};
    return [spool.remainingG, spoolmanG, correction === null, printerId, printerName, share];
  };
  const other = facts(b);
  return facts(a).every((fact, index) => fact === other[index]);
}

/** A spool of which nothing but the id is known. */
function unknownSpool(id: string): SpoolReading {
  return {
    id,
    filamentId: null,
    material: '',
    colour: '',
    remainingG: null,
    initialG: null,
  };
}

function toolViews(entry: Entry): ToolView[] {
  return toolsOf(entry).map((tool) => {
    const reading = readingOn(entry, tool);
    // A filament entered by hand is what the active tool holds while it stands.
    const byHand = entry.printer.manualFilament !== null && tool.tool === activeToolOf(entry);
    return {
      tool: tool.tool,
      spool:
        byHand && !isMarked(tool)
          ? spoolOf(entry)
          : reading === null
            ? null
            : spoolmanView(entry, reading),
      untracked: tool.untracked,
      untrackedLast: tool.untrackedLast,
      empty: tool.empty === null ? null : { since: tool.empty.since, by: tool.empty.by },
    };
  });
}

/** Since when and how the printer is empty; one with tool macros is once each of its tools is. */
function emptyOf(entry: Entry): NonNullable<PrinterView['empty']> | null {
  const tools = toolsOf(entry);
  if (tools.length === 0) {
    const { emptied } = entry.runtime;
    return emptied === null ? null : { since: emptied.since, by: emptied.by };
  }
  const marks = tools.flatMap(({ empty }) => (empty === null ? [] : [empty]));
  if (marks.length < tools.length) return null;
  return marks.reduce((latest, mark) => (mark.since > latest.since ? mark : latest));
}

function spoolmanView(entry: Entry, reading: SpoolReading): SpoolView {
  return {
    ...reading,
    ...spoolLabelFactsOf(reading),
    ...spoolmanWeightOf({ ...reading, source: 'spoolman' }),
    filamentId: usesOtherSpoolman(entry) ? null : reading.filamentId,
    source: 'spoolman',
  };
}

/**
 * Whether two records agree on what `refresh` re-reads: name, tags, place, location, power, profile, photo, the
 * hidden temperature series and cameras, and the setting overrides.
 */
function sameDescription(a: StoredPrinter, b: StoredPrinter): boolean {
  return (
    a.name === b.name &&
    a.tags.length === b.tags.length &&
    a.tags.every((tag, index) => tag === b.tags[index]) &&
    samePlace(a.place, b.place) &&
    a.location.id === b.location.id &&
    a.location.name === b.location.name &&
    samePower(a.power, b.power) &&
    a.profileId === b.profileId &&
    a.photo?.id === b.photo?.id &&
    a.photo?.inherited === b.photo?.inherited &&
    a.hiddenTemperatureSeries.join('\n') === b.hiddenTemperatureSeries.join('\n') &&
    a.hiddenCameras.join('\n') === b.hiddenCameras.join('\n') &&
    a.filesFromPrinterId === b.filesFromPrinterId &&
    JSON.stringify(a.manualFilament) === JSON.stringify(b.manualFilament) &&
    JSON.stringify(a.sensorTools ?? {}) === JSON.stringify(b.sensorTools ?? {}) &&
    sameOverrides(a.overrides, b.overrides)
  );
}

/** Whether two records hold the same override at every level for every catalog setting. */
function sameOverrides(a: PrinterOverrides, b: PrinterOverrides): boolean {
  const same = (x: Partial<PrinterSettings>, y: Partial<PrinterSettings>) =>
    PRINTER_SETTING_KEYS.every((key) => JSON.stringify(x[key]) === JSON.stringify(y[key]));
  return (
    same(a.model, b.model) &&
    same(a.profile, b.profile) &&
    same(a.printer, b.printer) &&
    same(a.location ?? {}, b.location ?? {})
  );
}

/**
 * The farm values a runtime starts with, until the server says otherwise: the defaults, except that
 * a plate does not cool and an unreachable printer is reported at once.
 */
const INITIAL_FARM_SETTINGS: PrinterSettings = {
  ...(Object.fromEntries(
    PRINTER_SETTING_KEYS.map((key) => [key, SETTINGS[key].default]),
  ) as unknown as PrinterSettings),
  coolingMin: 0,
  offlineNotifyMin: 0,
};

const FINISH_NOTIFICATIONS: Partial<Record<JobState, NotificationKind>> = {
  complete: 'print_finished',
  cancelled: 'print_cancelled',
  error: 'print_failed',
};

/** What the printer's notifications need to know to tell whether their state has ended. */
function printerState(entry: Entry): PrinterState {
  const { runtime } = entry;
  return {
    online: entry.snapshot.connection === 'online',
    // The stored job state, so a print that runs is known even before the printer answers again.
    printing: runtime.lastJobState === 'printing' || runtime.lastJobState === 'paused',
    paused: runtime.lastJobState === 'paused',
    plateCleared: runtime.plateCleared,
    needsCheck: runtime.needsCheck !== null,
    outOfService: runtime.mode === 'out_of_service',
    warningConditions: entry.warnings.list().map((warning) => warning.condition),
    manualByControl: runtime.mode === 'manual' && runtime.manualBy !== null,
    spoolReplacedAt: entry.spoolReplacedAt,
  };
}

/** Whether the printer needs a check it did not need before, or for another reason than before. */
function newCheck(previous: PrinterRuntime, next: PrinterRuntime): boolean {
  return next.needsCheck !== null && next.needsCheck.reason !== previous.needsCheck?.reason;
}

function storedRuntime(runtime: PrinterRuntime): StoredRuntime {
  return { ...runtime };
}

function sameStored(a: PrinterRuntime, b: PrinterRuntime): boolean {
  return (
    a.mode === b.mode &&
    a.needsCheck?.reason === b.needsCheck?.reason &&
    a.everConnected === b.everConnected &&
    a.plateCleared === b.plateCleared &&
    a.lastJobState === b.lastJobState &&
    a.lastJobFile === b.lastJobFile &&
    a.lastKlippy === b.lastKlippy &&
    a.finishedAt?.getTime() === b.finishedAt?.getTime() &&
    a.pause?.since.getTime() === b.pause?.since.getTime() &&
    a.pause?.cause === b.pause?.cause &&
    a.pause?.filename === b.pause?.filename &&
    a.pause?.printDurationS === b.pause?.printDurationS &&
    a.manualBy?.since.getTime() === b.manualBy?.since.getTime() &&
    a.manualBy?.reminded === b.manualBy?.reminded &&
    a.lastControlAt?.getTime() === b.lastControlAt?.getTime() &&
    a.restartAfterPrint?.since.getTime() === b.restartAfterPrint?.since.getTime() &&
    a.restartAfterPrint?.kind === b.restartAfterPrint?.kind &&
    a.filamentOut === b.filamentOut &&
    a.filamentOutTool === b.filamentOutTool &&
    a.emptied?.since.getTime() === b.emptied?.since.getTime() &&
    a.emptied?.by === b.emptied?.by &&
    a.emptied?.sensorSeenEmpty === b.emptied?.sensorSeenEmpty &&
    a.repair === b.repair
  );
}

/**
 * What a person said with a clear, per printer: the outcome, the run they saw waiting and, for
 * "repair, all rejected", their name and why the printer goes to repair.
 */
export interface ClearSaid {
  outcome: ClearOutcome;
  runId?: string;
  /** Why the parts were rejected, one of the farm's reasons; for an outcome that rejects parts. */
  rejectReasonId?: string;
  /** `via` tells a kiosk apart from the web, which the clear itself does not; left out, the actor's. */
  repair?: Pick<RepairRecord, 'name' | 'reasons' | 'note'> & Partial<Pick<RepairRecord, 'via'>>;
}

/**
 * Owns one adapter per printer, folds their snapshots into the printer runtime, persists what must
 * survive a restart and publishes views and notifications through the hooks.
 */
/**
 * When a spool runs out, as estimated in seconds of printing from a print time of the job (main
 * design 4.5.14). The tool, and whether the end of the period is the end of the print, go with it.
 */
export interface SpoolRunoutNote {
  atPrintS: number;
  fromS: number;
  toS: number;
  untilEnd: boolean;
  tool: number | null;
  /** The moment it most likely runs out and the tool it does on; null when it more likely lasts. */
  likely: { atS: number; tool: number | null } | null;
}

/** The pass under way as the view shows it, with its end by the server's clock. */
function passesView({ printRemainingS: _, ...times }: PassTimes, now: number): PrinterPasses {
  const { remainingS } = times;
  return {
    ...times,
    endsAt: remainingS === null ? null : new Date(now + remainingS * 1000),
  };
}

/**
 * The runout note as times from now: the printing done since the estimate comes off. The period
 * never passes the print's end as the view shows it (`endsAtMs`): a period that would begin after
 * it is none, one that would end after it ends there and the spool may last. The likely moment stays
 * where it was once it has passed, while the print goes on.
 */
function runoutView(
  note: SpoolRunoutNote | null,
  job: JobSnapshot,
  nowMs: number,
  endsAtMs: number | null,
) {
  if (note === null || (job.state !== 'printing' && job.state !== 'paused')) return null;
  const doneS = Math.max(0, (job.printDurationS ?? note.atPrintS) - note.atPrintS);
  const from = nowMs + Math.max(0, note.fromS - doneS) * 1000;
  let to = Math.max(from, nowMs + (note.toS - doneS) * 1000);
  let { untilEnd } = note;
  if (endsAtMs !== null) {
    if (from >= endsAtMs) return null;
    if (to >= endsAtMs) {
      to = endsAtMs;
      untilEnd = true;
    }
  }
  const likelyMs = note.likely === null ? null : nowMs + (note.likely.atS - doneS) * 1000;
  const likely =
    note.likely === null || likelyMs === null || (endsAtMs !== null && likelyMs >= endsAtMs)
      ? null
      : { at: new Date(likelyMs), tool: note.likely.tool };
  return { from: new Date(from), to: new Date(to), untilEnd, tool: note.tool, likely };
}

export class FarmRuntime {
  readonly #deps: FarmDeps;
  #observeSnapshot: FarmDeps['observeSnapshot'];
  #observeEvent: FarmDeps['observeEvent'];
  #servicePaths: FarmDeps['servicePaths'];
  #ownFile: ((printerId: string, path: string) => boolean) | undefined;
  /**
   * The service job of each printer: the file of the last one seen, while the printer still reports
   * that job, the state it showed last (which says whether its action was raised already), and
   * whether a live snapshot came before the one in hand. Kept apart from the printer's entry, which
   * a refresh replaces.
   */
  readonly #serviceJobs = new Map<
    string,
    { file: string | null; last: JobState | null; watching: boolean }
  >();
  /** How the prints stand that repeat their plate, by printer; see `noteRepeat`. */
  readonly #repeats = new Map<string, RepeatNote>();
  readonly #entries = new Map<string, Entry>();
  /** See `PrinterView.filamentChange`, by printer id. */
  readonly #filamentChanges = new Map<string, FilamentChange>();
  /** Spools "spool replaced" is making active right now, so no second printer gets them. */
  readonly #spoolsBeingHanded = new Set<string>();
  /** Reloads and runtime changes of one printer run one at a time, in call order. */
  readonly #exclusive = new Map<string, Promise<void>>();
  #onHookError: ((error: unknown, tapName: string) => void) | undefined;
  #audience: AudienceResolver | undefined;
  #onShift: ShiftResolver | undefined;
  #audiences: NotificationAudiences | undefined;
  #spoolman: SpoolmanDirectory | null = null;
  /** The spools `refreshSpoolWeights` read last. */
  #listedSpools: readonly SpoolmanStockSpool[] = [];
  /** The last visit of each location, by location id. */
  #lastVisits = new Map<string, Date>();
  #lastPrintStarts = new Map<string, Date>();
  /** The farm values of the settings a model and a printer may override. */
  #farmSettings: PrinterSettings = INITIAL_FARM_SETTINGS;
  /** The hold not ended yet; it may have run out by the clock before `expireHold` records that. */
  #hold: ClearingHold | null = null;
  /**
   * The open notifications that can close, by the printer they are about; the farm's own under
   * null. They are settled against the state whenever a printer or the hold is published.
   */
  #openNotifications = new Map<string | null, FarmNotification[]>();
  /**
   * The locations whose printers all dropped together, by location id: the printers in it and its
   * notification, null while it is being stored, and since when a printer of it answers again.
   */
  #outages = new Map<
    string,
    { printerIds: string[]; notification: FarmNotification | null; backSince: Date | null }
  >();
  /** The print blocks not lifted and not over, as the api last read them; null until it has. */
  #openBlocks: readonly OpenBlock[] | null = null;
  /** The farm's locations, in list order, as of the last start or refresh. */
  #locations: Location[] = [];
  /**
   * Who is on the way, by location id; their time may have run out before `expireOnMyWay` records
   * that.
   */
  #onMyWay = new Map<string, OnMyWay>();
  /** When the last "on my way" ended as a miss, by location id, as stored. */
  #lastMissedAt = new Map<string, Date>();
  /** Changes of the hold and of "on my way" run one at a time, in call order. */
  #stateQueue: Promise<void> = Promise.resolve();
  #holdTimer: ReturnType<typeof setInterval> | null = null;

  constructor(deps: FarmDeps) {
    this.#deps = deps;
    this.#observeSnapshot = deps.observeSnapshot;
    this.#observeEvent = deps.observeEvent;
    this.#servicePaths = deps.servicePaths;
    this.#onHookError = deps.onHookError;
  }

  async start(): Promise<void> {
    const lastStop = await this.#deps.store.takeLastStop();
    const previousRunUnclean = await this.#deps.store.markRunning();
    // Before anything publishes, so every publish settles against the notifications stored.
    for (const notification of await this.#deps.store.openNotifications()) {
      this.#rememberOpen(notification);
    }
    this.#lastVisits = await this.#deps.store.lastVisits();
    this.#lastPrintStarts = await this.#deps.store.lastPrintStarts();
    this.#hold = await this.#deps.store.openHold();
    await this.expireHold();
    this.#locations = await this.#deps.store.listLocations();
    this.#onMyWay = new Map(
      (await this.#deps.store.openOnMyWay()).map((way) => [way.locationId, way]),
    );
    this.#lastMissedAt = await this.#deps.store.lastMissedOnMyWayAt();
    await this.expireOnMyWay();
    const open = new Map<string, OpenWarning[]>();
    for (const { printerId, ...warning } of await this.#deps.store.openWarnings()) {
      open.set(printerId, [...(open.get(printerId) ?? []), warning]);
    }
    const startedAt = this.#deps.clock.now();
    // After an unclean shutdown only a printer still on the job it had is adopted (spec 4.7.4).
    // After a clean one the loss is timed from the stop, against what the stop saw (spec 4.1.4).
    const reason = previousRunUnclean ? 'unclean_shutdown' : 'restart';
    const stop = previousRunUnclean ? null : lastStop;
    for (const printer of await this.#deps.store.listPrinters()) {
      await this.#open(
        printer,
        { reason, since: stop?.at ?? null, before: stop?.printers[printer.id] ?? null },
        null,
        new WarningTracker(open.get(printer.id) ?? [], startedAt),
      );
    }
    // A state may have ended while the manager was off; a printer gone since takes its own along.
    for (const id of this.#entries.keys()) await this.#settlePrinterNotifications(id);
    await this.#settleFarmNotifications();
    await this.settleRemoved();
    // Last, so a start that fails above leaves no timer behind.
    this.#holdTimer = setInterval(() => {
      this.settleRemoved().catch((error: unknown) => this.#hookError(error, 'farm-runtime'));
      this.settleBlocks().catch((error: unknown) => this.#hookError(error, 'farm-runtime'));
      this.expireHold().catch((error: unknown) => this.#hookError(error, 'farm-runtime'));
      this.expireOnMyWay().catch((error: unknown) => this.#hookError(error, 'farm-runtime'));
      this.notifyOffline().catch((error: unknown) => this.#hookError(error, 'farm-runtime'));
      this.checkLeftOn().catch((error: unknown) => this.#hookError(error, 'farm-runtime'));
      this.checkManualLeft().catch((error: unknown) => this.#hookError(error, 'farm-runtime'));
      this.refreshSpoolWeights().catch((error: unknown) => this.#hookError(error, 'farm-runtime'));
    }, this.#deps.holdCheckMs ?? DEFAULT_HOLD_CHECK_MS);
  }

  async stop(): Promise<void> {
    if (this.#holdTimer !== null) clearInterval(this.#holdTimer);
    this.#holdTimer = null;
    await this.#stateQueue;
    await this.whenIdle();
    const seen: Record<string, SightBefore> = {};
    const trails: Array<Promise<void>> = [];
    for (const [id, entry] of this.#entries) {
      if (entry.sightLost === null && decidesSight(entry.snapshot)) {
        const kept = sightBefore(entry.snapshot);
        if (entry.preparation !== null) kept.preparation = entry.preparation;
        seen[id] = kept;
        if (entry.adapter.trail !== undefined) {
          trails.push(
            this.#readTrail(entry, STOP_TRAIL_MS).then((trail) => {
              kept.trail = trail;
            }),
          );
        }
      }
    }
    await Promise.all(trails);
    const stoppedAt = this.#deps.clock.now();
    // A printer that will not close is reported; the stop is still clean, the farm saw it to the end.
    const closed = await Promise.allSettled(
      [...this.#entries.values()].map((entry) => this.#close(entry)),
    );
    for (const result of closed) {
      if (result.status === 'rejected') this.#hookError(result.reason, 'farm-runtime');
    }
    this.#entries.clear();
    await this.#deps.store.markStopped({ at: stoppedAt, printers: seen });
  }

  /** The printer's trail, or null when it did not give one in time. */
  async #readTrail(entry: Entry, limitMs: number): Promise<PrinterTrail | null> {
    const read = entry.adapter.trail;
    if (read === undefined) return null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), limitMs);
    });
    try {
      return await Promise.race([read.call(entry.adapter), late]);
    } catch (error) {
      this.#hookError(error, 'printer-trail');
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Resolves when every queued snapshot has been processed. */
  async whenIdle(): Promise<void> {
    await Promise.all([...this.#entries.values()].map((entry) => entry.queue));
    await Promise.all([...this.#entries.values()].map((entry) => entry.spoolmanChecking));
    await Promise.all([...this.#entries.values()].map((entry) => entry.spoolHistory));
  }

  views(): PrinterView[] {
    return [...this.#entries.values()].map((entry) => this.#view(entry));
  }

  /**
   * Records when the print of a start under way should end, null once the start is over. Before
   * the printer reports a job this is all that says a print is on its way.
   */
  async noteStart(id: string, endsAt: Date | null): Promise<void> {
    const entry = this.#entries.get(id);
    if (entry === undefined || entry.startEndsAt === endsAt) return;
    await this.#enqueue(entry, async () => {
      entry.startEndsAt = endsAt;
      await this.#publish(entry);
    });
  }

  /** Records a person's pause or cancel that waits for Klipper, null once it went or gave up. */
  async noteQueuedAction(id: string, queued: QueuedAction | null): Promise<void> {
    const entry = this.#entries.get(id);
    if (entry === undefined || entry.queuedAction === queued) return;
    await this.#enqueue(entry, async () => {
      entry.queuedAction = queued;
      await this.#publish(entry);
    });
  }

  /**
   * Records the filament change under way on a printer, null once it ended. The map outlives the
   * printer's connection, so a printer opened again still shows it.
   */
  async noteFilamentChange(id: string, change: FilamentChange | null): Promise<void> {
    if (change === null) this.#filamentChanges.delete(id);
    else this.#filamentChanges.set(id, change);
    const entry = this.#entries.get(id);
    if (entry === undefined) return;
    await this.#enqueue(entry, () => this.#publish(entry));
  }

  /**
   * Records the print time from history of the plate version the printer's open run prints (the
   * median of its last finished prints), null when the run has no version, the version has no
   * finished print or there is no open run. The time left of the print counts with it in place of
   * the slicer's estimate in the file (spec 4.2.4).
   */
  async notePrintTime(id: string, printTimeS: number | null): Promise<void> {
    const entry = this.#entries.get(id);
    if (entry === undefined || entry.printTimeS === printTimeS) return;
    await this.#enqueue(entry, async () => {
      entry.printTimeS = printTimeS;
      await this.#publish(entry);
    });
  }

  /**
   * Records how a print that repeats its plate stands, null for any other print or once it ended.
   * The view then has the pass under way beside the whole print (repeated G-code design 5.6). Taken
   * before the farm starts too, so the first look at a printer knows whether its plate cleared itself.
   */
  async noteRepeat(id: string, note: RepeatNote | null): Promise<void> {
    if (note === null) this.#repeats.delete(id);
    else this.#repeats.set(id, note);
    const entry = this.#entries.get(id);
    if (entry === undefined || JSON.stringify(entry.repeat) === JSON.stringify(note)) return;
    await this.#enqueue(entry, async () => {
      entry.repeat = note;
      await this.#publish(entry);
    });
  }

  /**
   * Records when the spool of the printer's print runs out (main design 4.5.14), in seconds of
   * printing counted from `atPrintS` of the job's print time; null when it lasts or is unknown. The
   * view turns it into times: a pause moves them on with the clock, as it does the end.
   */
  async noteSpoolRunout(id: string, runout: SpoolRunoutNote | null): Promise<void> {
    const entry = this.#entries.get(id);
    if (entry === undefined) return;
    await this.#enqueue(entry, async () => {
      entry.spoolRunout = runout;
      await this.#publish(entry);
    });
  }

  /** Records where the farm's `plastic-barrel.cfg` stands on the printer (F213 design 3.4). */
  async noteFarmConfig(id: string, farmConfig: FarmConfigView | null): Promise<void> {
    const entry = this.#entries.get(id);
    if (entry === undefined) return;
    await this.#enqueue(entry, async () => {
      entry.farmConfig = farmConfig;
      await this.#publish(entry);
    });
  }

  /**
   * Records the farm's own controlled bed measurement under way, null once it ended (bed level
   * 5.9). While one runs, the mesh its probe reports is no quick mesh.
   */
  async noteBedRun(id: string, running: BedRunView | null): Promise<void> {
    const entry = this.#entries.get(id);
    if (entry === undefined) return;
    await this.#enqueue(entry, async () => {
      entry.bed.running = running;
      entry.bed.ownRunActive = running !== null;
      await this.#publish(entry);
    });
  }

  /**
   * Stores a controlled bed measurement the farm ran. A finished one becomes the latest and may
   * open, upgrade or close the bed warning, as a quick mesh does; a failed or interrupted one is
   * only stored.
   */
  async recordBedMeasurement(
    id: string,
    measurement: Omit<BedMeasurement, 'id' | 'printerId'>,
  ): Promise<void> {
    const entry = this.#entries.get(id);
    if (entry === undefined) return;
    await this.#enqueue(entry, async () => {
      await this.#deps.store.addBedMeasurement({ ...measurement, printerId: id });
      const deviation = measurement.deviationMm;
      if (measurement.outcome !== 'done' || deviation === null) return;
      const limitMm = limitFor('controlled', this.#bedSettings(entry).limits);
      entry.bed.latest = {
        ...entry.bed.latest,
        controlled: { at: measurement.startedAt, deviationMm: deviation, limitMm },
      };
      const opened = await this.#stepBedWarning(entry, {
        kind: 'controlled',
        deviationMm: deviation,
        limitMm,
      });
      await this.#publish(entry);
      if (opened !== null) await this.#notify(entry, 'printer_warning', 'bed_out_of_level', opened);
    });
  }

  view(id: string): PrinterView | null {
    const entry = this.#entries.get(id);
    return entry === undefined ? null : this.#view(entry);
  }

  /** Where each printer stands, for what needs no more of it than that. */
  chains(): PrinterChain[] {
    return [...this.#entries.values()].map(({ printer }) => ({
      printerId: printer.id,
      placeId: printer.place?.id ?? null,
      locationId: printer.location.id,
    }));
  }

  /** The printer's heaters and sensors over the last `sinceS` seconds, or null for an unknown one. */
  temperatures(id: string, sinceS: number): TemperatureHistoryView | null {
    const entry = this.#entries.get(id);
    return entry === undefined ? null : entry.temperatures.read(this.#deps.clock.now(), sinceS);
  }

  /** The printer's adapter, or null for an unknown printer. */
  adapter(id: string): PrinterAdapter | null {
    return this.#entries.get(id)?.adapter ?? null;
  }

  /**
   * The print the printer prepared by itself (`printPrepared`, F139), until a print starts or its
   * heat goes off; null without one. A clean restart of the manager keeps it.
   */
  preparation(id: string): PrintPreparation | null {
    return this.#entries.get(id)?.preparation ?? null;
  }

  /** The settings in force for this printer, or null for an unknown printer. */
  printerSettings(id: string): ResolvedPrinterSettings | null {
    const entry = this.#entries.get(id);
    return entry === undefined ? null : this.#settings(entry);
  }

  /** Who hears the timing of every adapter event from now on, in the place of `FarmDeps.observeEvent`. */
  setEventObserver(observer: (timing: EventTiming) => void): void {
    this.#observeEvent = observer;
  }

  /** How many adapter events of a printer wait in its queue now; 0 for a printer not known. */
  queuedEvents(id: string): number {
    return this.#entries.get(id)?.waitingEvents ?? 0;
  }

  /** Who hears every snapshot from now on, in the place of `FarmDeps.observeSnapshot`. */
  setSnapshotObserver(observer: (printerId: string, snapshot: PrinterSnapshot) => void): void {
    this.#observeSnapshot = observer;
  }

  /**
   * Which files are service files from now on, in the place of `FarmDeps.servicePaths`. `ownFile`
   * says whether a file at a path is a person's own (a plate's file the manager recorded, not a
   * service file): a file named like a service file is no service job then.
   */
  setServicePaths(
    paths: (printerId: string) => ReadonlyMap<string, ServiceAction>,
    ownFile?: (printerId: string, path: string) => boolean,
  ): void {
    this.#servicePaths = paths;
    this.#ownFile = ownFile;
  }

  /** What the printer's host has reported about itself, or null for an unknown printer. */
  hostInfo(id: string): HostInfo | null {
    return this.#entries.get(id)?.adapter.hostInfo() ?? null;
  }

  /**
   * The printer's configuration files, asked of it now; null for an unknown printer. Rejects with a
   * `PrinterFileError` when the printer cannot be asked.
   */
  async configFiles(id: string): Promise<PrinterFile[] | null> {
    const entry = this.#entries.get(id);
    return entry === undefined ? null : entry.adapter.configFiles();
  }

  /**
   * One configuration file of the printer as text, at most `maxBytes`, read from it now and never
   * written; null for an unknown printer. Rejects with a `PrinterFileError`.
   */
  async readConfigFile(id: string, path: string, maxBytes: number): Promise<string | null> {
    const entry = this.#entries.get(id);
    return entry === undefined ? null : entry.adapter.readConfigFile(path, maxBytes);
  }

  /**
   * The end of the printer's log as text, at most `maxBytes`, read from it now; null for an unknown
   * printer or one whose adapter reads no log. Rejects with a `PrinterFileError`.
   */
  async logEnd(id: string, maxBytes: number, signal: AbortSignal): Promise<string | null> {
    return (await this.#entries.get(id)?.adapter.logEnd?.(maxBytes, signal)) ?? null;
  }

  /**
   * What the printer offers as a light, asked of it now; null for an unknown printer or one whose
   * adapter has no lights. Rejects when the printer cannot be asked.
   */
  async lightCandidates(id: string): Promise<LightCandidates | null> {
    const adapter = this.#entries.get(id)?.adapter;
    if (adapter?.lightCandidates === undefined) return null;
    return adapter.lightCandidates();
  }

  /**
   * A driver for one light through this printer. It asks for the printer's adapter on every call,
   * so it keeps working after the printer is reloaded; an unknown printer, or one whose adapter
   * cannot drive the light, rejects the call.
   */
  /**
   * The farm's own webcam entries on a printer as last read (cameras in other apps spec, section 7);
   * null for an unknown printer and before the first read of its connection.
   */
  farmWebcams(printerId: string): FarmWebcam[] | null {
    return this.#entries.get(printerId)?.farmWebcams ?? null;
  }

  /**
   * What writes the farm's webcam entries and Fluidd's camera on a printer (ADR 0023); null when the
   * printer is unknown, not online, or its adapter cannot. It asks for the adapter on every call.
   */
  farmWebcamWriter(printerId: string): FarmWebcamWriter | null {
    const entry = this.#entries.get(printerId);
    if (entry === undefined || entry.snapshot.connection !== 'online') return null;
    const adapter = entry.adapter;
    if (
      adapter.writeFarmWebcam === undefined ||
      adapter.deleteFarmWebcam === undefined ||
      adapter.fluiddCamera === undefined ||
      adapter.setFluiddCamera === undefined
    ) {
      return null;
    }
    return {
      write: (webcam) => adapter.writeFarmWebcam?.(webcam) ?? Promise.reject(new Error('gone')),
      remove: (uid) => adapter.deleteFarmWebcam?.(uid) ?? Promise.reject(new Error('gone')),
      fluiddCamera: () => adapter.fluiddCamera?.() ?? Promise.resolve(null),
      setFluiddCamera: (value) =>
        adapter.setFluiddCamera?.(value) ?? Promise.reject(new Error('gone')),
    };
  }

  lightDriver(printerId: string, light: ResolvedLight): LightDriver {
    const current = (): LightDriver => {
      const driver = this.#entries.get(printerId)?.adapter.lightDriver?.(light) ?? null;
      if (driver === null) throw new Error(`${light.name} cannot be switched through this printer`);
      return driver;
    };
    return {
      read: async () => current().read(),
      set: async (state) => current().set(state),
      takesColour: () => {
        try {
          return current().takesColour?.() ?? null;
        } catch {
          return null;
        }
      },
    };
  }

  /**
   * Opens or closes the printer's warning that a light could not be switched off (camera light
   * spec, section 9). Opening it notifies once, chat extensions included; closing it tells nobody.
   */
  async setLightStuck(printerId: string, lightName: string, stuck: boolean): Promise<void> {
    const entry = this.#entries.get(printerId);
    if (entry === undefined) return;
    await this.#runExclusive(printerId, async () => {
      const open = entry.warnings
        .list()
        .find((warning) => warning.condition === 'light_stuck_on' && warning.subject === lightName);
      const now = this.#deps.clock.now();
      if (!stuck) {
        if (open === undefined) return;
        entry.warnings.close('light_stuck_on', lightName);
        try {
          await this.#deps.store.clearWarning(open.id, now);
        } catch (error) {
          this.#hookError(error, 'printer-log');
        }
        await this.#publish(entry);
        return;
      }
      if (open !== undefined) return;
      const warning: PrinterWarning = {
        condition: 'light_stuck_on',
        subject: lightName,
        severity: WARNING_CONDITIONS.light_stuck_on.severity,
        message: null,
        value: null,
      };
      try {
        const id = await this.#deps.store.addWarning(entry.printer.id, warning, now);
        entry.warnings.open(warning, id, now);
      } catch (error) {
        this.#hookError(error, 'printer-log');
        return;
      }
      await this.#publish(entry);
      await this.#notify(entry, 'printer_warning', 'light_stuck_on');
    });
  }

  /**
   * Opens the warning that the farm took its visit heat back from a nozzle while the print was
   * already running again, and heated it to `targetC` once more (preparation spec 4.3). It notifies
   * once; it closes when the job ends.
   */
  async nozzleResetWhilePrinting(
    printerId: string,
    heater: string,
    targetC: number,
  ): Promise<void> {
    const entry = this.#entries.get(printerId);
    if (entry === undefined) return;
    await this.#runExclusive(printerId, async () => {
      const condition = 'nozzle_reset_while_printing';
      if (entry.warnings.list().some((warning) => warning.condition === condition)) return;
      const warning: PrinterWarning = {
        condition,
        subject: heater,
        severity: WARNING_CONDITIONS[condition].severity,
        message: null,
        value: targetC,
      };
      try {
        const id = await this.#deps.store.addWarning(
          entry.printer.id,
          warning,
          this.#deps.clock.now(),
        );
        entry.warnings.open(warning, id, this.#deps.clock.now());
      } catch (error) {
        this.#hookError(error, 'printer-log');
        return;
      }
      await this.#publish(entry);
      await this.#notify(entry, 'printer_warning', condition);
    });
  }

  /** Closes the warning of a nozzle the farm heated again once the job it was about has ended. */
  async #closeNozzleReset(entry: Entry): Promise<void> {
    const open = entry.warnings
      .list()
      .find((warning) => warning.condition === 'nozzle_reset_while_printing');
    const job = entry.snapshot.job.state;
    if (open === undefined || job === 'printing' || job === 'paused') return;
    entry.warnings.close('nozzle_reset_while_printing', open.subject);
    try {
      await this.#deps.store.clearWarning(open.id, this.#deps.clock.now());
    } catch (error) {
      this.#hookError(error, 'printer-log');
    }
  }

  /**
   * Re-reads one printer from storage after it was created, changed or deleted. Storage is read only
   * after the old adapter has stopped and its queue has drained, so no change made meanwhile is lost.
   * A printer that waits for a person keeps waiting since the same time; a printer gone from storage
   * is announced through `printerRemoved`.
   */
  async reload(id: string): Promise<void> {
    await this.#runExclusive(id, async () => {
      const existing = this.#entries.get(id);
      const waitingSince = existing?.waitingSince ?? null;
      const warnings = existing?.warnings ?? new WarningTracker();
      const bedBefore = existing?.bed.applied;
      if (existing !== undefined) {
        await this.#close(existing);
        await existing.queue;
        this.#entries.delete(id);
      }
      const printer = (await this.#deps.store.listPrinters()).find(
        (candidate) => candidate.id === id,
      );
      if (printer !== undefined) {
        // A new adapter: the manager does not know what happened while it reconnects. A loss still
        // undecided goes on from when it began.
        const sightLost = existing?.sightLost ?? {
          reason: 'reconnected',
          since: this.#deps.clock.now(),
          before: null,
        };
        const entry = await this.#open(printer, sightLost, waitingSince, warnings, bedBefore);
        entry.preparation ??= existing?.preparation ?? null;
      } else if (existing !== undefined) {
        await this.#closeOpen(id, settlePrinter(this.#openNotifications.get(id) ?? [], null));
        await this.#announceRemoved(id);
      }
    });
  }

  /**
   * Archives a printer the farm runs. `persist` writes the archive to storage and answers null when
   * there was nothing to archive. A printer that is printing or paused is refused with
   * `PrinterBusyError` and `persist` is not called. The check and `persist` run in the printer's
   * event queue, so no snapshot is applied between them; afterwards the adapter stops and the
   * printer is announced through `printerRemoved`. Null when the farm does not run the printer.
   */
  async archive<T>(id: string, persist: () => Promise<T | null>): Promise<T | null> {
    return this.#runExclusive(id, async () => {
      const entry = this.#entries.get(id);
      if (entry === undefined) return null;
      const result = await this.#enqueue(entry, async () => {
        if (plateInUse(entry.snapshot)) {
          throw new PrinterBusyError(
            id,
            entry.printer.name,
            technicalState(entry.snapshot, entry.runtime),
          );
        }
        const persisted = await persist();
        if (persisted !== null) {
          // Events that arrived during the write wait behind this task; they find the printer gone.
          entry.retired = true;
          entry.unsubscribe();
        }
        return persisted;
      });
      if (result === null) return null;
      await this.#close(entry);
      await entry.queue;
      this.#entries.delete(id);
      await this.#closeOpen(id, archivePrinter(this.#openNotifications.get(id) ?? []));
      await this.#announceRemoved(id);
      return result;
    });
  }

  async #announceRemoved(id: string): Promise<void> {
    await callSafely(this.#deps.hooks.printerRemoved, { id }, (error, tap) =>
      this.#hookError(error, tap),
    );
  }

  /**
   * Re-reads a printer's name, tags, place, profile, photo, hidden temperature series and cameras
   * and setting overrides after they changed in storage. The
   * adapter keeps running, so the printer stays connected; a change of address or key needs `reload`
   * instead.
   */
  async refresh(id: string): Promise<void> {
    const stored = (await this.#deps.store.listPrinters()).find((printer) => printer.id === id);
    if (stored !== undefined) await this.#refreshEntry(id, stored);
  }

  /**
   * Re-reads every printer after something many of them share changed: a place was renamed or
   * deleted, a model got a new picture or setting override. Adapters keep running; only printers whose description
   * changed are published again.
   */
  async refreshAll(): Promise<void> {
    this.#locations = await this.#deps.store.listLocations();
    const stored = new Map(
      (await this.#deps.store.listPrinters()).map((printer) => [printer.id, printer]),
    );
    for (const [id, printer] of stored) await this.#refreshEntry(id, printer);
  }

  /**
   * Tells the `powerChanged` listeners that a power source was added, removed or got a new capacity.
   * The farm keeps no capacity itself; whoever plans reads it again when told.
   */
  async announcePowerChanged(sourceId: string): Promise<void> {
    await callSafely(this.#deps.hooks.powerChanged, { sourceId }, (error, tap) =>
      this.#hookError(error, tap),
    );
  }

  async #refreshEntry(id: string, stored: StoredPrinter): Promise<void> {
    const entry = this.#entries.get(id);
    if (entry === undefined) return;
    await this.#runExclusive(id, async () => {
      // A reload since the read has replaced the entry and read a newer printer itself.
      if (this.#entries.get(id) !== entry || sameDescription(stored, entry.printer)) return;
      await this.#enqueue(entry, async () => {
        entry.printer = {
          ...entry.printer,
          name: stored.name,
          tags: stored.tags,
          place: stored.place,
          location: stored.location,
          power: stored.power,
          profileId: stored.profileId,
          photo: stored.photo,
          hiddenTemperatureSeries: stored.hiddenTemperatureSeries,
          hiddenCameras: stored.hiddenCameras,
          filesFromPrinterId: stored.filesFromPrinterId,
          overrides: stored.overrides,
          manualFilament: stored.manualFilament,
          ...(stored.sensorTools === undefined ? {} : { sensorTools: stored.sensorTools }),
        };
        await this.#applyBedSettings(entry);
        await this.#publish(entry);
      });
    });
  }

  /** Marks the printer as needing a check, as when the farm saw it fail to heat (M2b spec 5.7). */
  async latchNeedsCheck(id: string, reason: NeedsCheckReason): Promise<PrinterView> {
    return this.#update(id, (runtime) => latchNeedsCheck(runtime, reason));
  }

  /**
   * Arms a restart to run once the printer is free (F208), in place of one armed before. The farm
   * only keeps it; whoever runs the restart watches the views.
   */
  async armRestart(id: string, armed: ArmedRestart): Promise<PrinterView> {
    return this.#update(id, (runtime) => ({ ...runtime, restartAfterPrint: armed }));
  }

  /** A spool change was recorded on the printer, or on `tool`: it has filament again (F213 design 4.5). */
  async filamentLoaded(id: string, tool?: number): Promise<void> {
    if (!this.#entries.has(id)) return;
    await this.#update(id, (runtime) => filamentLoaded(runtime, tool));
  }

  /** Takes the armed restart back and gives it, or null when none was armed. */
  async disarmRestart(id: string): Promise<ArmedRestart | null> {
    let taken: ArmedRestart | null = null;
    await this.#update(id, (runtime) => {
      taken = runtime.restartAfterPrint;
      return taken === null ? runtime : { ...runtime, restartAfterPrint: null };
    });
    return taken;
  }

  /**
   * Switches the printer's mode. A switch out of service records `by`, who made it, as its repair,
   * with no reasons (clear-to-repair spec 4); left out, nobody is named.
   */
  async setMode(
    id: string,
    mode: PrinterMode,
    by: Pick<RepairRecord, 'userId' | 'name' | 'via'> | null = null,
  ): Promise<PrinterView> {
    const repair: RepairRecord = {
      since: this.#deps.clock.now(),
      userId: by?.userId ?? null,
      name: by?.name ?? null,
      via: by?.via ?? 'api',
      reasons: [],
      note: null,
    };
    return this.#update(id, (runtime) => setMode(runtime, mode, repair));
  }

  /**
   * A person acts on the printer from the farm (printer control spec 3.1): an auto printer with no
   * job turns manual, as any switch to manual does, and keeps who switched it; one already switched
   * this way notes the time of the action for the reminder. Call it before the command is sent.
   */
  async takeForControl(
    id: string,
    actor: ControlActor,
    action: ControlAction,
    at: Date,
  ): Promise<PrinterView> {
    return this.#update(id, (runtime) => {
      const state = this.#entries.get(id)?.snapshot.job.state ?? 'standby';
      return takeForControl(runtime, state, actor, action, at);
    });
  }

  /**
   * The last time a person acted at a location: confirmed a check or cleared a plate on a printer
   * in service there (spec 2.1.8, ADR 0011). Without a location, the latest over all of them. The
   * next visit's should-go time keeps the minimum interval from here.
   */
  lastVisitAt(locationId?: string): Date | null {
    if (locationId !== undefined) return this.#lastVisits.get(locationId) ?? null;
    let latest: Date | null = null;
    for (const at of this.#lastVisits.values()) {
      if (latest === null || at.getTime() > latest.getTime()) latest = at;
    }
    return latest;
  }

  /** When a print last started on a printer in service at the location (spec 4.8.10). */
  lastPrintStartAt(locationId: string): Date | null {
    return this.#lastPrintStarts.get(locationId) ?? null;
  }

  /**
   * The last work at the printers of a location: its last visit or its last print start, whichever
   * came later. The message about the next visit waits for it plus a delay (spec 4.8.10).
   */
  lastWorkAt(locationId: string): Date | null {
    const times = [this.lastVisitAt(locationId), this.lastPrintStartAt(locationId)];
    return times.reduce<Date | null>(
      (latest, at) => (at !== null && (latest === null || at > latest) ? at : latest),
      null,
    );
  }

  /**
   * Confirms the checks of these printers. Confirming at least one real check on a printer in service
   * records a visit, before the printers are published, so listeners plan the next visit from it.
   * Work on a printer out of service is no visit: it calls nobody, so nobody came for it.
   * Each check confirmed is recorded as `check_confirmed` with `actor`, out of service or not.
   */
  async clearNeedsCheck(ids: string[], actor: Actor): Promise<PrinterView[]> {
    const visited = this.#inService(ids).filter((entry) => entry.runtime.needsCheck !== null);
    const visit = visited.length > 0;
    if (visit) await this.#recordVisit(visited.map((entry) => entry.printer.location.id));
    const views: PrinterView[] = [];
    const recorded: FarmAction[] = [];
    try {
      for (const id of ids) {
        views.push(
          await this.#update(id, clearNeedsCheck, async (previous, entry) => {
            if (previous.needsCheck === null) return;
            const action = await this.#recordAction(entry, 'check_confirmed', actor);
            if (action !== null) recorded.push(action);
          }),
        );
      }
    } finally {
      if (visit) await this.#cameOnMyWay(visited.map((entry) => entry.printer.location.id));
      await this.#actionsRecorded(recorded);
    }
    return views;
  }

  /**
   * Marks the plates of these printers as cleared (spec 4.2.5); a check they wait for stays. A
   * clearing hold does not stop it: the hold tells people not to clear, but a plate someone already
   * cleared is recorded (spec 4.2.15). When any of them is printing or paused, nothing changes and
   * `PlateInUseError` names those printers.
   * Clearing at least one plate that waited, on a printer in service, records a visit before the
   * printers are published. The printers whose plates waited are then announced on `plateCleared`
   * with what `said` holds for each, the outcome (`good` when it names none) and the run the person
   * saw waiting, and `actor`, who cleared them and from where. Each plate that waited is recorded
   * as `plate_cleared`, once: a plate cleared twice keeps the first. A printer whose entry in `said`
   * holds a `repair` goes out of service with it in the same change as the clear, whether or not a
   * plate waited (clear-to-repair spec 5).
   */
  async clearPlates(
    ids: string[],
    actor: Actor,
    said: ReadonlyMap<string, ClearSaid> = new Map(),
  ): Promise<PrinterView[]> {
    return (await this.clearPlatesCounted(ids, actor, said)).views;
  }

  /**
   * Clears plates as `clearPlates` does, and also says which of the printers had a plate waiting
   * that this call cleared: a plate somebody cleared first is not among them.
   */
  async clearPlatesCounted(
    ids: string[],
    actor: Actor,
    said: ReadonlyMap<string, ClearSaid> = new Map(),
  ): Promise<{ views: PrinterView[]; cleared: string[] }> {
    const inUse = ids.flatMap((id) => {
      const entry = this.#entries.get(id);
      return entry !== undefined && plateInUse(entry.snapshot)
        ? [{ id, name: entry.printer.name }]
        : [];
    });
    if (inUse.length > 0) throw new PlateInUseError(inUse);
    const visited = this.#inService(ids).filter((entry) => !entry.runtime.plateCleared);
    const waiting = ids.filter((id) => this.#entries.get(id)?.runtime.plateCleared === false);
    const visit = visited.length > 0;
    if (visit) await this.#recordVisit(visited.map((entry) => entry.printer.location.id));
    const views: PrinterView[] = [];
    const recorded: FarmAction[] = [];
    try {
      for (const id of ids) {
        const repair = said.get(id)?.repair;
        const record: RepairRecord | null =
          repair === undefined
            ? null
            : { since: this.#deps.clock.now(), userId: actor.userId, via: actor.via, ...repair };
        // Cleared and out of service in one change: no scheduler pass sees the printer free.
        const change =
          record === null
            ? clearPlate
            : (runtime: PrinterRuntime) => setMode(clearPlate(runtime), 'out_of_service', record);
        views.push(
          await this.#update(id, change, async (previous, entry) => {
            if (previous.plateCleared) return;
            const runId = said.get(id)?.runId;
            const action = await this.#recordAction(entry, 'plate_cleared', actor, runId);
            if (action !== null) recorded.push(action);
          }),
        );
      }
    } finally {
      if (visit) await this.#cameOnMyWay(visited.map((entry) => entry.printer.location.id));
      await this.#actionsRecorded(recorded);
    }
    if (waiting.length > 0) {
      await callSafely(
        this.#deps.hooks.plateCleared,
        {
          printers: waiting.map((id) => {
            const { outcome = 'good', runId, rejectReasonId } = said.get(id) ?? {};
            return {
              id,
              outcome,
              ...(runId === undefined ? {} : { runId }),
              ...(rejectReasonId === undefined ? {} : { rejectReasonId }),
            };
          }),
          by: actor.userId,
          via: actor.via,
        },
        (error, tap) => this.#hookError(error, tap),
      );
    }
    return { views, cleared: waiting };
  }

  /**
   * The visit at a location has nothing left to do: none of its printers waits for a person any
   * more. Whoever was on the way came, or is not needed now, so their "on my way" ends as a visit
   * and the visit is recorded. Nothing happens when nobody is on the way.
   */
  async visitDone(locationId: string): Promise<void> {
    if (this.onMyWay(locationId) === null) return;
    await this.#recordVisit([locationId]);
    await this.#cameOnMyWay([locationId]);
  }

  /**
   * Records a visit now at each of these locations, before the printers are published, so listeners
   * plan from it.
   */
  async #recordVisit(locationIds: string[]): Promise<void> {
    const at = this.#deps.clock.now();
    for (const locationId of new Set(locationIds)) {
      this.#lastVisits.set(locationId, at);
      await this.#deps.store.saveLastVisitAt(locationId, at);
    }
  }

  /**
   * Records an action on the printer as it is now. A failure to record is reported and never
   * stops the action itself; it answers null then.
   */
  async #recordAction(
    entry: Entry,
    kind: FarmActionKind,
    actor: Actor,
    runId?: string,
  ): Promise<FarmAction | null> {
    try {
      return await this.#deps.store.recordAction({
        kind,
        printerId: entry.printer.id,
        printerName: entry.printer.name,
        locationId: entry.printer.location.id,
        ...(runId === undefined ? {} : { runId }),
        userId: actor.userId,
        via: actor.via,
        at: this.#deps.clock.now(),
      });
    } catch (error) {
      this.#hookError(error, 'farm-actions');
      return null;
    }
  }

  /** Tells listeners of the actions recorded, once their printers are published. */
  async #actionsRecorded(actions: FarmAction[]): Promise<void> {
    for (const action of actions) {
      await callSafely(this.#deps.hooks.actionRecorded, action, (error, tap) =>
        this.#hookError(error, tap),
      );
    }
  }

  /**
   * Ends the "on my way" at these locations after a visit there: whoever was on the way has come,
   * or someone else came for them. It runs once the visit's printers are published, so nobody hears
   * that nobody is on the way while those printers still seem to wait. A visit at one location
   * leaves the others' answers alone.
   */
  async #cameOnMyWay(locationIds: string[]): Promise<void> {
    await this.#runState(async () => {
      const now = this.#deps.clock.now();
      for (const locationId of new Set(locationIds)) {
        await this.#expireOnMyWay(locationId, now);
        await this.#endOnMyWay(locationId, now, 'visit');
      }
    });
  }

  /**
   * Records that someone put a new, full spool of the same filament on the printer (spec 4.5.5).
   * With Spoolman, the oldest unused spool of that filament that no other printer holds becomes the
   * active one in Spoolman, so Spoolman keeps tracking it; nothing else reaches the printer. On a
   * printer with tool macros it goes on `tool`, the active one when left out. A
   * filament entered by hand counts as full instead: its initial weight when known, else `fullG`.
   * A replacement that went through is recorded as `spool_replaced` with `actor`. Null for an
   * unknown printer.
   */
  async replaceSpool(
    printerId: string,
    fullG: number,
    actor: Actor,
    tool?: number,
  ): Promise<SpoolReplaced | null> {
    const entry = this.#entries.get(printerId);
    if (entry === undefined) return null;
    // A spool replaced on a printer in service is a visit: whoever was on the way came.
    const visit = this.#inService([printerId]).length > 0;
    let recorded: FarmAction | null = null;
    // The printer's event queue as well, so a spool report cannot land between the bind and the
    // record of it.
    const refused = await this.#runExclusive(printerId, () =>
      this.#enqueue(entry, async (): Promise<SpoolRefusal | null> => {
        const manual = entry.printer.manualFilament;
        if (manual !== null) {
          const filament = { ...manual, remainingG: manual.initialG ?? fullG };
          await this.#deps.store.saveManualFilament(printerId, filament);
          entry.printer = { ...entry.printer, manualFilament: filament };
        } else {
          const target = this.#toolFor(entry, tool);
          const on = toolsOf(entry).find((known) => known.tool === target);
          const current = on === undefined ? entry.spoolman : readingOn(entry, on);
          if (target === undefined || current === null) return 'no_filament_known';
          const reason = await this.#bindUnusedSpool(entry, current, target);
          if (reason !== null) return reason;
        }
        if (visit) await this.#recordVisit([entry.printer.location.id]);
        recorded = await this.#recordAction(entry, 'spool_replaced', actor);
        entry.spoolReplacedAt = this.#deps.clock.now();
        await this.#publish(entry);
        await this.#settlePrinterNotifications(printerId);
        await this.#pauseHadSpool(entry);
        return null;
      }),
    );
    if (refused !== null) return { ok: false, reason: refused };
    if (visit) await this.#cameOnMyWay([entry.printer.location.id]);
    await this.#actionsRecorded(recorded === null ? [] : [recorded]);
    await callSafely(this.#deps.hooks.spoolReplaced, this.#replacedOn(entry, tool), (error, tap) =>
      this.#hookError(error, tap),
    );
    return { ok: true, view: this.#view(entry) };
  }

  /** The pause that just closed as `resumed` says that its spool was replaced, now that it is known. */
  async #pauseHadSpool(entry: Entry): Promise<void> {
    const pause = entry.resumedPause;
    entry.resumedPause = null;
    if (pause === null || pause.closedAt === null) return;
    if (this.#deps.clock.now().getTime() - pause.closedAt.getTime() > LATE_SPOOL_MS) return;
    const closedReason = 'spool_replaced_resumed';
    try {
      if (!(await this.#deps.store.correctClosing(pause.id, closedReason))) return;
    } catch (error) {
      this.#hookError(error, 'notification-closing');
      return;
    }
    await callSafely(
      this.#deps.hooks.notificationClosed,
      { ...pause, closedReason },
      (error, tap) => this.#hookError(error, tap),
    );
  }

  /**
   * Asks "Spool replaced?" about a printer whose print resumed after a runout (spec 4.5.16), about
   * the spool that ran out (null for a filament entered by hand) and, on a printer with tool macros,
   * the tool it was on, which the notification keeps as its detail, such as `T1`. Everyone, the group chats and the
   * private chats of the people on shift at its location are told. False when it is asked already
   * or the printer is unknown.
   */
  async askSpoolReplaced(
    printerId: string,
    spoolId: string | null,
    options: { untracked?: boolean; tool?: number | null } = {},
  ): Promise<boolean> {
    const entry = this.#entries.get(printerId);
    if (entry === undefined) return false;
    const open = this.#openNotifications.get(printerId) ?? [];
    if (open.some(({ kind }) => kind === 'spool_replaced_question')) return false;
    await this.announce(
      'spool_replaced_question',
      options.untracked === true ? UNTRACKED_QUESTION : spoolId,
      { recipientIds: null, toGroupChats: true },
      {
        printer: { id: printerId, name: entry.printer.name },
        ...(options.tool == null ? {} : { detail: `T${options.tool}` }),
      },
    );
    await this.#publish(entry);
    return true;
  }

  /**
   * Closes "Spool replaced?" about a printer: a spool change answered it (`spool_replaced`), or a
   * person said no (`spool_kept`). False when none was open.
   */
  async settleSpoolQuestion(
    printerId: string,
    reason: 'spool_replaced' | 'spool_kept',
  ): Promise<boolean> {
    const entry = this.#entries.get(printerId);
    if (entry === undefined || this.#spoolQuestionOf(entry) === null) return false;
    await this.closeAbout('spool_replaced_question', printerId, reason);
    await this.#publish(entry);
    return this.#spoolQuestionOf(entry) === null;
  }

  /**
   * Makes the oldest unused spool of `current`'s filament the printer's active spool in Spoolman, or
   * the spool of `tool` on a printer with tool macros.
   * A spool another printer holds, or one being handed to another printer right now, is skipped.
   */
  async #bindUnusedSpool(
    entry: Entry,
    current: SpoolReading,
    tool: number | null,
  ): Promise<SpoolRefusal | null> {
    const { adapter } = entry;
    if (adapter.sameFilamentSpools === undefined || adapter.setSpool === undefined) {
      return 'spoolman_unreachable';
    }
    let spools: SpoolmanSpool[];
    try {
      spools = await adapter.sameFilamentSpools(current.id);
    } catch {
      return 'spoolman_unreachable';
    }
    // A printer's stored spool counts too, so a printer that has not reported since a restart
    // keeps the spool it was given.
    const taken = new Set(this.#spoolsBeingHanded);
    for (const other of this.#entries.values()) {
      if (other === entry) continue;
      if (other.spoolman !== null) taken.add(other.spoolman.id);
      if (other.printer.spoolmanSpoolId !== null) taken.add(other.printer.spoolmanSpoolId);
      for (const held of other.heldSpools) taken.add(held);
      for (const { spoolId } of toolsOf(other)) if (spoolId !== null) taken.add(spoolId);
    }
    for (const { spoolId } of toolsOf(entry)) if (spoolId !== null) taken.add(spoolId);
    const chosen = spools
      .filter((spool) => spool.unused && spool.id !== current.id && !taken.has(spool.id))
      .sort((a, b) => Number(a.id) - Number(b.id))[0];
    if (chosen === undefined) return 'no_unused_spool';
    const { unused: _, ...reading } = chosen;
    if ((await this.#putSpool(entry, reading, tool)) !== null) return 'spoolman_unreachable';
    this.#recordSpools(entry, 'replaced', { id: reading.id, filamentId: reading.filamentId });
    return null;
  }

  /**
   * Puts a spool on a printer, on its queue: makes it the active one, or, on a printer with tool
   * macros, writes it to `tool` as the printer's interfaces do and makes it active when the tool is
   * (untracked filament per head design 2.6). It leaves another tool of the printer that had it,
   * which is then empty, and ends what a person said the tool holds. Null when it is on.
   */
  async #putSpool(
    entry: Entry,
    reading: SpoolReading,
    tool: number | null,
  ): Promise<'spoolman_unreachable' | ToolSpoolRefusal | null> {
    const { adapter } = entry;
    const active = tool === null || tool === activeToolOf(entry);
    if (adapter.setSpool === undefined) return 'spoolman_unreachable';
    this.#spoolsBeingHanded.add(reading.id);
    try {
      if (tool !== null) {
        const kept = await this.#setToolSpool(entry, tool, reading.id);
        if (kept === null && !active) return 'tool_keeps_no_spool';
        if (kept !== null && kept !== reading.id) return 'tool_spool_kept';
        for (const other of toolsOf(entry)) {
          if (other.tool === tool || other.spoolId !== reading.id) continue;
          if ((await this.#setToolSpool(entry, other.tool, null)) !== null)
            return 'tool_spool_kept';
          const empty = { since: this.#deps.clock.now(), by: 'taken' as const };
          await this.#saveTools(entry, withTool(toolsOf(entry), other.tool, { empty }));
        }
      }
      if (active) {
        await adapter.setSpool(reading.id);
        entry.spoolman = reading;
        await this.#rememberSpool(entry, reading.id);
      } else if (entry.spoolman?.id === reading.id) {
        await this.#clearActiveSpool(entry);
      }
    } catch {
      return 'spoolman_unreachable';
    } finally {
      this.#spoolsBeingHanded.delete(reading.id);
    }
    if (tool !== null) {
      entry.toolReadings.set(reading.id, reading);
      const holds = { spoolId: reading.id, untracked: null, empty: null };
      await this.#saveTools(entry, withTool(toolsOf(entry), tool, holds));
    }
    return null;
  }

  /**
   * Sets the spool of one tool through the printer, or takes it off with null, keeps what the
   * printer's tools hold then and answers the spool this one holds. Rejects when it cannot be done.
   */
  async #setToolSpool(entry: Entry, tool: number, spoolId: string | null): Promise<string | null> {
    if (entry.adapter.setToolSpool === undefined) throw new Error('The printer has no tool spools');
    const spools = await entry.adapter.setToolSpool(tool, spoolId);
    entry.toolReports.outdated = entry.toolReports.seen;
    const tools = toolsAfterReport(toolsOf(entry), spools, entry.printer.spoolmanSpoolId);
    const holds = spools[tool] ?? null;
    // What the printer named already is no news in a report, but here it is what was asked for.
    await this.#saveTools(
      entry,
      holds === spoolId ? withTool(tools, tool, { spoolId: holds }) : tools,
    );
    return holds;
  }

  /** Leaves the printer without an active spool in its Spoolman; rejects when it cannot be done. */
  async #clearActiveSpool(entry: Entry): Promise<void> {
    if (entry.adapter.clearSpool === undefined) throw new Error('The printer has no Spoolman');
    await entry.adapter.clearSpool();
    entry.spoolman = null;
    await this.#rememberSpool(entry, null);
  }

  /** Keeps what the printer's tools hold, when it changed, and reads their spools' details. */
  async #saveTools(entry: Entry, tools: StoredTool[]): Promise<void> {
    if (JSON.stringify(tools) === JSON.stringify(toolsOf(entry))) return;
    await this.#deps.store.saveTools(entry.printer.id, tools);
    entry.printer = { ...entry.printer, tools };
    await this.#readTools(entry);
  }

  /** Reads the details of the spools on the printer's tools from the farm's Spoolman. */
  async #readTools(entry: Entry): Promise<void> {
    const readings = new Map<string, SpoolReading>();
    for (const { spoolId } of toolsOf(entry)) {
      if (spoolId === null) continue;
      const reading =
        (await this.#farmReading(spoolId).catch(() => null)) ?? entry.toolReadings.get(spoolId);
      if (reading !== undefined) readings.set(spoolId, reading);
    }
    entry.toolReadings = readings;
  }

  /**
   * Takes a spool off a printer another one is given it from: off its tools and off the printer as
   * the active one. What held it is empty then (untracked filament design 6.5). Runs on the
   * printer's queue; rejects when it cannot be done.
   */
  async #takeSpoolOff(entry: Entry, spoolId: string): Promise<void> {
    const now = this.#deps.clock.now();
    const empty = { since: now, by: 'taken' as const };
    const holding = toolsOf(entry).filter((tool) => readingOn(entry, tool)?.id === spoolId);
    for (const { tool } of holding) {
      if ((await this.#setToolSpool(entry, tool, null)) !== null) {
        throw new Error(`The printer kept the spool of tool ${tool}`);
      }
      await this.#saveTools(entry, withTool(toolsOf(entry), tool, { empty }));
    }
    const isActive = entry.spoolman?.id === spoolId || entry.printer.spoolmanSpoolId === spoolId;
    if (toolsOf(entry).length === 0 || isActive) await this.#clearActiveSpool(entry);
    this.#recordSpools(entry, 'taken', null);
    if (toolsOf(entry).length === 0) {
      entry.runtime = markEmpty(entry.runtime, now, 'taken');
      await this.#deps.store.saveRuntime(entry.printer.id, storedRuntime(entry.runtime));
    }
    await this.#publish(entry);
  }

  /**
   * Makes a spool of the farm's Spoolman the printer's active spool (M2a spec 2.9, plan R34), or, on
   * a printer with tool macros, puts it on `tool`, the active one when left out. A
   * spool active on another printer is refused with `spool_on_other_printer` unless
   * `takeFromPrinterId` names that printer; then the farm clears that printer's spool first, or
   * refuses with `spool_printing` while that printer heats, prints or is paused. Null for an
   * unknown printer.
   */
  async setSpool(
    printerId: string,
    spoolId: string,
    takeFromPrinterId?: string,
    tool?: number,
  ): Promise<SpoolPut | null> {
    const entry = this.#entries.get(printerId);
    if (entry === undefined) return null;
    const result = await this.#runExclusive(printerId, () =>
      this.#enqueue(entry, async (): Promise<SpoolPut> => {
        const target = this.#toolFor(entry, tool);
        if (target === undefined) return { ok: false, reason: 'no_such_tool' };
        const holder = [...this.#entries.values()].find(
          (other) =>
            other !== entry &&
            !other.retired &&
            (other.spoolman?.id === spoolId ||
              other.printer.spoolmanSpoolId === spoolId ||
              other.heldSpools.has(spoolId) ||
              toolsOf(other).some((held) => held.spoolId === spoolId)),
        );
        if (holder !== undefined) {
          const named = { id: holder.printer.id, name: holder.printer.name };
          if (takeFromPrinterId !== holder.printer.id) {
            return { ok: false, reason: 'spool_on_other_printer', printer: named };
          }
          const state = technicalState(holder.snapshot, holder.runtime);
          if (state === 'heating' || state === 'printing' || state === 'paused') {
            return { ok: false, reason: 'spool_printing', printer: named };
          }
          try {
            await this.#takeSpoolOff(holder, spoolId);
          } catch {
            return { ok: false, reason: 'spoolman_unreachable' };
          }
        }
        const reading = await this.#farmReading(spoolId);
        const refused = await this.#putSpool(entry, reading ?? unknownSpool(spoolId), target);
        if (refused !== null) {
          await this.#publish(entry);
          return { ok: false, reason: refused };
        }
        if (target === null) await this.#endUnlinked(entry);
        // A spool picked from Spoolman replaces a filament entered by hand (spec 2.9).
        if (entry.printer.manualFilament !== null) {
          await this.#deps.store.saveManualFilament(printerId, null);
          entry.printer = { ...entry.printer, manualFilament: null };
        }
        this.#recordSpools(entry, 'picked', {
          id: spoolId,
          filamentId: reading?.filamentId ?? null,
        });
        await this.#publish(entry);
        return { ok: true, view: this.#view(entry) };
      }),
    );
    if (result.ok) {
      await callSafely(
        this.#deps.hooks.spoolReplaced,
        this.#replacedOn(entry, tool),
        (error, tap) => this.#hookError(error, tap),
      );
    }
    return result;
  }

  /**
   * The spool as the farm's Spoolman lists it, as an adapter would report it, so the printer shows
   * a spool it was just given before its own report arrives; null when the farm does not know it.
   */
  async #farmReading(spoolId: string): Promise<SpoolReading | null> {
    const directory = this.#spoolman;
    if (directory === null) return null;
    const spool = (await directory.spools())?.find((candidate) => candidate.id === spoolId);
    if (spool === undefined) return null;
    const filament = (await directory.filaments())?.find((f) => f.id === spool.filamentId);
    return {
      id: spool.id,
      filamentId: spool.filamentId,
      material: filament?.material ?? '',
      // Spoolman's own form: hex digits without `#`.
      colour: filament?.colourHex?.slice(1).toUpperCase() ?? '',
      ...stockWeightOf(spool),
    };
  }

  /**
   * A spool as its printer reported it, with the corrected weight where the farm has one: the printer
   * only knows Spoolman's. Goes by the list read last, so the printer's events never wait for Spoolman.
   */
  #corrected(entry: Entry, reading: SpoolReading | null): SpoolReading | null {
    if (reading === null || usesOtherSpoolman(entry)) return reading;
    const listed = this.#listedSpools.find((candidate) => candidate.id === reading.id);
    return listed?.correction == null ? reading : { ...reading, ...stockWeightOf(listed) };
  }

  /**
   * Brings the weight left on each printer's active spool up to what the farm's Spoolman lists. A
   * printer reports its spool only when it connects or the spool changes, and Moonraker says nothing
   * when it reports to Spoolman what a print used, so without this a spool would keep the weight it
   * had then, such as a full one after "Spool replaced". Only the weight changes, with what the farm
   * corrected in it (corrected grams design). A spool the farm's
   * Spoolman does not list, a printer on another Spoolman and a filament entered by hand are left
   * alone, and Spoolman's own 0 g stays unknown while a filament sensor sees filament, as the
   * printer's own report has it; a corrected 0 g is the farm's best knowledge and stands. Nothing changes while the farm's Spoolman does not answer. The runtime calls this every
   * `holdCheckMs`; the farm's Spoolman lists are cached.
   */
  async refreshSpoolWeights(): Promise<void> {
    const directory = this.#spoolman;
    if (directory === null) return;
    const spools = await directory.spools();
    // While Spoolman does not answer, the list it gave last is older than what a printer reported.
    if (spools === null || directory.status() !== 'available') return;
    this.#listedSpools = spools;
    const updates: Promise<void>[] = [];
    for (const entry of this.#entries.values()) {
      const stale = [...entry.toolReadings.values()].some((reading) => {
        const listed = spools.find((candidate) => candidate.id === reading.id);
        return listed !== undefined && !sameWeight(stockWeightOf(listed), reading);
      });
      if (!entry.retired && stale) {
        updates.push(
          this.#enqueue(entry, async () => {
            if (entry.retired) return;
            await this.#readTools(entry);
            await this.#publish(entry);
          }),
        );
      }
      const reading = entry.spoolman;
      if (entry.retired || reading === null || entry.printer.manualFilament !== null) continue;
      if (entry.warnings.list().some((w) => w.condition === 'spoolman_mismatch')) continue;
      const listed = spools.find((candidate) => candidate.id === reading.id);
      if (listed === undefined || listed.remainingG === null) continue;
      const sensors = sensorsOf(sensedEntry(entry), [activeToolOf(entry)]);
      const seen = sensors.some((s) => s.enabled && s.filamentDetected);
      const weight = stockWeightOf(listed);
      const { correction } = weight;
      if (weight.remainingG === 0 && correction === null && seen) weight.remainingG = null;
      if (sameWeight(weight, reading)) continue;
      updates.push(
        this.#enqueue(entry, async () => {
          // A spool the printer reported meanwhile is newer than the list.
          if (entry.retired || entry.spoolman?.id !== reading.id) return;
          if (!sameWeight(entry.spoolman, reading)) return;
          // The whole weight comes from the printer; a corrected spool goes by the farm's.
          const initialG = correction === null ? entry.spoolman.initialG : weight.initialG;
          entry.spoolman = { ...entry.spoolman, ...weight, initialG };
          await this.#publish(entry);
        }),
      );
    }
    await Promise.all(updates);
  }

  /** Why the printer's job is paused, as the farm keeps it across a restart; null when not known. */
  pauseCause(printerId: string): PauseCause | null {
    return this.#entries.get(printerId)?.runtime.pause?.cause ?? null;
  }

  /**
   * The spools a printer keeps beside its active one, such as those of its other tools (M2b spec 6.2).
   * Another printer is not given them.
   */
  holdSpools(printerId: string, spoolIds: string[]): void {
    const entry = this.#entries.get(printerId);
    if (entry !== undefined) entry.heldSpools = new Set(spoolIds);
  }

  /** The spools `holdSpools` said a printer keeps. */
  heldSpools(printerId: string): ReadonlySet<string> {
    return this.#entries.get(printerId)?.heldSpools ?? new Set();
  }

  /**
   * Records what the printer's tools hold now (spec 4.5.13), on a line of its own so asking the
   * printer for its tool macros holds up none of its events. A printer with tool macros records each
   * tool and no active spool, which follows the tool printing; one without records `active` when
   * the caller knows it. While the printer uses another Spoolman, whose ids mean nothing to the
   * farm, nothing is recorded. Spools the record took off a tool raise `spoolsUnloaded`,
   * those it put on one `spoolsLoaded`.
   */
  #recordSpools(entry: Entry, cause: SpoolChangeCause, active?: LoadedSpool['spool']): void {
    const at = this.#deps.clock.now();
    // A filament entered by hand is what the active spool holds while it stands.
    const byHand = entry.printer.manualFilament !== null;
    entry.spoolHistory = entry.spoolHistory
      .then(async () => {
        if (entry.retired) return;
        if (entry.warnings.list().some((w) => w.condition === 'spoolman_mismatch')) return;
        const tools = await this.#toolSpools(entry);
        if (tools === null) return;
        let loaded: LoadedSpool[];
        if (Object.keys(tools).length > 0) {
          const spools = await Promise.resolve(this.#spoolman?.spools()).catch(() => null);
          const filamentOf = (id: string) =>
            spools?.find((spool) => spool.id === id)?.filamentId ?? null;
          const untrackedOn = (tool: number) => {
            const list = toolsOf(entry).find((known) => known.tool === tool)?.untracked ?? null;
            return list === null ? null : { untracked: list.entries };
          };
          loaded = [
            { tool: null, spool: null },
            ...Object.entries(tools).map(([tool, id]) => ({
              tool: Number(tool),
              spool: id === null ? untrackedOn(Number(tool)) : { id, filamentId: filamentOf(id) },
            })),
          ];
        } else if (active === undefined || byHand) {
          return;
        } else {
          loaded = [{ tool: null, spool: active }];
        }
        await this.#storeSpools(entry, loaded, at, cause);
      })
      .catch((error: unknown) => this.#hookError(error, 'spool-history'));
  }

  /**
   * Records a filament a person entered by hand, or, once it is forgotten, the Spoolman spool the
   * printer reports (spec 4.5.13). A printer with tool macros records its tools only.
   */
  #recordByHand(entry: Entry): void {
    const at = this.#deps.clock.now();
    const manual = entry.printer.manualFilament;
    const reported = entry.spoolman;
    entry.spoolHistory = entry.spoolHistory
      .then(async () => {
        if (entry.retired) return;
        const tools = await this.#toolSpools(entry);
        if (tools === null || Object.keys(tools).length > 0) return;
        // Another Spoolman's ids mean nothing to the farm.
        const mismatch = entry.warnings.list().some((w) => w.condition === 'spoolman_mismatch');
        const spool: LoadedSpool['spool'] =
          manual !== null
            ? { material: manual.material, colour: manual.colour }
            : reported === null || mismatch
              ? null
              : { id: reported.id, filamentId: reported.filamentId };
        await this.#storeSpools(entry, [{ tool: null, spool }], at, 'picked');
      })
      .catch((error: unknown) => this.#hookError(error, 'spool-history'));
  }

  /**
   * Writes a record of the printer's tools and raises `spoolsUnloaded` for the spools it took off, then
   * `spoolsLoaded` for those it put on.
   */
  async #storeSpools(
    entry: Entry,
    loaded: LoadedSpool[],
    at: Date,
    cause: SpoolChangeCause,
  ): Promise<void> {
    const printerId = entry.printer.id;
    const { hooks, store } = this.#deps;
    const moved = await store.recordSpools(printerId, loaded, at, cause);
    for (const [hook, spoolIds] of [
      [hooks.spoolsUnloaded, moved.unloaded],
      [hooks.spoolsLoaded, moved.loaded],
    ] as const) {
      if (spoolIds.length === 0) continue;
      await callSafely(hook, { printerId, spoolIds, cause, at }, (error, tap) =>
        this.#hookError(error, tap),
      );
    }
  }

  /**
   * The spool on each tool of a printer with tool macros, by tool, asked from the printer now. A spool
   * made active without naming a tool counts for the tool it went on, though the macro names another.
   * Empty for a printer without tool macros; null for an unknown printer or one that has them and
   * does not answer.
   */
  async toolSpools(printerId: string): Promise<Record<number, string | null> | null> {
    const entry = this.#entries.get(printerId);
    return entry === undefined ? null : this.#toolSpools(entry);
  }

  /**
   * The spool on each tool, asked from the printer now; empty for a printer without tool macros, or
   * one whose macros cannot be read and that was never seen with them. Null when they cannot be read
   * on a printer that has them.
   */
  async #toolSpools(entry: Entry): Promise<Record<number, string | null> | null> {
    const read = entry.adapter.toolSpools?.bind(entry.adapter);
    if (read === undefined) return {};
    try {
      const tools = await read();
      entry.toolMacros = Object.keys(tools).length > 0;
      const after = toolsAfterReport(toolsOf(entry), tools, entry.printer.spoolmanSpoolId);
      return Object.fromEntries(after.map(({ tool, spoolId }) => [tool, spoolId]));
    } catch {
      return entry.toolMacros === true ? null : {};
    }
  }

  /**
   * The tool a change is for: the one asked for, else the active one; null on a printer without tool
   * macros, undefined when the printer does not have the one asked for.
   */
  #toolFor(entry: Entry, asked: number | undefined): number | null | undefined {
    const tools = toolsOf(entry);
    const tool = asked ?? (tools.length === 0 ? null : activeToolOf(entry));
    if (tools.some((known) => known.tool === tool)) return tool;
    return asked === undefined ? null : undefined;
  }

  /** The printer, and the tool of it, a spool was put on; see `#toolFor`. */
  #replacedOn(entry: Entry, asked: number | undefined): { printerId: string; tool?: number } {
    const tool = this.#toolFor(entry, asked) ?? null;
    return { printerId: entry.printer.id, ...(tool === null ? {} : { tool }) };
  }

  /** Keeps the Spoolman spool active on the printer across restarts, when it changed. */
  async #rememberSpool(entry: Entry, spoolId: string | null): Promise<void> {
    if (entry.printer.spoolmanSpoolId === spoolId) return;
    await this.#deps.store.saveSpoolmanSpool(entry.printer.id, spoolId);
    entry.printer = { ...entry.printer, spoolmanSpoolId: spoolId };
  }

  /**
   * Ends the empty mark and filament without tracking: a spool is on the printer now (untracked
   * filament design 5.6, 6.4), on its active tool when it has tool macros. The list stays as the
   * printer's last one. Runs on the printer's queue.
   */
  async #endUnlinked(entry: Entry): Promise<void> {
    const marks = { untracked: null, empty: null };
    await this.#saveTools(entry, withTool(toolsOf(entry), activeToolOf(entry), marks));
    if ((entry.printer.untracked ?? null) !== null) {
      await this.#deps.store.saveUntracked(entry.printer.id, null);
      entry.printer = { ...entry.printer, untracked: null };
    }
    if (entry.runtime.emptied !== null) {
      entry.runtime = { ...entry.runtime, emptied: null };
      await this.#deps.store.saveRuntime(entry.printer.id, storedRuntime(entry.runtime));
    }
  }

  /**
   * Unlinks the Spoolman spool from a printer (untracked filament design 5): clears its active spool
   * through the printer, when it has one, and leaves it empty or with the filament a person said is
   * loaded without tracking. A second list while tracking is off replaces the first and keeps when
   * tracking went off; it answers "Same filament loaded?" (8.5). A printer whose tool macros hold
   * spools needs the `tool` it is about (untracked filament per head design 2). Refused with nothing
   * changed when the spool cannot be cleared (5.5) or the printer keeps it. Null for an unknown
   * printer.
   */
  async unlinkSpool(
    printerId: string,
    choice: LoadedChoice,
    tool?: number,
  ): Promise<SpoolUnlinked | null> {
    const entry = this.#entries.get(printerId);
    if (entry === undefined) return null;
    const result = await this.#runExclusive(printerId, () =>
      this.#enqueue(entry, async (): Promise<SpoolUnlinked> => {
        if (tool !== undefined) return this.#unlinkTool(entry, tool, choice);
        if (entry.toolMacros === true || toolsOf(entry).length > 0) {
          return { ok: false, reason: 'several_tools' };
        }
        if (entry.spoolman !== null || entry.printer.spoolmanSpoolId !== null) {
          if (entry.adapter.clearSpool === undefined) {
            return { ok: false, reason: 'spoolman_unreachable' };
          }
          try {
            await entry.adapter.clearSpool();
          } catch {
            return { ok: false, reason: 'spoolman_unreachable' };
          }
          entry.spoolman = null;
          await this.#rememberSpool(entry, null);
        }
        if (entry.printer.manualFilament !== null) {
          await this.#deps.store.saveManualFilament(printerId, null);
          entry.printer = { ...entry.printer, manualFilament: null };
        }
        const now = this.#deps.clock.now();
        if (choice.kind === 'empty') {
          if ((entry.printer.untracked ?? null) !== null) {
            await this.#deps.store.saveUntracked(printerId, null);
            entry.printer = { ...entry.printer, untracked: null };
          }
          entry.runtime = markEmpty(filamentLoaded(entry.runtime), now, 'by_hand');
          this.#recordSpools(entry, 'unlinked', null);
        } else {
          const since = entry.printer.untracked?.since ?? now;
          const untracked = { since, changedAt: now, entries: choice.entries };
          await this.#deps.store.saveUntracked(printerId, untracked);
          entry.printer = { ...entry.printer, untracked, untrackedLast: choice.entries };
          entry.runtime = filamentLoaded(entry.runtime);
          this.#recordSpools(entry, 'unlinked', { untracked: choice.entries });
        }
        await this.#deps.store.saveRuntime(printerId, storedRuntime(entry.runtime));
        await this.#publish(entry);
        return { ok: true, view: this.#view(entry) };
      }),
    );
    const question = this.#spoolQuestionOf(entry);
    const answered = question !== null && (question.tool ?? tool) === tool;
    if (result.ok && choice.kind === 'untracked' && answered) {
      await this.settleSpoolQuestion(printerId, 'spool_replaced');
      return { ok: true, view: this.#view(entry) };
    }
    return result;
  }

  /** Unlinks the spool from one tool, on the printer's queue; see `unlinkSpool`. */
  async #unlinkTool(entry: Entry, tool: number, choice: LoadedChoice): Promise<SpoolUnlinked> {
    const before = toolsOf(entry).find((known) => known.tool === tool);
    if (before === undefined) return { ok: false, reason: 'no_such_tool' };
    const printerId = entry.printer.id;
    try {
      if ((await this.#setToolSpool(entry, tool, null)) !== null) {
        await this.#publish(entry);
        return { ok: false, reason: 'tool_spool_kept' };
      }
      const active = entry.spoolman?.id ?? entry.printer.spoolmanSpoolId;
      if (active !== null && (tool === activeToolOf(entry) || active === before.spoolId)) {
        await this.#clearActiveSpool(entry);
      }
    } catch {
      await this.#publish(entry);
      return { ok: false, reason: 'spoolman_unreachable' };
    }
    if (entry.printer.manualFilament !== null) {
      await this.#deps.store.saveManualFilament(printerId, null);
      entry.printer = { ...entry.printer, manualFilament: null };
    }
    const now = this.#deps.clock.now();
    const said: Partial<StoredTool> =
      choice.kind === 'empty'
        ? { untracked: null, empty: { since: now, by: 'by_hand' } }
        : {
            untracked: {
              since: before.untracked?.since ?? now,
              changedAt: now,
              entries: choice.entries,
            },
            untrackedLast: choice.entries,
            empty: null,
          };
    await this.#saveTools(entry, withTool(toolsOf(entry), tool, said));
    entry.runtime = filamentLoaded(entry.runtime, tool);
    await this.#deps.store.saveRuntime(printerId, storedRuntime(entry.runtime));
    this.#recordSpools(entry, 'unlinked', null);
    await this.#publish(entry);
    return { ok: true, view: this.#view(entry) };
  }

  /**
   * Sets the filament a person entered by hand (I18), or forgets it with null so the Spoolman spool
   * applies again. Null for an unknown printer.
   */
  async changeFilament(
    printerId: string,
    filament: ManualFilament | null,
  ): Promise<PrinterView | null> {
    const entry = this.#entries.get(printerId);
    if (entry === undefined) return null;
    await this.#runExclusive(printerId, async () => {
      await this.#deps.store.saveManualFilament(printerId, filament);
      entry.printer = { ...entry.printer, manualFilament: filament };
      // Filament entered by hand is a spool chosen too (untracked filament design 7.8).
      if (filament !== null) await this.#enqueue(entry, () => this.#endUnlinked(entry));
      this.#recordByHand(entry);
      await this.#publish(entry);
    });
    return this.#view(entry);
  }

  /** The farm's locations, the default one among them, in list order. */
  locations(): Location[] {
    return this.#locations;
  }

  /** The default location's id; printers without a place belong to it. */
  #defaultLocationId(): string {
    const found = this.#locations.find((location) => location.isDefault) ?? this.#locations[0];
    if (found === undefined) throw new Error('The farm has no location');
    return found.id;
  }

  /**
   * Who is on the way to a location now (spec 4.8.6a), or null; the default location when left
   * out. Their answer stops at its end time by the clock, even before `expireOnMyWay` has recorded
   * that.
   */
  onMyWay(locationId: string = this.#defaultLocationId()): OnMyWay | null {
    const way = this.#onMyWay.get(locationId) ?? null;
    return onMyWayActive(way, this.#deps.clock.now()) ? way : null;
  }

  /**
   * When everyone at a location was last reminded again because the person on the way did not
   * come: they took it back (not within `CANCEL_GRACE_S` of answering) or ran out of time, counted
   * from the end time even before that is recorded. It moves at most once in
   * `REMIND_AGAIN_EVERY_S`. Null when no answer has reminded anyone again there.
   */
  lastMissedAt(locationId: string = this.#defaultLocationId()): Date | null {
    const way = this.#onMyWay.get(locationId) ?? null;
    const lastAt = this.#lastMissedAt.get(locationId) ?? null;
    const ranOut = way !== null && !onMyWayActive(way, this.#deps.clock.now());
    if (ranOut && remindsAgain(way, 'timed_out', way.until, lastAt)) return way.until;
    return lastAt;
  }

  /**
   * Records that a person is on their way to a location, for `forS` seconds from now. Whoever was
   * on the way there before is replaced, which is no miss: the latest answer is the one people rely
   * on. An answer for another location stays.
   */
  async goOnMyWay(request: OnMyWayRequest): Promise<OnMyWay> {
    if (!(request.forS > 0)) throw new RangeError('An "on my way" needs a time to arrive');
    const locationId = request.locationId ?? this.#defaultLocationId();
    return this.#runState(async () => {
      const now = this.#deps.clock.now();
      await this.#expireOnMyWay(locationId, now);
      const previous = this.#onMyWay.get(locationId);
      if (previous !== undefined) {
        await this.#deps.store.endOnMyWay(previous.id, {
          endedAt: now,
          reason: 'replaced',
          remindsAgain: false,
        });
      }
      const postponed = request.kind === 'postponed' && request.callAt !== undefined;
      const from = postponed && request.callAt !== undefined ? request.callAt : now;
      const way = await this.#deps.store.startOnMyWay({
        locationId,
        userId: request.by.userId,
        username: request.by.username,
        since: now,
        until: new Date(from.getTime() + request.forS * 1000),
        via: request.via,
        kind: postponed ? 'postponed' : 'going',
        callAt: postponed ? from : null,
        setBy:
          request.setBy === undefined || request.setBy.userId === request.by.userId
            ? null
            : request.setBy,
      });
      this.#onMyWay.set(locationId, way);
      await this.#publishOnMyWay(
        locationId,
        previous === undefined ? null : { reason: 'replaced', userId: previous.userId },
      );
      return way;
    });
  }

  /**
   * Takes back the answer of the person with `userId` at a location, or at every location when
   * left out; each counts as a miss. Returns what ended, empty when they are not on the way there.
   */
  async cancelOnMyWay(userId: string, locationId?: string): Promise<OnMyWay[]> {
    return this.#runState(async () => {
      const now = this.#deps.clock.now();
      const ended: OnMyWay[] = [];
      for (const [id, way] of [...this.#onMyWay]) {
        if (locationId !== undefined && id !== locationId) continue;
        await this.#expireOnMyWay(id, now);
        if (this.#onMyWay.get(id) !== way || way.userId !== userId) continue;
        await this.#endOnMyWay(id, now, 'cancelled');
        ended.push(way);
      }
      return ended;
    });
  }

  /**
   * Records the end of every "on my way" whose time has run out and publishes it. The runtime calls
   * this on start and every `holdCheckMs`; calling it again does nothing.
   */
  async expireOnMyWay(): Promise<void> {
    await this.#runState(async () => {
      const now = this.#deps.clock.now();
      for (const locationId of [...this.#onMyWay.keys()]) {
        await this.#expireOnMyWay(locationId, now);
      }
    });
  }

  async #expireOnMyWay(locationId: string, now: Date): Promise<void> {
    const way = this.#onMyWay.get(locationId);
    if (way === undefined || onMyWayActive(way, now)) return;
    await this.#endOnMyWay(locationId, way.until, 'timed_out');
  }

  /** Ends the "on my way" in force at a location, if any, at `at` and publishes that. */
  async #endOnMyWay(locationId: string, at: Date, reason: OnMyWayEnd): Promise<void> {
    const way = this.#onMyWay.get(locationId);
    if (way === undefined) return;
    const again = remindsAgain(way, reason, at, this.#lastMissedAt.get(locationId) ?? null);
    await this.#deps.store.endOnMyWay(way.id, { endedAt: at, reason, remindsAgain: again });
    this.#onMyWay.delete(locationId);
    if (again) this.#lastMissedAt.set(locationId, at);
    await this.#publishOnMyWay(locationId, { reason, userId: way.userId });
  }

  async #publishOnMyWay(locationId: string, ended: OnMyWayChange['ended'] = null): Promise<void> {
    await callSafely(
      this.#deps.hooks.onMyWayChanged,
      { locationId, onMyWay: this.onMyWay(locationId), ended },
      (error, tap) => this.#hookError(error, tap),
    );
  }

  /**
   * The clearing hold in force now (spec 4.2.15), or null. It stops holding at its end time by the
   * clock, even before `expireHold` has recorded the end.
   */
  hold(): ClearingHold | null {
    return holdActive(this.#hold, this.#deps.clock.now()) ? this.#hold : null;
  }

  /**
   * Puts the farm on hold, or changes the hold in force: the note and end time are replaced and the
   * person changing it becomes the one who set it; the start time stays. Without `endsAt` a change
   * keeps the end it had, and without `announce` the choice of whom to tell. The note is trimmed and must not be empty; an end time must be in the
   * future.
   */
  async setHold(request: HoldRequest): Promise<ClearingHold> {
    return this.#runState(async () => {
      const now = this.#deps.clock.now();
      const note = request.note.trim();
      if (note.length === 0) throw new HoldRuleError('A hold needs a note saying why');
      if (note.length > HOLD_NOTE_MAX) {
        throw new HoldRuleError(`A hold note has at most ${HOLD_NOTE_MAX} characters`);
      }
      if (request.endsAt != null && request.endsAt.getTime() <= now.getTime()) {
        throw new HoldRuleError('The end of a hold must be in the future');
      }
      await this.#expire(now);
      const fields = {
        note,
        endsAt: request.endsAt === undefined ? (this.#hold?.endsAt ?? null) : request.endsAt,
        setById: request.by.userId,
        setBy: request.by.username,
        announce: request.announce ?? this.#hold?.announce ?? ANNOUNCE_NOBODY,
      };
      const changing = this.#hold !== null;
      const hold =
        this.#hold === null
          ? await this.#deps.store.startHold({ ...fields, startedAt: now })
          : await this.#deps.store.changeHold(this.#hold.id, fields);
      this.#hold = hold;
      await this.#publishHold();
      await this.#notifyHold(
        changing ? 'clearing_hold_changed' : 'clearing_hold_set',
        hold,
        request.by.username,
        { from: now, to: hold.endsAt },
      );
      return hold;
    });
  }

  /**
   * Ends the hold in force by hand; returns the hold that ended, or null when there was none. It is
   * told as `announce` says, else as the hold's own choice.
   */
  async endHold(by: HoldActor, announce?: Announcement): Promise<ClearingHold | null> {
    return this.#runState(async () => {
      const now = this.#deps.clock.now();
      await this.#expire(now);
      const hold = this.#hold;
      if (hold === null) return null;
      await this.#deps.store.endHold(hold.id, { endedAt: now, endedBy: by.username });
      this.#hold = null;
      await this.#publishHold();
      await this.#notifyHold('clearing_hold_ended', hold, by.username, endedWindow(now), announce);
      return hold;
    });
  }

  /**
   * Records the end of a hold whose end time has passed and publishes it. The runtime calls this on
   * start and every `holdCheckMs`; calling it again does nothing.
   */
  async expireHold(): Promise<void> {
    await this.#runState(() => this.#expire(this.#deps.clock.now()));
  }

  /** Closes a hold that ran out by `now`, publishes and announces its end. */
  async #expire(now: Date): Promise<void> {
    const hold = this.#hold;
    if (hold === null || hold.endsAt === null || holdActive(hold, now)) return;
    await this.#deps.store.endHold(hold.id, { endedAt: hold.endsAt, endedBy: null });
    this.#hold = null;
    await this.#publishHold();
    await this.#notifyHold('clearing_hold_ended', hold, null, endedWindow(now));
  }

  #runState<T>(task: () => Promise<T>): Promise<T> {
    const run = this.#stateQueue.then(task);
    this.#stateQueue = run.then(
      () => {},
      () => {},
    );
    return run;
  }

  async #publishHold(): Promise<void> {
    await callSafely(this.#deps.hooks.holdChanged, this.hold(), (error, tap) =>
      this.#hookError(error, tap),
    );
    await this.#settleFarmNotifications();
  }

  /**
   * Announces a set, changed or ended hold as a notification about the whole farm, to the people
   * and chats `announce` names, else the hold's own choice; nothing is stored for "nobody".
   */
  async #notifyHold(
    kind: NotificationKind,
    hold: ClearingHold,
    by: string | null,
    window: HoldWindow,
    announce: Announcement = hold.announce,
  ): Promise<void> {
    if (announcesNothing(announce)) return;
    let context: RecipientContext = { onShift: [], atLocation: [], admins: [] };
    try {
      if (this.#audience !== undefined) context = await this.#audience(announce, window);
    } catch (error) {
      this.#hookError(error, 'hold-audience');
      return;
    }
    const notification = await this.#deps.store.addNotification({
      kind,
      printerId: null,
      printerName: '',
      reason: null,
      hold: { by, note: hold.note, endsAt: hold.endsAt },
      bed: null,
      blockId: null,
      recipientIds: recipientsOf(announce, context),
      toGroupChats: announce.groupChats,
      toPrivateChats: true,
      createdAt: this.#deps.clock.now(),
      closedAt: null,
      closedReason: null,
    });
    this.#rememberOpen(notification);
    await callSafely(this.#deps.hooks.notification, notification, (error, tap) =>
      this.#hookError(error, tap),
    );
  }

  /** The known printers among `ids` that are not out of service. */
  #inService(ids: string[]): Entry[] {
    return ids.flatMap((id) => {
      const entry = this.#entries.get(id);
      return entry !== undefined && entry.runtime.mode !== 'out_of_service' ? [entry] : [];
    });
  }

  /**
   * Sets the farm values of the settings a model and a printer may override, such as the cooling
   * time (spec 4.1.8) and the offline delay; a printer's own value or its model's takes precedence
   * (`StoredPrinter.overrides`). A key left out falls back to its starting value. A new cooling
   * time or start cost republishes every printer, so clients and the next visit see the new end of cooling. A new
   * offline delay or health limit applies from the next check or snapshot. A change of the bed level switch or limits judges
   * each printer's latest bed measurement again (bed level spec 9.1).
   */
  async setFarmSettings(values: Partial<PrinterSettings>): Promise<void> {
    const next: PrinterSettings = { ...INITIAL_FARM_SETTINGS, ...values };
    const viewChanged =
      next.coolingMin !== this.#farmSettings.coolingMin ||
      next.startCost !== this.#farmSettings.startCost;
    this.#farmSettings = next;
    await Promise.all(
      [...this.#entries.values()].map((entry) =>
        this.#enqueue(entry, async () => {
          if (entry.retired) return;
          const bedChanged = await this.#applyBedSettings(entry);
          if (viewChanged || bedChanged) await this.#publish(entry);
        }),
      ),
    );
  }

  /**
   * What the printer's settings come to. Every view and snapshot asks, so the answer stays until the
   * farm settings or the printer's overrides are replaced; neither is ever changed in place.
   */
  #resolved(entry: Entry): ResolvedEntrySettings {
    const farm = this.#farmSettings;
    const { overrides } = entry.printer;
    const kept = entry.resolved;
    if (kept !== null && kept.farm === farm && kept.overrides === overrides) return kept;
    const settings = resolvePrinterSettings(farm, overrides);
    const { checkOn, limits } = bedLevelSettingsOf(
      Object.fromEntries(BED_SETTING_KEYS.map((key) => [key, settings[key].value])) as Parameters<
        typeof bedLevelSettingsOf
      >[0],
    );
    entry.resolved = { farm, overrides, settings, bed: { checkOn, limits } };
    return entry.resolved;
  }

  /** What applies to the printer: its own value, else its model's, else the farm's. */
  #settings(entry: Entry): ResolvedPrinterSettings {
    return this.#resolved(entry).settings;
  }

  /** How long a loss of the link may last before the printer needs a check (spec 4.1.4). */
  #linkLossLimits(entry: Entry): LinkLossLimits {
    const resolved = this.#settings(entry);
    return {
      idleMs: resolved.linkLossIdleS.value * 1000,
      printingMs: resolved.linkLossPrintingMin.value * 60_000,
    };
  }

  /** The temperatures at which the printer's boards count as overheating. */
  #healthLimits(entry: Entry): HealthLimits {
    const resolved = this.#settings(entry);
    return {
      hostTemperatureC: resolved.hostTemperatureLimitC.value,
      mcuTemperatureC: resolved.mcuTemperatureLimitC.value,
    };
  }

  /** The switch and limits of the printer's bed level check. */
  #bedSettings(entry: Entry): BedState['applied'] {
    return this.#resolved(entry).bed;
  }

  /**
   * Reports the printers that have been unreachable for their offline delay (`offlineNotifyMin`:
   * the printer's own, else its model's, else the farm's; 0 reports at once). The runtime calls
   * this every `holdCheckMs`; a printer is reported once per outage. A printer that comes back
   * sooner is reported neither offline nor online. When every printer of a location drops within
   * `OUTAGE_WINDOW_MS`, one notice tells of the location instead (`printers_unreachable`), and one
   * tells when its printers are back (`printers_reachable`).
   */
  async notifyOffline(): Promise<void> {
    await Promise.all(
      [...this.#entries.values()].map((entry) =>
        this.#enqueue(entry, async () => {
          if (entry.retired) return;
          await this.#logStretches(entry);
          await this.#notifyOfflineDue(entry);
        }),
      ),
    );
    await this.#settleOutages();
  }

  /**
   * Steps the left-on check of every printer. The runtime calls this every `holdCheckMs`, since a
   * printer that only holds its motors sends no snapshots.
   */
  async checkLeftOn(): Promise<void> {
    await Promise.all(
      [...this.#entries.values()].map((entry) =>
        this.#enqueue(entry, async () => {
          if (!entry.retired) {
            await this.#stepLeftOn(entry);
            await this.#stepPausedHeat(entry);
          }
        }),
      ),
    );
  }

  /**
   * Reminds the person who switched a printer to manual by acting on it, once it has sat without a
   * job and without another action for `manualReminderMin` (printer control spec 3.4). Once per
   * switch; the notification closes when the mode changes or a print starts.
   */
  async checkManualLeft(): Promise<void> {
    await Promise.all(
      [...this.#entries.values()].map((entry) =>
        this.#enqueue(entry, async () => {
          if (!entry.retired) await this.#stepManualLeft(entry);
        }),
      ),
    );
  }

  async #stepManualLeft(entry: Entry): Promise<void> {
    const { runtime } = entry;
    const manualBy = runtime.manualBy;
    if (manualBy === null || manualBy.reminded) return;
    const open = (this.#openNotifications.get(entry.printer.id) ?? []).some(
      (notification) => notification.kind === 'manual_left',
    );
    const step = stepManualReminder({
      mode: runtime.mode,
      manualBy,
      lastControlAt: runtime.lastControlAt,
      jobActive: runtime.lastJobState === 'printing' || runtime.lastJobState === 'paused',
      open,
      now: this.#deps.clock.now(),
      thresholdMin: this.#settings(entry).manualReminderMin.value,
    });
    if (step.remind) {
      entry.runtime = { ...runtime, manualBy: { ...manualBy, reminded: true } };
      await this.#deps.store.saveRuntime(entry.printer.id, storedRuntime(entry.runtime));
    }
    if (step.action !== 'open') return;
    // A kiosk has nobody to remind: everyone its printer's notifications reach is told instead.
    const person = manualBy.via !== 'kiosk' && manualBy.userId !== null;
    await this.announce(
      'manual_left',
      manualBy.since.toISOString(),
      person
        ? { recipientIds: [manualBy.userId as string], toGroupChats: false }
        : { recipientIds: null, toGroupChats: true },
      { printer: { id: entry.printer.id, name: entry.printer.name } },
    );
  }

  /**
   * Opens or closes the `left_on` warning (spec 4.13.6). It only reports: nothing here goes to the
   * printer. A warning that could not be written stays unopened, so the next step tries again.
   */
  async #stepLeftOn(entry: Entry): Promise<void> {
    const open = entry.warnings.list().find((warning) => warning.condition === 'left_on');
    const now = this.#deps.clock.now();
    const step = stepLeftOn({
      since: entry.leftOnSince,
      open: open !== undefined,
      leftOn: isLeftOn(entry.snapshot),
      now,
      thresholdMin: this.#settings(entry).leftOnWarnMin.value,
    });
    entry.leftOnSince = step.since;
    if (step.action === 'close' && open !== undefined) {
      entry.warnings.close('left_on', null);
      try {
        await this.#deps.store.clearWarning(open.id, now);
      } catch (error) {
        this.#hookError(error, 'printer-log');
      }
      await this.#publish(entry);
    } else if (step.action === 'open') {
      const warning: PrinterWarning = {
        condition: 'left_on',
        subject: null,
        severity: WARNING_CONDITIONS.left_on.severity,
        message: null,
        value: null,
      };
      try {
        const id = await this.#deps.store.addWarning(entry.printer.id, warning, now);
        entry.warnings.open(warning, id, now);
      } catch (error) {
        this.#hookError(error, 'printer-log');
        return;
      }
      await this.#publish(entry);
      await this.#notify(entry, 'printer_warning', 'left_on');
    }
  }

  /**
   * Opens or closes the warning of a long pause with a hot nozzle (notifications design 7.4). Who is
   * on site is asked only when the rest holds, or to close an open warning; without a way to tell,
   * nobody is.
   */
  async #stepPausedHeat(entry: Entry): Promise<void> {
    const open = entry.warnings.list().find((warning) => warning.condition === 'paused_hot_nozzle');
    const now = this.#deps.clock.now();
    const nozzleC = pausedNozzleC(entry.snapshot);
    const settings = this.#settings(entry);
    const input = {
      open: open !== undefined,
      pausedSince: entry.runtime.pause?.since ?? null,
      nozzleC,
      now,
      thresholdMin: settings.leftOnWarnMin.value,
      mode: settings.pausedHotNozzle.value,
    };
    // Nobody on site is the only thing left to ask: without it the step would open the warning.
    if (stepPausedHeat({ ...input, nobodyOnSite: true }) === null && open === undefined) return;
    const onSite = await this.#privateChatIds(entry.printer.location.id);
    const action = stepPausedHeat({ ...input, nobodyOnSite: (onSite ?? []).length === 0 });
    if (action === 'close' && open !== undefined) {
      entry.warnings.close('paused_hot_nozzle', null);
      try {
        await this.#deps.store.clearWarning(open.id, now);
      } catch (error) {
        this.#hookError(error, 'printer-log');
      }
      await this.#publish(entry);
    } else if (action === 'open') {
      const warning: PrinterWarning = {
        condition: 'paused_hot_nozzle',
        subject: null,
        severity: WARNING_CONDITIONS.paused_hot_nozzle.severity,
        message: null,
        value: nozzleC ?? null,
      };
      try {
        const id = await this.#deps.store.addWarning(entry.printer.id, warning, now);
        entry.warnings.open(warning, id, now);
      } catch (error) {
        this.#hookError(error, 'printer-log');
        return;
      }
      await this.#publish(entry);
      await this.#notify(entry, 'printer_warning', 'paused_hot_nozzle');
    }
  }

  async #notifyOfflineDue(entry: Entry): Promise<void> {
    if (entry.unreachableSince === null || entry.offlineNotified) return;
    const unreachableMs = this.#deps.clock.now().getTime() - entry.unreachableSince.getTime();
    if (unreachableMs < this.#settings(entry).offlineNotifyMin.value * 60_000) return;
    const group = this.#outageGroup(entry.printer.location.id);
    if (group?.includes(entry)) {
      await this.#notifyOutage(entry.printer.location, group);
      return;
    }
    entry.offlineNotified = true;
    entry.offlineNotice = await this.#notify(entry, 'printer_offline');
  }

  /**
   * The printers of a location that dropped together, while no outage of it is open; null when
   * they did not. Printers out of service count for nothing.
   */
  #outageGroup(locationId: string): Entry[] | null {
    if (this.#outages.has(locationId)) return null;
    const members = [...this.#entries.values()].filter(
      (entry) =>
        !entry.retired &&
        entry.runtime.mode !== 'out_of_service' &&
        entry.printer.location.id === locationId,
    );
    const ids = outageGroup(
      members.map((entry) => ({
        id: entry.printer.id,
        online: entry.snapshot.connection === 'online',
        droppedAt: entry.unreachableSince,
      })),
    );
    return ids === null ? null : members.filter((entry) => ids.includes(entry.printer.id));
  }

  /**
   * Tells once that the server reaches no printer of the location, in place of an offline notice
   * per printer. It goes where an offline notice goes: at once when one of them was printing, else
   * to the dispatchers. A printer of it that was already reported alone is told back with the
   * location.
   */
  async #notifyOutage(location: PrinterLocation, members: Entry[]): Promise<void> {
    const outage = {
      printerIds: members.map((entry) => entry.printer.id),
      notification: null as FarmNotification | null,
      backSince: null,
    };
    this.#outages.set(location.id, outage);
    for (const member of members) {
      member.offlineNotified = true;
      member.offlineNotice = null;
    }
    const printing = members.some((entry) =>
      ['printing', 'paused'].includes(entry.runtime.lastJobState ?? ''),
    );
    const route = routeOf('printers_unreachable', null, { printing });
    const chats = await this.#chatsFor(route, location.id, null);
    const now = this.#deps.clock.now();
    const notification = await this.#deps.store.addNotification({
      kind: 'printers_unreachable',
      printerId: null,
      printerName: location.name,
      reason: location.id,
      detail: members.map((entry) => entry.printer.name).join(', '),
      hold: null,
      bed: null,
      blockId: null,
      recipientIds: null,
      toGroupChats: groupChatsGet(route.shelf),
      toPrivateChats: true,
      privateChatIds: chats.privateChatIds,
      locationIds: [location.id],
      createdAt: now,
      closedAt: null,
      closedReason: null,
      ...routedFields(route, chats, now),
    });
    outage.notification = notification;
    this.#rememberOpen(notification);
    await callSafely(this.#deps.hooks.notification, notification, (error, tap) =>
      this.#hookError(error, tap),
    );
  }

  /**
   * Ends the outages of locations whose printers answer again: once all of them do, or
   * `OUTAGE_WINDOW_MS` after the first did. Their people hear which printers are back, the outage
   * notice closes (`online`), and a printer still down then gets its own offline notice. An outage
   * notice left open by an earlier run of the server closes once a printer of its location answers.
   */
  async #settleOutages(): Promise<void> {
    const now = this.#deps.clock.now();
    const online = (id: string) => this.#entries.get(id)?.snapshot.connection === 'online';
    for (const [locationId, outage] of this.#outages) {
      const about = outage.notification;
      if (about === null) continue;
      const back = outage.printerIds.filter(online);
      if (back.length === 0) continue;
      outage.backSince ??= now;
      const waited = now.getTime() - outage.backSince.getTime() >= OUTAGE_WINDOW_MS;
      if (back.length < outage.printerIds.length && !waited) continue;
      this.#outages.delete(locationId);
      for (const id of outage.printerIds) {
        const entry = this.#entries.get(id);
        if (entry !== undefined && !online(id)) entry.offlineNotified = false;
      }
      const names = back.flatMap((id) => this.#entries.get(id)?.printer.name ?? []);
      await this.#notifyBack('printers_reachable', about, {
        printerId: null,
        printerName: about.printerName,
        reason: locationId,
        detail: names.join(', '),
      });
      await this.#closeOpen(null, [{ id: about.id, reason: 'online' }]);
    }
    const tracked = new Set([...this.#outages.values()].map((outage) => outage.notification?.id));
    const left = (this.#openNotifications.get(null) ?? []).filter(
      (notification) =>
        notification.kind === 'printers_unreachable' &&
        !tracked.has(notification.id) &&
        [...this.#entries.values()].some(
          (entry) =>
            entry.printer.location.id === notification.reason &&
            entry.snapshot.connection === 'online',
        ),
    );
    await this.#closeOpen(
      null,
      left.map((notification) => ({ id: notification.id, reason: 'online' })),
    );
  }

  /**
   * Tells the people an offline notice reached, in their private chats, that the printers are back
   * (`printer_online`, `printers_reachable`): one message per return, without a sound.
   */
  async #notifyBack(
    kind: NotificationKind,
    about: FarmNotification,
    subject: Pick<FarmNotification, 'printerId' | 'printerName' | 'reason' | 'detail'>,
  ): Promise<void> {
    const route = routeOf(kind, null, { printing: false });
    const notification = await this.#deps.store.addNotification({
      kind,
      ...subject,
      hold: null,
      bed: null,
      blockId: null,
      recipientIds: about.recipientIds,
      toGroupChats: false,
      toPrivateChats: route.shelf !== 'log' && about.toPrivateChats,
      privateChatIds: about.privateChatIds ?? null,
      locationIds: about.locationIds ?? null,
      createdAt: this.#deps.clock.now(),
      closedAt: null,
      closedReason: null,
      shelf: route.shelf,
      held: false,
      deliverAt: null,
    });
    await callSafely(this.#deps.hooks.notification, notification, (error, tap) =>
      this.#hookError(error, tap),
    );
  }

  async #open(
    printer: StoredPrinter,
    sightLost: SightLoss,
    waitingSince: Date | null = null,
    warnings: WarningTracker = new WarningTracker(),
    bedBefore?: BedState['applied'],
  ): Promise<Entry> {
    const secret = await this.#deps.store.getSecret(printer.id);
    const adapter = this.#deps.adapters(printer, secret);
    const entry: Entry = {
      resolved: null,
      bed: {
        ...NO_BED_STATE,
        applied: { checkOn: false, limits: { controlledMm: 0, quickMm: 0 } },
      },
      printer,
      adapter,
      unsubscribe: () => {},
      snapshot: emptySnapshot(),
      runtime: {
        mode: printer.mode,
        needsCheck: printer.needsCheck,
        everConnected: printer.everConnected,
        plateCleared: printer.plateCleared,
        lastJobState: printer.lastJobState,
        lastJobFile: printer.lastJobFile,
        lastKlippy: printer.lastKlippy,
        finishedAt: printer.finishedAt,
        pause: printer.pause,
        manualBy: printer.manualBy,
        lastControlAt: printer.lastControlAt,
        restartAfterPrint: printer.restartAfterPrint,
        filamentOut: printer.filamentOut,
        filamentOutTool: printer.filamentOutTool ?? null,
        emptied: printer.emptied ?? null,
        repair: printer.repair ?? null,
      },
      capabilities: [],
      cameras: [],
      farmWebcams: null,
      offlineSince: null,
      logged: { check: undefined, offline: undefined },
      offlineNotified: false,
      offlineNotice: null,
      klipperStop: null,
      restartChange: null,
      unreachableSince: null,
      leftOnSince: null,
      preparation: null,
      startEndsAt: null,
      queuedAction: null,
      printTimeS: null,
      repeat: this.#repeats.get(printer.id) ?? null,
      spoolRunout: null,
      spoolReplacedAt: null,
      resumedPause: null,
      farmConfig: null,
      sightLost,
      waitingSince,
      temperatures: new TemperatureHistory(),
      warnings,
      spoolman: null,
      spoolmanCheck: null,
      spoolmanChecking: Promise.resolve(),
      heldSpools: new Set(),
      spoolHistory: Promise.resolve(),
      toolMacros: null,
      toolReadings: new Map(),
      toolReports: { seen: 0, outdated: 0 },
      queue: Promise.resolve(),
      waitingEvents: 0,
      retired: false,
    };
    this.#trackWaiting(entry);
    // A Spoolman spool is recorded when the printer reports it; a filament entered by hand, now.
    if (printer.manualFilament !== null) this.#recordByHand(entry);
    entry.bed.applied = this.#bedSettings(entry);
    const bedLoaded = await this.#loadBedMeasurements(entry);
    // A printer that is opened again may now resolve to other bed settings (a new profile, say) while
    // a bed warning is open: handle that as a change of the settings, not silently. At a start the
    // open warning is judged again by the settings in force, which may have changed since it opened;
    // with the check off, or without the measurements to judge by, it stays as it was.
    const bedChanged =
      bedBefore !== undefined
        ? await this.#applyBedSettings(entry, bedBefore)
        : bedLoaded &&
          entry.bed.applied.checkOn &&
          (await this.#applyBedSettings(entry, entry.bed.applied, true));
    if (bedChanged) await this.#publish(entry);
    // After a restart the printer's read of its spool may come late or time out: until it reports,
    // the printer shows the spool it had, as the farm's Spoolman lists it. Queued before the
    // printer's events, so its own report always comes after and wins.
    const storedSpool = printer.spoolmanSpoolId;
    if (storedSpool !== null && printer.manualFilament === null) {
      void this.#enqueue(entry, async () => {
        const reading = await this.#farmReading(storedSpool).catch(() => null);
        if (reading === null || entry.spoolman !== null || entry.retired) return;
        entry.spoolman = reading;
        await this.#publish(entry);
      }).catch((error: unknown) => this.#hookError(error, 'spool-restore'));
    }
    if (toolsOf(entry).some(({ spoolId }) => spoolId !== null)) {
      void this.#enqueue(entry, async () => {
        await this.#readTools(entry);
        if (!entry.retired) await this.#publish(entry);
      }).catch((error: unknown) => this.#hookError(error, 'spool-restore'));
    }
    entry.unsubscribe = adapter.subscribe((event) => {
      const arrivedAt = this.#deps.clock.now();
      entry.waitingEvents++;
      const report = event.type === 'tool_spools' ? ++entry.toolReports.seen : 0;
      const handle = async (): Promise<void> => {
        if (entry.retired) return;
        if (event.type === 'snapshot') {
          // A new connection reads the farm's webcam entries afresh, and announces them then.
          if (event.snapshot.connection !== 'online') entry.farmWebcams = null;
          this.#observeSnapshot?.(entry.printer.id, event.snapshot);
          await this.#onSnapshot(entry, event.snapshot);
        } else if (event.type === 'capabilities') {
          entry.capabilities = [...event.capabilities].sort();
          entry.bed.capabilitiesKnown = true;
          await this.#publish(entry);
          // The adapter reports capabilities each time the printer connects, so a printer whose
          // `[spoolman]` section was fixed and Moonraker restarted is checked again (M2a R2a).
          if (entry.capabilities.includes('spoolman')) {
            // Not awaited: asking the printer's Spoolman must not hold up its other events.
            entry.spoolmanChecking = this.checkSpoolman(entry.printer.id).catch((error: unknown) =>
              this.#hookError(error, 'spoolman-check'),
            );
          }
        } else if (event.type === 'cameras') {
          const before = entry.farmWebcams;
          if (before === null || !sameFarmWebcams(before, event.farmWebcams)) {
            entry.farmWebcams = event.farmWebcams;
            void callSafely(
              this.#deps.hooks.farmWebcamsChanged,
              { printerId: entry.printer.id, webcams: event.farmWebcams },
              (error, tap) => this.#hookError(error, tap),
            );
          }
          if (sameCameras(entry.cameras, event.cameras)) return;
          entry.cameras = event.cameras;
          await this.#publish(entry);
        } else if (event.type === 'temperature_history') {
          entry.temperatures.backfill(this.#deps.clock.now(), event.intervalS, event.series);
        } else if (event.type === 'bed_mesh') {
          await this.#onBedMesh(entry, event.reading);
        } else if (event.type === 'console') {
          const touch = probedAt(event.line);
          if (touch !== null) {
            void callSafely(
              this.#deps.hooks.printerProbed,
              { printerId: entry.printer.id, ...touch },
              (error, tap) => this.#hookError(error, tap),
            );
            return;
          }
          if (printPrepared(event.line)) {
            entry.preparation = {
              at: this.#deps.clock.now(),
              targets: heaterTargets(entry.snapshot),
            };
            await this.#publish(entry);
            return;
          }
          const action = actionFromConsole(event.line);
          if (action !== null) {
            // Not awaited: acting on a plate runs on this printer's queue, which this event holds.
            void callSafely(
              this.#deps.hooks.serviceAction,
              { printerId: entry.printer.id, action, by: null },
              (error, tap) => this.#hookError(error, tap),
            );
            return;
          }
          const versionId = announcedVersion(event.line);
          if (versionId === null) return;
          const announcement = { printerId: entry.printer.id, versionId };
          await callSafely(this.#deps.hooks.printAnnounced, announcement, (error, tap) =>
            this.#hookError(error, tap),
          );
        } else if (event.type === 'tool_spools') {
          if (report <= entry.toolReports.outdated) return;
          const before = toolsOf(entry);
          const active = entry.printer.spoolmanSpoolId;
          const tools = toolsAfterReport(before, event.spools, active);
          if (JSON.stringify(tools) === JSON.stringify(before)) return;
          // What a person said about the printer before it was seen with tools says nothing of them.
          if (before.length === 0) await this.#endUnlinked(entry);
          await this.#saveTools(entry, tools);
          this.#recordSpools(entry, 'printer');
          await this.#publish(entry);
        } else if (event.type === 'spool') {
          const before = entry.spoolman?.id ?? null;
          const active = { before: entry.printer.spoolmanSpoolId, now: event.spool?.id ?? null };
          entry.spoolman = this.#corrected(entry, event.spool);
          await this.#rememberSpool(entry, active.now);
          const unlinked =
            (entry.printer.untracked ?? null) !== null || entry.runtime.emptied !== null;
          // No spool while the printer is empty or untracked is the echo of the farm's own clearing
          // (untracked filament design 7.9); a spool ends both (5.6, 6.4).
          if (event.spool !== null && unlinked) await this.#endUnlinked(entry);
          const tool = activeToolOf(entry);
          await this.#saveTools(entry, toolsAfterActive(toolsOf(entry), { ...active, tool }));
          if (event.spool !== null || !unlinked)
            this.#recordSpools(
              entry,
              'printer',
              event.spool === null
                ? null
                : { id: event.spool.id, filamentId: event.spool.filamentId },
            );
          await this.#publish(entry);
          // A check that could not decide runs again, as does one after the spool changed.
          const undecided = entry.spoolmanCheck === null || entry.spoolmanCheck === 'unknown';
          if (
            event.spool !== null &&
            entry.capabilities.includes('spoolman') &&
            (undecided || event.spool.id !== before)
          ) {
            entry.spoolmanChecking = this.checkSpoolman(entry.printer.id).catch((error: unknown) =>
              this.#hookError(error, 'spoolman-check'),
            );
          }
        }
      };
      this.#enqueue(entry, async () => {
        entry.waitingEvents--;
        const startedAt = this.#deps.clock.now();
        try {
          await handle();
        } finally {
          this.#observeEvent?.({
            printerId: entry.printer.id,
            type: event.type,
            arrivedAt,
            startedAt,
            endedAt: this.#deps.clock.now(),
          });
        }
      }).catch((error: unknown) => this.#hookError(error, 'farm-runtime'));
    });
    this.#entries.set(printer.id, entry);
    adapter.start();
    return entry;
  }

  async #close(entry: Entry): Promise<void> {
    entry.unsubscribe();
    await entry.adapter.stop();
  }

  /**
   * Takes a service job out of a snapshot (M2c ruling R9): the job a service file runs is no print,
   * so the printer stays as it was before it: a plate that waited waits on, nothing is latched and
   * no run follows it. Returns the snapshot to work with and the action to raise: the action of a
   * service file that has just started printing, or that is seen finished in a live transition
   * (a second-long job can end between two snapshots); null otherwise.
   */
  #withoutServiceJob(
    entry: Entry,
    snapshot: PrinterSnapshot,
  ): { snapshot: PrinterSnapshot; raise: ServiceAction | null } {
    const { job } = snapshot;
    // The job of an offline printer is what it last reported, and hides in the same way.
    const live = snapshot.connection === 'online' && snapshot.klippy === 'ready';
    const seen = this.#serviceJobs.get(entry.printer.id) ?? {
      file: null,
      last: null,
      watching: false,
    };
    this.#serviceJobs.set(entry.printer.id, seen);
    // Whether a live snapshot came before this one on the same connection. The first one after a
    // connect or a restart shows whatever job the printer last had, which is stale news.
    const watching = seen.watching;
    seen.watching = live;
    const name = job.state === 'standby' ? null : job.filename;
    const running = job.state === 'printing' || job.state === 'paused';
    let action = name === null ? undefined : this.#servicePaths?.(entry.printer.id).get(name);
    if (
      action === undefined &&
      name !== null &&
      !running &&
      !watching &&
      this.#ownFile?.(entry.printer.id, name) !== true
    ) {
      // After a restart the records may not name a file any more (switched off, renamed with the
      // language), yet the printer still reports its finished job: a file named like one of ours
      // is a service job then, never a print that ended while the manager was away. A file the
      // manager recorded as a person's own at that path stays a print.
      action = serviceActionNamed(name);
    }
    // The printer goes on reporting a job that has ended until the next one starts, and its file
    // may be gone by then: switched off, or named in another language.
    const leftover = name !== null && !running && name === seen.file;
    if (action === undefined && !leftover) {
      // Another job ends the memory; a printer that stands by, or reports nothing yet, does not.
      if (name !== null) seen.file = null;
      if (live) seen.last = null;
      return { snapshot, raise: null };
    }
    let raise: ServiceAction | null = null;
    if (action !== undefined) {
      // What this job showed the last time, if it is the job of the snapshot before.
      const before = seen.file === name ? seen.last : null;
      const going = before === 'printing' || before === 'paused';
      if (live) {
        if (running) {
          raise = going ? null : action;
        } else if (job.state === 'complete') {
          // Seen finished without a sight of it running: it ran and ended between two snapshots.
          raise = going || before === 'complete' || !watching ? null : action;
        }
        seen.last = job.state;
      }
      seen.file = name;
    }
    // What the printer showed before, as it would be without the service job. A print last seen
    // printing stays so: the end it missed is for the reconciliation to settle, not for a fake abort.
    // Right after a restart that is the ended job kept at the stop; one still running then is not
    // brought back, since nobody saw it end.
    const { sightLost } = entry;
    const kept = sightLost?.reason === 'restart' ? sightLost.before?.job : undefined;
    const ended = kept !== undefined && kept.state !== 'printing' && kept.state !== 'paused';
    const shown = ended ? { ...entry.snapshot.job, ...kept } : entry.snapshot.job;
    return { snapshot: { ...snapshot, job: shown }, raise };
  }

  async #onSnapshot(entry: Entry, reported: PrinterSnapshot): Promise<void> {
    const { snapshot: shown, raise } = this.#withoutServiceJob(entry, reported);
    const snapshot = ownPauseCause(shown, sensedEntry(entry));
    if (raise !== null) {
      // Not awaited: acting on a plate runs on this printer's queue, which this snapshot holds.
      void callSafely(
        this.#deps.hooks.serviceAction,
        { printerId: entry.printer.id, action: raise, by: null },
        (error, tap) => this.#hookError(error, tap),
      );
    }
    const previous = entry.runtime;
    const previousConnection = entry.snapshot.connection;
    const now = this.#deps.clock.now();
    const lost = entry.sightLost;
    // After a clean restart an idle printer is asked what happened on it meanwhile (spec 4.1.4).
    const trailNow =
      lost?.reason === 'restart' &&
      lost.before?.trail !== undefined &&
      decidesSight(snapshot) &&
      !plateInUse(snapshot)
        ? await this.#readTrail(entry, START_TRAIL_MS)
        : undefined;
    let next = applySnapshot(
      previous,
      snapshot,
      lost === null
        ? null
        : {
            reason: lost.reason,
            lostMs: lost.since === null ? null : now.getTime() - lost.since.getTime(),
            before: lost.before,
            limits: this.#linkLossLimits(entry),
            ...(trailNow === undefined ? {} : { trailNow }),
          },
      sensedEntry(entry),
    );
    if (decidesSight(snapshot)) {
      const { sensorTools = {} } = entry.printer;
      await this.#saveTools(entry, foldToolMarks(toolsOf(entry), snapshot, sensorTools));
    }
    if (trailNow !== undefined) entry.restartChange = trailChange(lost?.before?.trail, trailNow);
    // Only a ready Klipper's job data decides (spec 4.1.4); a loss stays open until then, and a second
    // drop meanwhile does not restart it.
    if (decidesSight(snapshot)) {
      entry.sightLost = null;
    } else if (
      lost === null &&
      previousConnection === 'online' &&
      snapshot.connection !== 'online'
    ) {
      entry.sightLost = { reason: 'reconnected', since: now, before: entry.snapshot };
    }
    // A plate that stops being clear holds a print that has just ended (spec 4.1.8), unless its own
    // code took the parts off (repeated G-code design 5.3).
    const clearedItself =
      previous.plateCleared &&
      !next.plateCleared &&
      next.lastJobState === 'complete' &&
      entry.repeat?.clears === true &&
      entry.repeat.path === snapshot.job.filename;
    if (clearedItself) next = { ...next, plateCleared: true };
    else if (previous.plateCleared && !next.plateCleared) {
      next = { ...next, finishedAt: this.#deps.clock.now() };
    }
    const pause = stepPause(previous, next, snapshot, now);
    next = pause.runtime;
    // The view and later folds see the kept cause; `observeSnapshot` heard the printer's own words.
    entry.snapshot = withPauseCause(snapshot, next.pause);
    entry.runtime = next;
    if (
      snapshot.connection === 'online' &&
      (snapshot.klippy === 'shutdown' || snapshot.klippy === 'error') &&
      snapshot.stateMessage !== null
    ) {
      entry.klipperStop = snapshot.stateMessage.trim();
    } else if (next.lastJobState === 'printing' && previous.lastJobState !== 'printing') {
      if (previous.lastJobState !== 'paused') entry.klipperStop = null;
    }
    if (lost?.reason === 'restart' && decidesSight(snapshot)) {
      entry.preparation ??= lost.before?.preparation ?? null;
    }
    entry.preparation = preparationAfter(entry.preparation, snapshot, now);
    // Readings only mean something while Klipper runs; otherwise they are what Moonraker cached.
    if (snapshot.connection === 'online' && snapshot.klippy === 'ready') {
      entry.temperatures.record(this.#deps.clock.now(), snapshot);
    } else if (snapshot.connection === 'online' && snapshot.klippy !== null) {
      entry.temperatures.klipperDown(this.#deps.clock.now());
    } else {
      entry.temperatures.stopHolding();
    }
    if (!sameStored(previous, next)) {
      await this.#deps.store.saveRuntime(entry.printer.id, storedRuntime(next));
    }
    // A print that starts on a plate that waited means a person cleared it (spec 4.2.12), even
    // without saying so in the app. On a printer in service that is a visit (2.1.8), which also
    // ends "on my way" (4.8.6a), as pressing "Cleared" would.
    // A paused print that goes on means a person did what it waited for, such as a new spool after
    // a runout: a visit as well.
    const resumed = previous.lastJobState === 'paused' && next.lastJobState === 'printing';
    const visit =
      ((!previous.plateCleared && next.plateCleared) || resumed) && next.mode !== 'out_of_service';
    if (visit) await this.#recordVisit([entry.printer.location.id]);
    const cleared =
      !previous.plateCleared && next.plateCleared
        ? await this.#recordAction(entry, 'plate_cleared', { userId: null, via: 'printer' })
        : null;
    // A print that resumes after a pause is no new start (spec 4.8.10).
    const started =
      next.lastJobState === 'printing' &&
      previous.lastJobState !== 'printing' &&
      previous.lastJobState !== 'paused' &&
      next.mode !== 'out_of_service';
    if (started) {
      this.#lastPrintStarts.set(entry.printer.location.id, now);
      await this.#deps.store.saveLastPrintStartAt(entry.printer.location.id, now);
      // A person may have set a tool's spool in the printer's interface, which tells nobody.
      if (entry.capabilities.includes('spoolman')) this.#recordSpools(entry, 'printer');
    }
    const raised = await this.#trackWarnings(entry, snapshot);
    if (!entry.retired) {
      await this.#stepLeftOn(entry);
      await this.#stepPausedHeat(entry);
      await this.#closeNozzleReset(entry);
    }
    await this.#publish(entry);
    if (visit) await this.#cameOnMyWay([entry.printer.location.id]);
    // The plate it cleared held parts, which land now as good (M2c spec 9.2). Listeners do not
    // hold up the printer's next snapshot.
    if (!previous.plateCleared && next.plateCleared) {
      void callSafely(
        this.#deps.hooks.plateCleared,
        { printers: [{ id: entry.printer.id, outcome: 'good' }], by: null, via: 'printer' },
        (error, tap) => this.#hookError(error, tap),
      );
    }
    if (cleared !== null) void this.#actionsRecorded([cleared]);

    if (newCheck(previous, next)) {
      await this.#notify(entry, 'needs_check');
    }
    const finished =
      !clearedItself &&
      next.lastJobState !== previous.lastJobState &&
      (previous.lastJobState === 'printing' || previous.lastJobState === 'paused') &&
      next.lastJobState !== null
        ? FINISH_NOTIFICATIONS[next.lastJobState]
        : undefined;
    if (finished !== undefined) {
      await this.#notify(entry, finished);
    }
    if (pause.ended !== null) {
      const { cause, since } = pause.ended;
      try {
        const event = { condition: 'paused', subject: cause } as const;
        await this.#deps.store.addLogEvent(entry.printer.id, event, since, now);
      } catch (error) {
        this.#hookError(error, 'printer-log');
      }
      // Filament is back and the print goes on: the spool may have been replaced (spec 4.5.16).
      if (cause === 'runout' && next.lastJobState === 'printing') {
        void callSafely(
          this.#deps.hooks.runoutResumed,
          { printerId: entry.printer.id, pausedSince: since },
          (error, tap) => this.#hookError(error, tap),
        );
      }
    }
    if (pause.began) await this.#notifyPause(entry);
    if (
      lost === null &&
      next.lastKlippy === 'ready' &&
      previous.lastKlippy !== null &&
      previous.lastKlippy !== 'ready'
    ) {
      try {
        const event = { condition: 'klipper_restarted', subject: null } as const;
        await this.#deps.store.addLogEvent(entry.printer.id, event, now, now);
      } catch (error) {
        this.#hookError(error, 'printer-log');
      }
    }
    if (previousConnection === 'online' && snapshot.connection === 'unreachable') {
      entry.unreachableSince = this.#deps.clock.now();
    } else if (snapshot.connection === 'online') {
      entry.unreachableSince = null;
      // Coming back closes the offline notification (`online`) and tells its people so.
      const told = entry.offlineNotice;
      entry.offlineNotified = false;
      entry.offlineNotice = null;
      if (told !== null) {
        await this.#notifyBack('printer_online', told, {
          printerId: entry.printer.id,
          printerName: entry.printer.name,
          reason: null,
          detail: null,
        });
      }
      if (previousConnection !== 'online') await this.#settleOutages();
    }
    await this.#notifyOfflineDue(entry);
    for (const warning of raised) {
      if (WARNING_CONDITIONS[warning.condition].notifies) {
        await this.#notify(entry, 'printer_warning', warning.condition);
      }
    }
  }

  /**
   * Opens and closes the printer's warnings in its error log. A warning that could not be written
   * stays unopened, so the next snapshot tries again; a storage error goes to the error handler and
   * never stops the snapshot. Returns the warnings that began and were written.
   */
  async #trackWarnings(entry: Entry, snapshot: PrinterSnapshot): Promise<PrinterWarning[]> {
    const now = this.#deps.clock.now();
    const change = entry.warnings.update(now, detectWarnings(snapshot, this.#healthLimits(entry)));
    for (const warning of change.cleared) {
      try {
        await this.#deps.store.clearWarning(warning.id, now);
      } catch (error) {
        this.#hookError(error, 'printer-log');
      }
    }
    const raised: PrinterWarning[] = [];
    for (const warning of change.raised) {
      try {
        const id = await this.#deps.store.addWarning(entry.printer.id, warning, now);
        entry.warnings.open(warning, id, now);
        raised.push(warning);
      } catch (error) {
        this.#hookError(error, 'printer-log');
      }
    }
    return raised;
  }

  /**
   * Reads what the store knows of the printer's bed measurements, so the previous quick mesh and the
   * latest numbers survive a restart. A store that cannot answer leaves them empty.
   */
  async #loadBedMeasurements(entry: Entry): Promise<boolean> {
    try {
      const { done } = await this.#deps.store.latestBedMeasurements(entry.printer.id);
      const limits = entry.bed.applied.limits;
      entry.bed.previousQuick = done.quick?.matrix ?? null;
      entry.bed.latest = {
        quick: bedSummary(done.quick, limits.quickMm),
        controlled: bedSummary(done.controlled, limits.controlledMm),
      };
      return true;
    } catch (error) {
      this.#hookError(error, 'bed-measurements');
      return false;
    }
  }

  #bedAvailability(entry: Entry): BedLevelAvailability {
    if (!entry.bed.capabilitiesKnown) return 'unknown';
    if (!entry.capabilities.includes('bed_mesh')) return 'no_bed_mesh';
    return entry.capabilities.includes('bed_probe') ? 'available' : 'no_probe';
  }

  /**
   * Handles a bed mesh the printer reported (bed level spec 4 and 13.4). A fresh mesh becomes a
   * quick measurement and may open or close the bed warning; a loaded profile, a cleared mesh and
   * the farm's own run are left out. Nothing is recorded while the check is off or the printer
   * cannot take part. This only reads: no command reaches the printer.
   */
  async #onBedMesh(entry: Entry, reading: BedMeshReading): Promise<void> {
    if (!this.#bedSettings(entry).checkOn || this.#bedAvailability(entry) !== 'available') return;
    const verdict = classifyMeshUpdate(reading, {
      previousQuick: entry.bed.previousQuick,
      ownRunActive: entry.bed.ownRunActive,
    });
    const deviation = deviationMm(reading.matrix);
    if (!verdict.record || deviation === null) return;
    const limitMm = limitFor('quick', this.#bedSettings(entry).limits);
    const startedAt = this.#deps.clock.now();
    const { heaters } = entry.snapshot;
    const measurement: Omit<BedMeasurement, 'id'> = {
      printerId: entry.printer.id,
      kind: 'quick',
      outcome: 'done',
      trigger: null,
      startedAt,
      durationS: null,
      bedTemperatureC: heaters.find((heater) => heater.kind === 'bed')?.temperature ?? null,
      nozzleTemperatureC: heaters.find((heater) => heater.kind === 'extruder')?.temperature ?? null,
      matrix: reading.matrix,
      min: reading.min,
      max: reading.max,
      deviationMm: deviation,
      limitMm,
      error: null,
    };
    await this.#deps.store.addBedMeasurement(measurement);
    entry.bed.previousQuick = reading.matrix;
    entry.bed.latest = {
      ...entry.bed.latest,
      quick: { at: startedAt, deviationMm: deviation, limitMm },
    };
    const opened = await this.#stepBedWarning(entry, {
      kind: 'quick',
      deviationMm: deviation,
      limitMm,
    });
    await this.#publish(entry);
    if (opened !== null) await this.#notify(entry, 'printer_warning', 'bed_out_of_level', opened);
  }

  /**
   * Notes a change of the printer's bed level switch or limits. Switching the check off closes an
   * open bed warning without a notification; a changed limit, or the check switched on, judges the
   * latest controlled and quick results again (`#judgeBedAgain`). Returns whether anything the view
   * shows changed. `before` is what the printer judged by until now, when that is not what its entry
   * holds (a printer opened again); `always` judges again even with the settings unchanged.
   */
  async #applyBedSettings(
    entry: Entry,
    before: BedState['applied'] = entry.bed.applied,
    always = false,
  ): Promise<boolean> {
    const now = this.#bedSettings(entry);
    entry.bed.applied = now;
    const changed = !sameBedSettings(before, now);
    if (!now.checkOn) {
      await this.#closeBedWarning(entry);
      return changed;
    }
    if (!changed && !always) return false;
    return (await this.#judgeBedAgain(entry)) || changed;
  }

  /**
   * Judges the printer's latest controlled and quick results by the limits in force, as if they had
   * just been measured (`bedWarningDue`): the bed warning opens with its notification, closes
   * silently, or stays with the measurement and limit it stands on now in its words. The latest
   * results take the limits they are judged by. Returns whether anything the view shows changed;
   * it publishes before it notifies.
   */
  async #judgeBedAgain(entry: Entry): Promise<boolean> {
    const { limits } = entry.bed.applied;
    const { quick, controlled } = entry.bed.latest;
    const latest = {
      quick: quick === null ? null : { ...quick, limitMm: limits.quickMm },
      controlled: controlled === null ? null : { ...controlled, limitMm: limits.controlledMm },
    };
    let changed =
      quick?.limitMm !== latest.quick?.limitMm ||
      controlled?.limitMm !== latest.controlled?.limitMm;
    entry.bed.latest = latest;
    const due = bedWarningDue(latest, limits);
    const open = entry.warnings.list().find((warning) => warning.condition === 'bed_out_of_level');
    if (due === null) {
      if (open === undefined) return changed;
      await this.#closeBedWarning(entry);
      return true;
    }
    if (open === undefined) {
      const opened = await this.#openBedWarning(entry, due);
      if (opened === null) return changed;
      await this.#publish(entry);
      await this.#notify(entry, 'printer_warning', 'bed_out_of_level', opened);
      return true;
    }
    const revision = bedWarningRevision(open, due);
    if (revision !== null) {
      await this.#reviseBedWarning(entry, open, revision);
      changed = true;
    }
    return changed;
  }

  /**
   * Lets a measurement open, upgrade or close the printer's bed warning (`stepBedWarning`). Returns
   * the numbers for the notification when a warning opened, else null; only an opened warning
   * notifies.
   */
  async #stepBedWarning(
    entry: Entry,
    measurement: { kind: BedMeasurementKind; deviationMm: number; limitMm: number },
  ): Promise<BedNotice | null> {
    const open = entry.warnings.list().find((warning) => warning.condition === 'bed_out_of_level');
    const origin = open?.subject === 'controlled' ? 'controlled' : 'quick';
    const action = stepBedWarning(open === undefined ? null : { origin }, measurement);
    if (action === 'close') {
      await this.#closeBedWarning(entry);
    } else if (action === 'upgrade' && open !== undefined) {
      const revision = bedWarningRevision(open, measurement);
      if (revision !== null) await this.#reviseBedWarning(entry, open, revision);
    } else if (action === 'open') {
      return this.#openBedWarning(entry, measurement);
    }
    return null;
  }

  /** Raises a bed warning that stands on `measurement`; returns it for the notification, or null when the log cannot take it. */
  async #openBedWarning(
    entry: Entry,
    measurement: { kind: BedMeasurementKind; deviationMm: number; limitMm: number },
  ): Promise<BedNotice | null> {
    const now = this.#deps.clock.now();
    const warning: PrinterWarning = {
      condition: 'bed_out_of_level',
      subject: measurement.kind,
      severity: WARNING_CONDITIONS.bed_out_of_level.severity,
      message: bedWarningMessage(measurement.deviationMm, measurement.limitMm),
      value: measurement.deviationMm,
    };
    try {
      const id = await this.#deps.store.addWarning(entry.printer.id, warning, now);
      entry.warnings.open(warning, id, now);
      return measurement;
    } catch (error) {
      this.#hookError(error, 'printer-log');
      return null;
    }
  }

  /** Changes the open bed warning in place: its id and the time it was raised stay. */
  async #reviseBedWarning(
    entry: Entry,
    open: OpenWarning,
    revision: WarningRevision,
  ): Promise<void> {
    entry.warnings.revise('bed_out_of_level', open.subject, revision);
    try {
      await this.#deps.store.reviseWarning(open.id, revision);
    } catch (error) {
      this.#hookError(error, 'printer-log');
    }
  }

  /** Ends the printer's open bed warning, if any, without telling anyone. */
  async #closeBedWarning(entry: Entry): Promise<void> {
    const open = entry.warnings.list().find((warning) => warning.condition === 'bed_out_of_level');
    if (open === undefined) return;
    entry.warnings.close('bed_out_of_level', open.subject);
    try {
      await this.#deps.store.clearWarning(open.id, this.#deps.clock.now());
    } catch (error) {
      this.#hookError(error, 'printer-log');
    }
  }

  /** Runs `task` after every earlier reload or change of the same printer has finished. */
  #runExclusive<T>(id: string, task: () => Promise<T>): Promise<T> {
    const run = (this.#exclusive.get(id) ?? Promise.resolve()).then(task);
    const tail = run.then(
      () => {},
      () => {},
    );
    this.#exclusive.set(id, tail);
    void tail.then(() => {
      if (this.#exclusive.get(id) === tail) this.#exclusive.delete(id);
    });
    return run;
  }

  /** Runs `task` in the printer's event queue, after every snapshot that arrived before it. */
  #enqueue<T>(entry: Entry, task: () => Promise<T>): Promise<T> {
    const run = entry.queue.then(task);
    entry.queue = run.then(
      () => {},
      () => {},
    );
    return run;
  }

  /**
   * Changes a printer's runtime in its queue. `before`, when given, runs in the same turn of the
   * queue with the runtime as it was, before the change is saved and published, so what it records
   * matches the change.
   */
  async #update(
    id: string,
    change: (runtime: PrinterRuntime) => PrinterRuntime,
    before?: (previous: PrinterRuntime, entry: Entry) => Promise<void>,
  ): Promise<PrinterView> {
    return this.#runExclusive(id, async () => {
      const entry = this.#entries.get(id);
      if (entry === undefined) throw new Error(`Unknown printer ${id}`);
      return this.#enqueue(entry, async () => {
        const previous = entry.runtime;
        await before?.(previous, entry);
        entry.runtime = change(previous);
        await this.#deps.store.saveRuntime(id, storedRuntime(entry.runtime));
        await this.#publish(entry);
        if (newCheck(previous, entry.runtime)) {
          await this.#notify(entry, 'needs_check');
        }
        if (previous.mode !== 'out_of_service' && entry.runtime.mode === 'out_of_service') {
          await this.#sentToRepair(entry);
        }
        return this.#view(entry);
      });
    });
  }

  /**
   * Starts the wait when the printer begins to need a person and ends it when it no longer does.
   * While the printer is offline nobody knows, so a wait that has begun goes on.
   */
  #trackWaiting(entry: Entry): void {
    const state = technicalState(entry.snapshot, entry.runtime);
    if (waitsForPerson({ needsCheck: entry.runtime.needsCheck, state })) {
      // After a restart a check starts the wait before any snapshot shows the pause it holds.
      entry.waitingSince ??= entry.runtime.pause?.since ?? this.#deps.clock.now();
    } else if (state !== 'offline') {
      entry.waitingSince = null;
    }
  }

  #view(entry: Entry): PrinterView {
    const now = this.#deps.clock.now().getTime();
    const startRemainingS =
      entry.startEndsAt === null
        ? null
        : Math.max(0, Math.round((entry.startEndsAt.getTime() - now) / 1000));
    const { job } = entry.snapshot;
    const times = entry.repeat === null ? null : passTimes(job, entry.repeat, entry.printTimeS);
    const remainingS =
      (times === null ? estimateRemainingS(job, entry.printTimeS) : times.printRemainingS) ??
      startRemainingS;
    const state = technicalState(entry.snapshot, entry.runtime);
    const { finishedAt, needsCheck } = entry.runtime;
    const coolingS = this.#settings(entry).coolingMin.value * 60;
    const cools =
      coolingS > 0 && state === 'awaiting_clear' && needsCheck === null && finishedAt !== null;
    return {
      id: entry.printer.id,
      name: entry.printer.name,
      tags: entry.printer.tags,
      place: entry.printer.place,
      location: entry.printer.location,
      power:
        entry.printer.power === null
          ? null
          : { ...entry.printer.power, cost: this.#settings(entry).startCost.value },
      profileId: entry.printer.profileId,
      photo: entry.printer.photo,
      hiddenTemperatureSeries: entry.printer.hiddenTemperatureSeries,
      hiddenCameras: entry.printer.hiddenCameras,
      filesFromPrinterId: entry.printer.filesFromPrinterId,
      mode: entry.runtime.mode,
      needsCheck: entry.runtime.needsCheck,
      state,
      snapshot: entry.snapshot,
      capabilities: entry.capabilities,
      cameras: entry.cameras,
      cameraAccess: this.#settings(entry).cameraAccess.value,
      remainingS,
      endsAt: remainingS === null ? null : new Date(now + remainingS * 1000),
      historyTotalS:
        remainingS === null && (times?.remainingS ?? null) === null ? null : entry.printTimeS,
      passes: times === null ? null : passesView(times, now),
      spoolRunout: runoutView(
        entry.spoolRunout,
        entry.snapshot.job,
        now,
        remainingS === null ? null : now + remainingS * 1000,
      ),
      farmConfig: entry.farmConfig,
      waitingSince: entry.waitingSince,
      pausedSince: entry.runtime.pause?.since ?? null,
      queuedAction: entry.queuedAction,
      filamentChange: this.#filamentChanges.get(entry.printer.id) ?? null,
      preparedUntil:
        entry.preparation !== null && this.#settings(entry).quirkScreenPrepares.value === 'on'
          ? new Date(entry.preparation.at.getTime() + PREPARATION_HEAT_MS)
          : null,
      manualBy: manualByOf(entry.runtime),
      restartAfterPrint: armedOf(entry.runtime),
      repair: entry.runtime.repair,
      filamentOut: entry.runtime.filamentOut,
      filamentOutTool: entry.runtime.filamentOutTool,
      sensorTools: entry.printer.sensorTools ?? {},
      empty: emptyOf(entry),
      pauseCause: this.#pauseCauseOf(entry),
      coolingUntil: cools ? new Date(finishedAt.getTime() + coolingS * 1000) : null,
      coolingS,
      warnings: entry.warnings.list(),
      bedLevel: this.#bedLevelView(entry),
      spool: spoolOf(entry),
      tools: toolViews(entry),
      untracked: entry.printer.untracked ?? null,
      untrackedLast: entry.printer.untrackedLast ?? null,
      spoolQuestion: this.#spoolQuestionOf(entry),
    };
  }

  /** "Spool replaced?" while it is open about the printer (spec 4.5.16), else null. */
  #spoolQuestionOf(entry: Entry): SpoolQuestion | null {
    const open = this.#openNotifications.get(entry.printer.id) ?? [];
    const question = open.find(({ kind }) => kind === 'spool_replaced_question');
    if (question === undefined) return null;
    const tool = /^T(\d+)$/.exec(question.detail ?? '')?.[1];
    const about = {
      since: question.createdAt,
      ...(tool === undefined ? {} : { tool: Number(tool) }),
    };
    if (question.reason === UNTRACKED_QUESTION) return { ...about, spoolId: null, untracked: true };
    return { ...about, spoolId: question.reason };
  }

  /** Why the print is paused: a filament change it waits for, else the cause kept for the pause. */
  #pauseCauseOf(entry: Entry): PauseCause | 'filament_change' | null {
    if (entry.runtime.pause === null) return null;
    const open = this.#openNotifications.get(entry.printer.id) ?? [];
    if (open.some(({ kind }) => kind === 'filament_change_needed')) return 'filament_change';
    return entry.runtime.pause.cause;
  }

  #bedLevelView(entry: Entry): BedLevelView {
    const { checkOn, limits } = this.#bedSettings(entry);
    const resolved = this.#resolved(entry).settings;
    const autoOn = checkOn && resolved.bedAutoMeasure.value === 'on';
    const intervalDays = resolved.bedIntervalDays.value;
    const last = entry.bed.latest.controlled;
    const ageDays =
      last === null ? null : (this.#deps.clock.now().getTime() - last.at.getTime()) / 86_400_000;
    return {
      enabled: checkOn,
      availability: this.#bedAvailability(entry),
      limitMm: limits.controlledMm,
      quickLimitMm: limits.quickMm,
      latest: entry.bed.latest,
      running: entry.bed.running,
      overdueDays:
        autoOn && ageDays !== null && ageDays > 2 * intervalDays ? Math.floor(ageDays) : null,
    };
  }

  async #publish(entry: Entry): Promise<void> {
    this.#trackWaiting(entry);
    await this.#logStretches(entry);
    await callSafely(this.#deps.hooks.printerUpdated, this.#view(entry), (error, tap) =>
      this.#hookError(error, tap),
    );
    await this.#settlePrinterNotifications(entry.printer.id);
  }

  /**
   * Tells the printer's log how long it waits for a check and is off the network (print history
   * spec, Data and API). A write that failed is tried again at the next change.
   */
  async #logStretches(entry: Entry): Promise<void> {
    if (entry.retired) return;
    const { logged, snapshot } = entry;
    const now = this.#deps.clock.now();
    const write = async (
      condition: PrinterLogStretch,
      open: { subject: string | null } | null,
      at: Date,
    ): Promise<boolean> => {
      try {
        await this.#deps.store.setLogStretch(entry.printer.id, condition, open, at);
        return true;
      } catch (error) {
        this.#hookError(error, 'printer-log');
        return false;
      }
    };
    const check = entry.runtime.needsCheck?.reason ?? null;
    if (check !== logged.check) {
      const written = await write('needs_check', check === null ? null : { subject: check }, now);
      logged.check = written ? check : undefined;
    }
    if (snapshot.connection === 'unreachable') entry.offlineSince ??= now;
    const since = entry.offlineSince;
    const lost =
      since !== null &&
      now.getTime() - since.getTime() > this.#settings(entry).linkLossIdleS.value * 1000;
    if (lost && logged.offline !== true) {
      logged.offline = (await write('offline', { subject: null }, since)) ? true : undefined;
    }
    if (snapshot.connection !== 'online') return;
    entry.offlineSince = null;
    if (logged.offline !== false) {
      logged.offline = (await write('offline', null, now)) ? false : undefined;
    }
  }

  /**
   * Closes the open notifications of printers that are gone: deleted while the manager ran, or
   * before it started, when a notification has lost its printer (its printer name stays). The
   * runtime calls this on start and every `holdCheckMs`, so a closing the store failed is tried
   * again.
   */
  async settleRemoved(): Promise<void> {
    for (const key of [...this.#openNotifications.keys()]) {
      if (key !== null && this.#entries.has(key)) continue;
      const open = this.#openNotifications.get(key) ?? [];
      // The farm's own notifications have no printer name, or name what they are about, such as a
      // location; the others lost their printer.
      const gone =
        key === null
          ? open.filter((n) => n.printerName !== '' && !NAMES_ITS_OWN.has(n.kind))
          : open;
      await this.#closeOpen(key, settlePrinter(gone, null));
    }
  }

  /** The open notifications of a kind about the farm rather than a printer. */
  openFarmNotifications(kind: NotificationKind): FarmNotification[] {
    return (this.#openNotifications.get(null) ?? []).filter((n) => n.kind === kind);
  }

  /** Keeps a stored notification that can close, so the state it describes is watched. */
  #rememberOpen(notification: FarmNotification): void {
    if (notification.closedAt !== null || !CLOSING_KINDS.includes(notification.kind)) return;
    const key = notification.printerId;
    this.#openNotifications.set(key, [...(this.#openNotifications.get(key) ?? []), notification]);
  }

  /** Closes the printer's open notifications whose state has ended. */
  async #settlePrinterNotifications(printerId: string): Promise<void> {
    const open = this.#openNotifications.get(printerId);
    const entry = this.#entries.get(printerId);
    if (open === undefined || open.length === 0 || entry === undefined) return;
    await this.#closeOpen(printerId, settlePrinter(open, printerState(entry)));
  }

  /**
   * Keeps the print blocks not lifted and not over, which the api reads, and closes the
   * notifications of blocks that ended. Until the first call the farm leaves block notifications
   * alone, so a restart does not close them before the blocks are read.
   */
  async setOpenBlocks(blocks: readonly OpenBlock[]): Promise<void> {
    this.#openBlocks = blocks;
    await this.#settleFarmNotifications();
  }

  /**
   * Closes the notifications of print blocks that ran out by now, against the blocks last kept: a
   * one-off block ends at its end time without anyone writing it. The runtime calls this every
   * `holdCheckMs`.
   */
  async settleBlocks(): Promise<void> {
    await this.#settleFarmNotifications();
  }

  async #settleFarmNotifications(): Promise<void> {
    const open = this.#openNotifications.get(null);
    if (open === undefined || open.length === 0) return;
    await this.#closeOpen(null, [
      ...settleFarm(open, this.hold() !== null),
      ...settleBlocks(open, this.#openBlocks, this.#deps.clock.now()),
    ]);
  }

  /**
   * Stores the closings, by reason, and tells the `notificationClosed` listeners of each one the
   * store closed. One the store had closed already is forgotten too. A closing the store fails
   * stays open here, so the next settle tries it again.
   */
  async #closeOpen(key: string | null, closings: Closing[]): Promise<void> {
    if (closings.length === 0) return;
    const at = this.#deps.clock.now();
    const byReason = new Map<CloseReason, string[]>();
    for (const { id, reason } of closings)
      byReason.set(reason, [...(byReason.get(reason) ?? []), id]);
    // Read before the store answers: a settle running alongside may forget them meanwhile.
    const open = this.#openNotifications.get(key) ?? [];
    for (const [reason, ids] of byReason) {
      let closed: string[];
      try {
        closed = await this.#deps.store.closeNotifications(ids, reason, at);
      } catch (error) {
        this.#hookError(error, 'notification-closing');
        continue;
      }
      const left = (this.#openNotifications.get(key) ?? []).filter(
        (notification) => !ids.includes(notification.id),
      );
      if (left.length === 0) this.#openNotifications.delete(key);
      else this.#openNotifications.set(key, left);
      for (const notification of open) {
        if (!closed.includes(notification.id)) continue;
        const settled = { ...notification, closedAt: at, closedReason: reason };
        const entry = key === null ? undefined : this.#entries.get(key);
        if (reason === 'resumed' && entry !== undefined) entry.resumedPause = settled;
        await callSafely(this.#deps.hooks.notificationClosed, settled, (error, tap) =>
          this.#hookError(error, tap),
        );
      }
    }
  }

  /** A filament change is said as one, to whoever hears of a pause; any other pause as a pause. */
  async #notifyPause(entry: Entry): Promise<void> {
    let change: PauseChangeNotice | undefined;
    try {
      change = await this.#deps.hooks.pauseChange.promise({ printer: this.#view(entry) });
    } catch (error) {
      this.#hookError(error, 'pause-change');
    }
    if (change === undefined) await this.#notify(entry, 'print_paused');
    else await this.#notify(entry, 'filament_change_needed', change.load);
  }

  async #notify(
    entry: Entry,
    kind: NotificationKind,
    condition: string | null = null,
    bed: BedNotice | null = null,
  ): Promise<FarmNotification> {
    const reason = this.#notificationReason(entry, kind, condition);
    const job = entry.runtime.lastJobState;
    const route = routeOf(kind, reason, { printing: job === 'printing' || job === 'paused' });
    const people = await this.#forControllers(
      kind,
      reason,
      null,
      await this.#chatsFor(route, entry.printer.location.id, null),
    );
    const { chats } = people;
    const now = this.#deps.clock.now();
    const notification = await this.#deps.store.addNotification({
      kind,
      printerId: entry.printer.id,
      printerName: entry.printer.name,
      reason,
      detail: this.#notificationDetail(entry, kind, reason),
      hold: null,
      bed,
      blockId: null,
      recipientIds: people.recipientIds,
      toGroupChats: groupChatsGet(route.shelf),
      toPrivateChats: route.shelf !== 'log',
      privateChatIds: chats.privateChatIds,
      locationIds: [entry.printer.location.id],
      createdAt: now,
      closedAt: null,
      closedReason: null,
      ...routedFields(route, chats, now),
    });
    this.#rememberOpen(notification);
    await callSafely(this.#deps.hooks.notification, notification, (error, tap) =>
      this.#hookError(error, tap),
    );
    // One raised while its state no longer holds, such as about a printer out of service, closes
    // at once.
    await this.#settlePrinterNotifications(entry.printer.id);
    return notification;
  }

  #notificationReason(
    entry: Entry,
    kind: NotificationKind,
    condition: string | null,
  ): string | null {
    if (kind === 'needs_check') return entry.runtime.needsCheck?.reason ?? null;
    if (kind === 'print_paused') return entry.runtime.pause?.cause ?? null;
    return condition;
  }

  /**
   * Klipper's own words for a failure, a cancel or a check that its stop caused (notifications plan
   * R14); null for every other notification.
   */
  #notificationDetail(entry: Entry, kind: NotificationKind, reason: string | null): string | null {
    if (kind === 'print_failed' || kind === 'print_cancelled') return entry.klipperStop;
    if (kind === 'needs_check' && (reason === 'emergency_stop' || reason === 'klipper_error')) {
      return entry.klipperStop;
    }
    // What the printer told of a change while the manager was off: a job, the config, Klipper.
    if (kind === 'needs_check' && reason === 'restart') return entry.restartChange;
    // The nozzle's temperature, which the message names (notifications design 7.4).
    if (kind === 'printer_warning' && reason === 'paused_hot_nozzle') {
      const nozzleC = pausedNozzleC(entry.snapshot);
      return nozzleC == null ? null : String(nozzleC);
    }
    return null;
  }

  /**
   * The private chats a routed notification reaches (notifications plan R5, R6): the people on site
   * when the route names them, the dispatchers and the person who acted. A `now` notification that
   * waits at night reaches only the people who asked to be woken, and is held for the next shift.
   * Without a way to tell who is on site, everyone it is for, as before routes. A route for the
   * person who acted, with nobody known, falls back to everyone it is for.
   */
  async #chatsFor(
    route: Route,
    locationId: string | undefined,
    actorId: string | null,
  ): Promise<RoutedChats> {
    if (route.shelf === 'log') return { privateChatIds: [], held: false };
    const people = new Set<string>();
    if (route.onSite) {
      const onSite = locationId === undefined ? [] : await this.#privateChatIds(locationId);
      if (onSite === null) return { privateChatIds: null, held: false };
      if (route.shelf === 'now' && onSite.length === 0 && !route.atNight) {
        return { privateChatIds: await this.#peopleOf('wakeOnFailure'), held: true };
      }
      // Whether a chat takes the shelf, such as "print finished", is its own routing's call.
      for (const id of onSite) people.add(id);
    }
    if (route.dispatchers) for (const id of await this.#peopleOf('dispatchers')) people.add(id);
    if (route.actor && actorId !== null) people.add(actorId);
    if (route.actor && actorId === null && !route.dispatchers && !route.onSite) {
      return { privateChatIds: null, held: false };
    }
    return { privateChatIds: [...people], held: false };
  }

  /**
   * Cuts the people of a pause or of heat left on to those who may control printers ({12.4bg}), in
   * the app and in private chats; every other notification keeps its people. Without a way to tell
   * who may, it keeps them too, so a pause is never told to nobody.
   */
  async #forControllers(
    kind: NotificationKind,
    reason: string | null,
    recipientIds: string[] | null,
    chats: RoutedChats,
  ): Promise<{ recipientIds: string[] | null; chats: RoutedChats }> {
    const resolve = this.#audiences?.controllers;
    if (!forControllers(kind, reason) || resolve === undefined) return { recipientIds, chats };
    let controllers: string[];
    try {
      controllers = await resolve();
    } catch (error) {
      this.#hookError(error, 'controllers');
      return { recipientIds, chats };
    }
    const may = (ids: string[]) => ids.filter((id) => controllers.includes(id));
    return {
      recipientIds: recipientIds === null ? controllers : may(recipientIds),
      chats: {
        ...chats,
        privateChatIds: chats.privateChatIds === null ? null : may(chats.privateChatIds),
      },
    };
  }

  async #peopleOf(which: keyof NotificationAudiences): Promise<string[]> {
    const people = this.#audiences?.[which];
    if (people === undefined) return [];
    try {
      return await people();
    } catch (error) {
      this.#hookError(error, which);
      return [];
    }
  }

  /**
   * The people on shift at a location now, whose private chats get a notification about one of its
   * printers that names no one (spec 4.8.9); null, for everyone's, without a way to tell.
   */
  async #privateChatIds(locationId: string): Promise<string[] | null> {
    if (this.#onShift === undefined) return null;
    try {
      return await this.#onShift(locationId, this.#deps.clock.now());
    } catch (error) {
      this.#hookError(error, 'on-shift');
      return null;
    }
  }

  /**
   * Tells the people who manage printers that this one went to repair, with its reasons, who sent it
   * and the note (clear-to-repair spec 7). The notification closes when the printer comes back and
   * stays as the record of the repair.
   */
  async #sentToRepair(entry: Entry): Promise<void> {
    const { repair } = entry.runtime;
    await this.announce(
      'sent_to_repair',
      repair === null || repair.reasons.length === 0 ? null : repair.reasons.join(','),
      { recipientIds: await this.#peopleOf('managers'), toGroupChats: false },
      {
        printer: { id: entry.printer.id, name: entry.printer.name },
        hold: { by: repair?.name ?? null, note: '', endsAt: null },
        detail: repair?.note ?? null,
      },
    );
  }

  /**
   * Stores and publishes a notification about the farm rather than one printer, such as a printer
   * database refusing an import. Without `audience` it goes to everyone and the group chats; a
   * print block names its recipients (H10). Private chats get it unless `toPrivateChats` is false;
   * one about a printer that names no one, or names its people with `followShifts`, only those of
   * the people on shift at its location.
   */
  async announce(
    kind: NotificationKind,
    reason: string | null = null,
    audience: {
      recipientIds: string[] | null;
      toGroupChats: boolean;
      toPrivateChats?: boolean;
      followShifts?: boolean;
    } = {
      recipientIds: null,
      toGroupChats: true,
    },
    about: {
      upload?: UploadNotice;
      printer?: { id: string; name: string };
      hold?: HoldNotice;
      /** The print block, for the `print_block_*` kinds; its set and changed ones close when it ends. */
      blockId?: string;
      /** The locations it is about when it names no printer, such as those a print block covers. */
      locationIds?: string[] | null;
      /** The run, for `run_needs_details`. */
      runId?: string;
      /** What the line adds, such as the note of a repair. */
      detail?: string | null;
      /** The person who acted: who started, sent or cleared; their chat gets what the route gives them. */
      actorId?: string | null;
      /** What a notification about the farm is about, such as an AI connection's name. */
      name?: string;
    } = {},
  ): Promise<FarmNotification> {
    const entry = about.printer === undefined ? undefined : this.#entries.get(about.printer.id);
    const locationId = entry?.printer.location.id;
    const job = entry?.runtime.lastJobState ?? null;
    const route = routeOf(kind, reason, { printing: job === 'printing' || job === 'paused' });
    const now = this.#deps.clock.now();
    let recipientIds = audience.recipientIds;
    let toGroupChats = audience.toGroupChats;
    let toPrivateChats = audience.toPrivateChats ?? true;
    let chats: RoutedChats;
    if (route.ownAudience) {
      chats = {
        privateChatIds:
          toPrivateChats &&
          (audience.recipientIds === null || audience.followShifts === true) &&
          locationId !== undefined
            ? await this.#privateChatIds(locationId)
            : null,
        held: false,
      };
    } else {
      chats = await this.#chatsFor(route, locationId, about.actorId ?? null);
      toGroupChats = toGroupChats && groupChatsGet(route.shelf);
      toPrivateChats = toPrivateChats && route.shelf !== 'log';
      // A dispatcher who hears of it in a chat sees it in the app too.
      if (recipientIds !== null && route.dispatchers) {
        recipientIds = [...new Set([...recipientIds, ...(await this.#peopleOf('dispatchers'))])];
      }
      ({ recipientIds, chats } = await this.#forControllers(kind, reason, recipientIds, chats));
    }
    const notification = await this.#deps.store.addNotification({
      kind,
      printerId: about.printer?.id ?? null,
      printerName: about.printer?.name ?? about.name ?? '',
      reason,
      detail: about.detail ?? null,
      hold: about.hold ?? null,
      bed: null,
      upload: about.upload ?? null,
      blockId: about.blockId ?? null,
      runId: about.runId ?? null,
      recipientIds,
      toGroupChats,
      toPrivateChats,
      privateChatIds: chats.privateChatIds,
      locationIds: locationId !== undefined ? [locationId] : (about.locationIds ?? null),
      createdAt: now,
      closedAt: null,
      closedReason: null,
      ...routedFields(route, chats, now),
    });
    // A kind that can close is watched from now on, such as `run_needs_details`.
    this.#rememberOpen(notification);
    await callSafely(this.#deps.hooks.notification, notification, (error, tap) =>
      this.#hookError(error, tap),
    );
    // A newer notification about the farm can end an older one, such as a switch of the scheduler.
    if (notification.printerId === null) await this.#settleFarmNotifications();
    return notification;
  }

  /**
   * Raises a notification about a printer unless one of the same kind is open about it already, so
   * a state that several things can cause is told once. Answers whether it raised. Everyone and the
   * group chats are told unless `audience` names the people.
   */
  async announceOnce(
    kind: NotificationKind,
    printer: { id: string; name: string },
    reason: string | null = null,
    audience: { recipientIds: string[] | null; toGroupChats: boolean; followShifts?: boolean } = {
      recipientIds: null,
      toGroupChats: true,
    },
    actorId: string | null = null,
    detail: string | null = null,
  ): Promise<boolean> {
    const open = this.#openNotifications.get(printer.id) ?? [];
    if (open.some((notification) => notification.kind === kind)) return false;
    await this.announce(kind, reason, audience, { printer, actorId, detail });
    return true;
  }

  /**
   * Closes the open notifications of one kind about a printer (null: about the farm) that `matches`
   * picks, all of them by default, for the reason given, and tells the `notificationClosed`
   * listeners. A closing the store fails stays open.
   */
  async closeAbout(
    kind: NotificationKind,
    printerId: string | null,
    reason: CloseReason,
    matches: (notification: FarmNotification) => boolean = () => true,
  ): Promise<void> {
    const open = (this.#openNotifications.get(printerId) ?? []).filter(
      (notification) => notification.kind === kind && matches(notification),
    );
    await this.#closeOpen(
      printerId,
      open.map(({ id }) => ({ id, reason })),
    );
  }

  #hookError(error: unknown, tapName: string): void {
    this.#onHookError?.(error, tapName);
  }

  /** Sets the farm's Spoolman, which `checkSpoolman` compares the printers' Spoolman with. */
  setSpoolman(directory: SpoolmanDirectory | null): void {
    this.#spoolman = directory;
  }

  /**
   * Checks that the printer uses the farm's Spoolman (M2a plan R2a): one spool the farm knows (the
   * printer's active spool, else the farm's spool with the lowest id) is read through the printer's
   * Spoolman and must have the same filament id and registration time. `other` opens the warning
   * `spoolman_mismatch` with a notification, and `same` closes it. A farm without a Spoolman, a
   * printer without one and a printer that cannot be asked give `unknown` and change nothing.
   */
  async checkSpoolman(printerId: string): Promise<SpoolmanCheck> {
    const entry = this.#entries.get(printerId);
    if (entry === undefined || entry.retired) return 'unknown';
    const directory = this.#spoolman;
    const read = entry.adapter.spoolmanSpool?.bind(entry.adapter);
    if (directory === null || read === undefined || !entry.capabilities.includes('spoolman')) {
      return 'unknown';
    }
    // Reading first: a directory may learn only now whether the farm has a Spoolman at all.
    const spools = await directory.spools();
    if (directory.status() === 'unconfigured') {
      // Without a Spoolman of the farm's there is nothing for the printer's to differ from.
      await this.#runExclusive(printerId, () => this.#closeSpoolmanMismatch(entry, 'unknown'));
      return 'unknown';
    }
    if (spools === null || spools.length === 0) return 'unknown';
    const active = entry.spoolman?.id;
    const ours = spools.find((spool) => spool.id === active) ?? lowestSpool(spools);
    if (ours === undefined) return 'unknown';
    let theirs: Awaited<ReturnType<typeof read>>;
    try {
      theirs = await read(ours.id);
    } catch {
      return 'unknown';
    }
    const check: SpoolmanCheck =
      theirs !== null &&
      theirs.filamentId === ours.filamentId &&
      sameTime(theirs.registeredAt, ours.registeredAt)
        ? 'same'
        : 'other';
    await this.#runExclusive(printerId, async () => {
      if (check === 'same') {
        await this.#closeSpoolmanMismatch(entry, check);
        return;
      }
      const open = entry.warnings.list().find((w) => w.condition === 'spoolman_mismatch');
      const now = this.#deps.clock.now();
      if (open !== undefined) {
        entry.spoolmanCheck = check;
        return;
      }
      const warning: PrinterWarning = {
        condition: 'spoolman_mismatch',
        subject: null,
        severity: WARNING_CONDITIONS.spoolman_mismatch.severity,
        message: `Spool ${ours.id} reads differently through the printer than in the farm's Spoolman`,
        value: null,
      };
      try {
        const id = await this.#deps.store.addWarning(entry.printer.id, warning, now);
        entry.warnings.open(warning, id, now);
      } catch (error) {
        this.#hookError(error, 'printer-log');
        return;
      } finally {
        // Recorded once the warning is open, so a reader never sees `other` without it.
        entry.spoolmanCheck = check;
      }
      await this.#publish(entry);
      await this.#notify(entry, 'printer_warning', 'spoolman_mismatch');
    });
    return check;
  }

  /** Records the check and ends the printer's `spoolman_mismatch` warning, if one is open. */
  async #closeSpoolmanMismatch(entry: Entry, check: SpoolmanCheck): Promise<void> {
    entry.spoolmanCheck = check;
    const open = entry.warnings.list().find((w) => w.condition === 'spoolman_mismatch');
    if (open === undefined) return;
    entry.warnings.close('spoolman_mismatch', open.subject);
    try {
      await this.#deps.store.clearWarning(open.id, this.#deps.clock.now());
    } catch (error) {
      this.#hookError(error, 'printer-log');
    }
    await this.#publish(entry);
  }

  /** The last check of each printer that has Spoolman, by printer id. */
  spoolmanChecks(): Array<{ printerId: string; check: SpoolmanCheck }> {
    return [...this.#entries.values()]
      .filter((entry) => !entry.retired && entry.capabilities.includes('spoolman'))
      .map((entry) => ({ printerId: entry.printer.id, check: entry.spoolmanCheck ?? 'unknown' }));
  }

  /**
   * Checks every printer with Spoolman against the farm's Spoolman again, after it was added,
   * changed or removed, then tells the `spoolmanChanged` listeners.
   */
  async announceSpoolmanChanged(): Promise<void> {
    const ids = [...this.#entries.values()]
      .filter((entry) => !entry.retired && entry.capabilities.includes('spoolman'))
      .map((entry) => entry.printer.id);
    await Promise.all(ids.map((id) => this.checkSpoolman(id)));
    const configured = (this.#spoolman?.status() ?? 'unconfigured') !== 'unconfigured';
    await callSafely(this.#deps.hooks.spoolmanChanged, { configured }, (error, tap) =>
      this.#hookError(error, tap),
    );
  }

  /** Sets who works out the people a hold's announcement names; see `AudienceResolver`. */
  setAudienceResolver(resolver: AudienceResolver): void {
    this.#audience = resolver;
  }

  /** Sets who works out the people on shift at a location; see `ShiftResolver`. */
  setShiftResolver(resolver: ShiftResolver): void {
    this.#onShift = resolver;
  }

  /** Sets who hears of notifications whatever their shift; see `NotificationAudiences`. */
  setAudiences(audiences: NotificationAudiences): void {
    this.#audiences = audiences;
  }

  /** Where errors from hook listeners go; usually the server log. */
  setHookErrorHandler(handler: (error: unknown, tapName: string) => void): void {
    this.#onHookError = handler;
  }
}

/** The fields a route adds to a stored notification: its shelf, whether it waits, and when it is due. */
function routedFields(
  route: Route,
  chats: RoutedChats,
  now: Date,
): { shelf: Shelf; held: boolean; deliverAt: Date | null } {
  return {
    shelf: route.shelf,
    held: chats.held,
    deliverAt: route.afterS > 0 ? new Date(now.getTime() + route.afterS * 1000) : null,
  };
}
