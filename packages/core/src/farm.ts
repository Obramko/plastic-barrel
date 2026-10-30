import { type Capability, emptySnapshot, type PrinterAdapter } from './adapter.ts';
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
import { bedWarningMessage, stepBedWarning } from './bed-warning.ts';
import { type Camera, sameCameras } from './camera.ts';
import type { Clock } from './clock.ts';
import { estimateRemainingS } from './eta.ts';
import {
  DEFAULT_HEALTH_LIMITS,
  detectWarnings,
  type HealthLimits,
  type OpenWarning,
  type PrinterWarning,
  WARNING_CONDITIONS,
  type WarningCondition,
  WarningTracker,
} from './health.ts';
import {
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
  type BedSummary,
  callSafely,
  type FarmHooks,
  type FarmNotification,
  type NotificationKind,
  type PrinterPhoto,
  type PrinterPlace,
  type PrinterView,
} from './hooks.ts';
import type { HostInfo, PrinterFile } from './host.ts';
import { type OnMyWay, type OnMyWayEnd, onMyWayActive, remindsAgain } from './on-my-way.ts';
import {
  applySnapshot,
  clearNeedsCheck,
  clearPlate,
  type JobState,
  type KlippyState,
  type NeedsCheckReason,
  type PrinterMode,
  type PrinterRuntime,
  type PrinterSnapshot,
  plateInUse,
  setMode,
  technicalState,
} from './printer.ts';
import {
  PRINTER_SETTING_KEYS,
  type PrinterOverrides,
  type PrinterSettings,
  type ResolvedPrinterSettings,
  resolvePrinterSettings,
  SETTINGS,
} from './settings.ts';
import { TemperatureHistory, type TemperatureHistoryView } from './temperatures.ts';
import { waitsForPerson } from './visit.ts';

/** A printer as storage knows it. The API key is fetched separately and only for the adapter. */
export interface StoredPrinter {
  id: string;
  name: string;
  adapter: string;
  baseUrl: string;
  tags: string[];
  place: PrinterPlace | null;
  profileId: string | null;
  photo: PrinterPhoto | null;
  mode: PrinterMode;
  needsCheck: { reason: NeedsCheckReason } | null;
  everConnected: boolean;
  plateCleared: boolean;
  lastJobState: JobState | null;
  lastKlippy: KlippyState | null;
  finishedAt: Date | null;
  /** Temperature series keys the printer page leaves off its chart, for everyone. */
  hiddenTemperatureSeries: string[];
  /** Cameras, by name, the printer page leaves out, for everyone. */
  hiddenCameras: string[];
  /** The setting values of the printer, its profile and the profile's model; see `PrinterOverrides`. */
  overrides: PrinterOverrides;
}

/** The whole printer runtime is stored, so a restart does not replay old jobs as new ones. */
export type StoredRuntime = PrinterRuntime;

export interface FarmStore {
  listPrinters(): Promise<StoredPrinter[]>;
  getSecret(id: string): Promise<string | null>;
  saveRuntime(id: string, runtime: StoredRuntime): Promise<void>;
  /** Records that the manager is running; true when the previous run never stopped cleanly. */
  markRunning(): Promise<boolean>;
  markStopped(): Promise<void>;
  /** The last time a person acted on the farm, kept across restarts. */
  lastVisitAt(): Promise<Date | null>;
  saveLastVisitAt(at: Date): Promise<void>;
  addNotification(notification: Omit<FarmNotification, 'id'>): Promise<FarmNotification>;
  /** Warnings of every printer that have not cleared, so a restart does not raise them again. */
  openWarnings(): Promise<Array<OpenWarning & { printerId: string }>>;
  /** Writes a new warning to the printer's error log and returns its id. */
  addWarning(printerId: string, warning: PrinterWarning, raisedAt: Date): Promise<string>;
  clearWarning(id: string, clearedAt: Date): Promise<void>;
  /** Gives a warning that is still open another subject; a closed one is left alone. */
  retitleWarning(id: string, subject: string): Promise<void>;
  /** Stores a bed measurement and returns its id. */
  addBedMeasurement(measurement: Omit<BedMeasurement, 'id'>): Promise<string>;
  /** The newest measurement of each kind of one printer, and the newest that finished. */
  latestBedMeasurements(printerId: string): Promise<LatestBedMeasurements>;
  /** The hold that has not been ended yet, even when its end time has passed; null without one. */
  openHold(): Promise<ClearingHold | null>;
  startHold(hold: Omit<ClearingHold, 'id'>): Promise<ClearingHold>;
  changeHold(id: string, changes: HoldChanges): Promise<ClearingHold>;
  /** Closes the hold; `endedBy` is null when it ran out at its end time. */
  endHold(id: string, ended: { endedAt: Date; endedBy: string | null }): Promise<void>;
  /** The "on my way" not ended yet, even when its time has run out; null without one. */
  openOnMyWay(): Promise<OnMyWay | null>;
  /** When the last "on my way" ended that reminded everyone again; null for none. */
  lastMissedOnMyWayAt(): Promise<Date | null>;
  startOnMyWay(way: Omit<OnMyWay, 'id'>): Promise<OnMyWay>;
  endOnMyWay(
    id: string,
    ended: { endedAt: Date; reason: OnMyWayEnd; remindsAgain: boolean },
  ): Promise<void>;
}

/** The newest bed measurement of each sort of one printer; null where there is none. */
export interface LatestBedMeasurements {
  quick: BedMeasurement | null;
  controlled: BedMeasurement | null;
  /** The newest measurement that finished with outcome `done`, of either kind. */
  done: BedMeasurement | null;
}

/** What a person says when they answer "I'm going" (spec 4.8.6a). */
export interface OnMyWayRequest {
  by: HoldActor;
  /** How long they have to record a visit before everyone is reminded again, in seconds. */
  forS: number;
}

/** What changing a hold replaces; the start time stays. */
export type HoldChanges = Pick<ClearingHold, 'note' | 'endsAt' | 'setById' | 'setBy'>;

/** What a person asks for when they set or change the hold. */
export interface HoldRequest {
  note: string;
  /**
   * When the hold ends by itself; null for a hold only a person ends. Left out, a change keeps the
   * end of the hold in force, and a new hold has none.
   */
  endsAt?: Date | null;
  by: HoldActor;
}

/** Refuses to clear plates that hold a running or paused print; nothing was cleared. */
export class PlateInUseError extends Error {
  readonly printers: Array<{ id: string; name: string }>;

  constructor(printers: Array<{ id: string; name: string }>) {
    super(`Printing or paused: ${printers.map((printer) => printer.name).join(', ')}`);
    this.name = 'PlateInUseError';
    this.printers = printers;
  }
}

export type AdapterFactory = (printer: StoredPrinter, secret: string | null) => PrinterAdapter;

export interface FarmDeps {
  store: FarmStore;
  adapters: AdapterFactory;
  hooks: FarmHooks;
  clock: Clock;
  onHookError?: (error: unknown, tapName: string) => void;
  /** How often a hold and an "on my way" are checked for having run out; 15 s by default. */
  holdCheckMs?: number;
}

const DEFAULT_HOLD_CHECK_MS = 15_000;

interface Entry {
  printer: StoredPrinter;
  adapter: PrinterAdapter;
  unsubscribe: () => void;
  snapshot: PrinterSnapshot;
  runtime: PrinterRuntime;
  capabilities: Capability[];
  cameras: Camera[];
  offlineNotified: boolean;
  /** Since when an online printer has been unreachable; null while it is online. */
  unreachableSince: Date | null;
  /** Since when the printer waits for a person; see `PrinterView.waitingSince`. */
  waitingSince: Date | null;
  temperatures: TemperatureHistory;
  warnings: WarningTracker;
  bed: BedState;
  queue: Promise<void>;
}

/** What the farm remembers of one printer's bed level check. */
interface BedState {
  /** Whether the printer has said what it can do; until then its availability is unknown. */
  capabilitiesKnown: boolean;
  /** The points of the last quick mesh recorded, so a loaded profile is not taken for a new mesh. */
  previousQuick: number[][] | null;
  latest: { quick: BedSummary | null; controlled: BedSummary | null };
  /** The newest finished measurement of either kind, which a changed limit judges again. */
  done: { kind: BedMeasurementKind; deviationMm: number } | null;
  /** Whether the farm's own measurement runs, whose mesh is no quick mesh. */
  ownRunActive: boolean;
  /** The switch and limits the warning was last judged by. */
  applied: { checkOn: boolean; limits: BedLimits };
}

const NO_BED_STATE: Omit<BedState, 'applied'> = {
  capabilitiesKnown: false,
  previousQuick: null,
  latest: { quick: null, controlled: null },
  done: null,
  ownRunActive: false,
};

function sameBedSettings(a: BedState['applied'], b: BedState['applied']): boolean {
  return (
    a.checkOn === b.checkOn &&
    a.limits.controlledMm === b.limits.controlledMm &&
    a.limits.quickMm === b.limits.quickMm
  );
}

function bedSummary(measurement: BedMeasurement, fallbackLimitMm: number): BedSummary | null {
  if (measurement.outcome !== 'done' || measurement.deviationMm === null) return null;
  return {
    at: measurement.startedAt,
    deviationMm: measurement.deviationMm,
    limitMm: measurement.limitMm ?? fallbackLimitMm,
  };
}

function samePlace(a: PrinterPlace | null, b: PrinterPlace | null): boolean {
  if (a === null || b === null) return a === b;
  return a.id === b.id && a.name === b.name && a.row === b.row && a.column === b.column;
}

/**
 * Whether two records agree on what `refresh` re-reads: name, tags, place, profile, photo, the
 * hidden temperature series and cameras, and the setting overrides.
 */
function sameDescription(a: StoredPrinter, b: StoredPrinter): boolean {
  return (
    a.name === b.name &&
    a.tags.length === b.tags.length &&
    a.tags.every((tag, index) => tag === b.tags[index]) &&
    samePlace(a.place, b.place) &&
    a.profileId === b.profileId &&
    a.photo?.id === b.photo?.id &&
    a.photo?.inherited === b.photo?.inherited &&
    a.hiddenTemperatureSeries.join('\n') === b.hiddenTemperatureSeries.join('\n') &&
    a.hiddenCameras.join('\n') === b.hiddenCameras.join('\n') &&
    sameOverrides(a.overrides, b.overrides)
  );
}

/** Whether two records hold the same override at every level for every catalog setting. */
function sameOverrides(a: PrinterOverrides, b: PrinterOverrides): boolean {
  const same = (x: Partial<PrinterSettings>, y: Partial<PrinterSettings>) =>
    PRINTER_SETTING_KEYS.every((key) => JSON.stringify(x[key]) === JSON.stringify(y[key]));
  return same(a.model, b.model) && same(a.profile, b.profile) && same(a.printer, b.printer);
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
    a.lastKlippy === b.lastKlippy &&
    a.finishedAt?.getTime() === b.finishedAt?.getTime()
  );
}

/**
 * Owns one adapter per printer, folds their snapshots into the printer runtime, persists what must
 * survive a restart and publishes views and notifications through the hooks.
 */
export class FarmRuntime {
  readonly #deps: FarmDeps;
  readonly #entries = new Map<string, Entry>();
  /** Reloads and runtime changes of one printer run one at a time, in call order. */
  readonly #exclusive = new Map<string, Promise<void>>();
  #onHookError: ((error: unknown, tapName: string) => void) | undefined;
  #lastVisitAt: Date | null = null;
  #limits: HealthLimits = DEFAULT_HEALTH_LIMITS;
  /** The farm values of the settings a model and a printer may override. */
  #farmSettings: PrinterSettings = INITIAL_FARM_SETTINGS;
  /** The hold not ended yet; it may have run out by the clock before `expireHold` records that. */
  #hold: ClearingHold | null = null;
  /** Who is on the way; their time may have run out before `expireOnMyWay` records that. */
  #onMyWay: OnMyWay | null = null;
  /** When the last "on my way" ended as a miss, as stored. */
  #lastMissedAt: Date | null = null;
  /** Changes of the hold and of "on my way" run one at a time, in call order. */
  #stateQueue: Promise<void> = Promise.resolve();
  #holdTimer: ReturnType<typeof setInterval> | null = null;

  constructor(deps: FarmDeps) {
    this.#deps = deps;
    this.#onHookError = deps.onHookError;
  }

  async start(): Promise<void> {
    const previousRunUnclean = await this.#deps.store.markRunning();
    this.#lastVisitAt = await this.#deps.store.lastVisitAt();
    this.#hold = await this.#deps.store.openHold();
    await this.expireHold();
    this.#onMyWay = await this.#deps.store.openOnMyWay();
    this.#lastMissedAt = await this.#deps.store.lastMissedOnMyWayAt();
    await this.expireOnMyWay();
    const open = new Map<string, OpenWarning[]>();
    for (const { printerId, ...warning } of await this.#deps.store.openWarnings()) {
      open.set(printerId, [...(open.get(printerId) ?? []), warning]);
    }
    const startedAt = this.#deps.clock.now();
    for (const printer of await this.#deps.store.listPrinters()) {
      const entry = await this.#open(
        printer,
        null,
        new WarningTracker(open.get(printer.id) ?? [], startedAt),
      );
      if (previousRunUnclean && entry.runtime.needsCheck === null) {
        entry.runtime = { ...entry.runtime, needsCheck: { reason: 'unclean_shutdown' } };
        this.#trackWaiting(entry);
        await this.#deps.store.saveRuntime(printer.id, storedRuntime(entry.runtime));
      }
    }
    // Last, so a start that fails above leaves no timer behind.
    this.#holdTimer = setInterval(() => {
      this.expireHold().catch((error: unknown) => this.#hookError(error, 'farm-runtime'));
      this.expireOnMyWay().catch((error: unknown) => this.#hookError(error, 'farm-runtime'));
      this.notifyOffline().catch((error: unknown) => this.#hookError(error, 'farm-runtime'));
    }, this.#deps.holdCheckMs ?? DEFAULT_HOLD_CHECK_MS);
  }

  async stop(): Promise<void> {
    if (this.#holdTimer !== null) clearInterval(this.#holdTimer);
    this.#holdTimer = null;
    await this.#stateQueue;
    await this.whenIdle();
    await Promise.all([...this.#entries.values()].map((entry) => this.#close(entry)));
    this.#entries.clear();
    await this.#deps.store.markStopped();
  }

  /** Resolves when every queued snapshot has been processed. */
  async whenIdle(): Promise<void> {
    await Promise.all([...this.#entries.values()].map((entry) => entry.queue));
  }

  views(): PrinterView[] {
    return [...this.#entries.values()].map((entry) => this.#view(entry));
  }

  view(id: string): PrinterView | null {
    const entry = this.#entries.get(id);
    return entry === undefined ? null : this.#view(entry);
  }

  /** The printer's heaters and sensors over the last `sinceS` seconds, or null for an unknown one. */
  temperatures(id: string, sinceS: number): TemperatureHistoryView | null {
    const entry = this.#entries.get(id);
    return entry === undefined ? null : entry.temperatures.read(this.#deps.clock.now(), sinceS);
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
        await this.#open(printer, waitingSince, warnings, bedBefore);
      } else if (existing !== undefined) {
        await callSafely(this.#deps.hooks.printerRemoved, { id }, (error, tap) =>
          this.#hookError(error, tap),
        );
      }
    });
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
    const stored = new Map(
      (await this.#deps.store.listPrinters()).map((printer) => [printer.id, printer]),
    );
    for (const [id, printer] of stored) await this.#refreshEntry(id, printer);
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
          profileId: stored.profileId,
          photo: stored.photo,
          hiddenTemperatureSeries: stored.hiddenTemperatureSeries,
          hiddenCameras: stored.hiddenCameras,
          overrides: stored.overrides,
        };
        await this.#applyBedSettings(entry);
        await this.#publish(entry);
      });
    });
  }

  async setMode(id: string, mode: PrinterMode): Promise<PrinterView> {
    return this.#update(id, (runtime) => setMode(runtime, mode));
  }

  /**
   * The last time a person acted on the farm: confirmed a check or cleared a plate on a printer in
   * service (spec 2.1.8, ADR 0011). The next visit's should-go time keeps the minimum interval from
   * here.
   */
  lastVisitAt(): Date | null {
    return this.#lastVisitAt;
  }

  /**
   * Confirms the checks of these printers. Confirming at least one real check on a printer in service
   * records a visit, before the printers are published, so listeners plan the next visit from it.
   * Work on a printer out of service is no visit: it calls nobody, so nobody came for it.
   */
  async clearNeedsCheck(ids: string[]): Promise<PrinterView[]> {
    const visit = this.#inService(ids).some((entry) => entry.runtime.needsCheck !== null);
    if (visit) await this.#recordVisit();
    const views: PrinterView[] = [];
    try {
      for (const id of ids) views.push(await this.#update(id, clearNeedsCheck));
    } finally {
      if (visit) await this.#cameOnMyWay();
    }
    return views;
  }

  /**
   * Marks the plates of these printers as cleared (spec 4.2.5); a check they wait for stays. A
   * clearing hold does not stop it: the hold tells people not to clear, but a plate someone already
   * cleared is recorded (spec 4.2.15). When any of them is printing or paused, nothing changes and
   * `PlateInUseError` names those printers.
   * Clearing at least one plate that waited, on a printer in service, records a visit before the
   * printers are published.
   */
  async clearPlates(ids: string[]): Promise<PrinterView[]> {
    const inUse = ids.flatMap((id) => {
      const entry = this.#entries.get(id);
      return entry !== undefined && plateInUse(entry.snapshot)
        ? [{ id, name: entry.printer.name }]
        : [];
    });
    if (inUse.length > 0) throw new PlateInUseError(inUse);
    const visit = this.#inService(ids).some((entry) => !entry.runtime.plateCleared);
    if (visit) await this.#recordVisit();
    const views: PrinterView[] = [];
    try {
      for (const id of ids) views.push(await this.#update(id, clearPlate));
    } finally {
      if (visit) await this.#cameOnMyWay();
    }
    return views;
  }

  /** Records a visit now, before the printers are published, so listeners plan from it. */
  async #recordVisit(): Promise<void> {
    this.#lastVisitAt = this.#deps.clock.now();
    await this.#deps.store.saveLastVisitAt(this.#lastVisitAt);
  }

  /**
   * Ends the "on my way" after a visit: whoever was on the way has come, or someone else came for
   * them. It runs once the visit's printers are published, so nobody hears that nobody is on the way
   * while those printers still seem to wait.
   */
  async #cameOnMyWay(): Promise<void> {
    await this.#runState(async () => {
      const now = this.#deps.clock.now();
      await this.#expireOnMyWay(now);
      await this.#endOnMyWay(now, 'visit');
    });
  }

  /**
   * Who is on the way to the farm now (spec 4.8.6a), or null. Their answer stops at its end time by
   * the clock, even before `expireOnMyWay` has recorded that.
   */
  onMyWay(): OnMyWay | null {
    return onMyWayActive(this.#onMyWay, this.#deps.clock.now()) ? this.#onMyWay : null;
  }

  /**
   * When everyone was last reminded again because the person on the way did not come: they took it
   * back (not within `CANCEL_GRACE_S` of answering) or ran out of time, counted from the end time
   * even before that is recorded. It moves at most once in `REMIND_AGAIN_EVERY_S`. Null when no
   * answer has reminded anyone again.
   */
  lastMissedAt(): Date | null {
    const way = this.#onMyWay;
    const ranOut = way !== null && !onMyWayActive(way, this.#deps.clock.now());
    if (ranOut && remindsAgain(way, 'timed_out', way.until, this.#lastMissedAt)) return way.until;
    return this.#lastMissedAt;
  }

  /**
   * Records that a person is on their way, for `forS` seconds from now. Whoever was on the way
   * before is replaced, which is no miss: the latest answer is the one people rely on.
   */
  async goOnMyWay(request: OnMyWayRequest): Promise<OnMyWay> {
    if (!(request.forS > 0)) throw new RangeError('An "on my way" needs a time to arrive');
    return this.#runState(async () => {
      const now = this.#deps.clock.now();
      await this.#expireOnMyWay(now);
      if (this.#onMyWay !== null) {
        await this.#deps.store.endOnMyWay(this.#onMyWay.id, {
          endedAt: now,
          reason: 'replaced',
          remindsAgain: false,
        });
      }
      const way = await this.#deps.store.startOnMyWay({
        userId: request.by.userId,
        username: request.by.username,
        since: now,
        until: new Date(now.getTime() + request.forS * 1000),
      });
      this.#onMyWay = way;
      await this.#publishOnMyWay();
      return way;
    });
  }

  /**
   * Takes back the answer of the person with `userId`, which counts as a miss. Returns what ended,
   * or null when they are not the one on the way.
   */
  async cancelOnMyWay(userId: string): Promise<OnMyWay | null> {
    return this.#runState(async () => {
      const now = this.#deps.clock.now();
      await this.#expireOnMyWay(now);
      const way = this.#onMyWay;
      if (way === null || way.userId !== userId) return null;
      await this.#endOnMyWay(now, 'cancelled');
      return way;
    });
  }

  /**
   * Records the end of an "on my way" whose time has run out and publishes it. The runtime calls
   * this on start and every `holdCheckMs`; calling it again does nothing.
   */
  async expireOnMyWay(): Promise<void> {
    await this.#runState(() => this.#expireOnMyWay(this.#deps.clock.now()));
  }

  async #expireOnMyWay(now: Date): Promise<void> {
    const way = this.#onMyWay;
    if (way === null || onMyWayActive(way, now)) return;
    await this.#endOnMyWay(way.until, 'timed_out');
  }

  /** Ends the "on my way" in force, if any, at `at` and publishes that nobody is on the way. */
  async #endOnMyWay(at: Date, reason: OnMyWayEnd): Promise<void> {
    const way = this.#onMyWay;
    if (way === null) return;
    const again = remindsAgain(way, reason, at, this.#lastMissedAt);
    await this.#deps.store.endOnMyWay(way.id, { endedAt: at, reason, remindsAgain: again });
    this.#onMyWay = null;
    if (again) this.#lastMissedAt = at;
    await this.#publishOnMyWay();
  }

  async #publishOnMyWay(): Promise<void> {
    await callSafely(this.#deps.hooks.onMyWayChanged, this.onMyWay(), (error, tap) =>
      this.#hookError(error, tap),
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
   * keeps the end it had. The note is trimmed and must not be empty; an end time must be in the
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
      );
      return hold;
    });
  }

  /** Ends the hold in force by hand; returns the hold that ended, or null when there was none. */
  async endHold(by: HoldActor): Promise<ClearingHold | null> {
    return this.#runState(async () => {
      const now = this.#deps.clock.now();
      await this.#expire(now);
      const hold = this.#hold;
      if (hold === null) return null;
      await this.#deps.store.endHold(hold.id, { endedAt: now, endedBy: by.username });
      this.#hold = null;
      await this.#publishHold();
      await this.#notifyHold('clearing_hold_ended', hold, by.username);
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
    await this.#notifyHold('clearing_hold_ended', hold, null);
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
  }

  /** Announces a set, changed or ended hold to everyone, as a notification about the whole farm. */
  async #notifyHold(kind: NotificationKind, hold: ClearingHold, by: string | null): Promise<void> {
    const notification = await this.#deps.store.addNotification({
      kind,
      printerId: null,
      printerName: '',
      reason: null,
      hold: { by, note: hold.note, endsAt: hold.endsAt },
      bed: null,
      createdAt: this.#deps.clock.now(),
    });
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
   * The temperatures at which a printer's boards count as overheating; they apply from the next
   * snapshot on.
   */
  setHealthLimits(limits: HealthLimits): void {
    this.#limits = limits;
  }

  /**
   * Sets the farm values of the settings a model and a printer may override, such as the cooling
   * time (spec 4.1.8) and the offline delay; a printer's own value or its model's takes precedence
   * (`StoredPrinter.overrides`). A key left out falls back to its starting value. A new cooling
   * time republishes every printer, so clients and the next visit see the new end of cooling. A new
   * offline delay applies from the next check. A change of the bed level switch or limits judges
   * each printer's latest bed measurement again (bed level spec 9.1).
   */
  async setFarmSettings(values: Partial<PrinterSettings>): Promise<void> {
    const next: PrinterSettings = { ...INITIAL_FARM_SETTINGS, ...values };
    const coolingChanged = next.coolingMin !== this.#farmSettings.coolingMin;
    this.#farmSettings = next;
    await Promise.all(
      [...this.#entries.values()].map((entry) =>
        this.#enqueue(entry, async () => {
          const bedChanged = await this.#applyBedSettings(entry);
          if (coolingChanged || bedChanged) await this.#publish(entry);
        }),
      ),
    );
  }

  /** What applies to the printer: its own value, else its model's, else the farm's. */
  #settings(entry: Entry): ResolvedPrinterSettings {
    return resolvePrinterSettings(this.#farmSettings, entry.printer.overrides);
  }

  /** The switch and limits of the printer's bed level check. */
  #bedSettings(entry: Entry): BedState['applied'] {
    const resolved = this.#settings(entry);
    const { checkOn, limits } = bedLevelSettingsOf(
      Object.fromEntries(BED_SETTING_KEYS.map((key) => [key, resolved[key].value])) as Parameters<
        typeof bedLevelSettingsOf
      >[0],
    );
    return { checkOn, limits };
  }

  /**
   * Reports the printers that have been unreachable for their offline delay (`offlineNotifyMin`:
   * the printer's own, else its model's, else the farm's; 0 reports at once). The runtime calls
   * this every `holdCheckMs`; a printer is reported once per outage. A printer that comes back
   * sooner is reported neither offline nor online.
   */
  async notifyOffline(): Promise<void> {
    await Promise.all(
      [...this.#entries.values()].map((entry) =>
        this.#enqueue(entry, () => this.#notifyOfflineDue(entry)),
      ),
    );
  }

  async #notifyOfflineDue(entry: Entry): Promise<void> {
    if (entry.unreachableSince === null || entry.offlineNotified) return;
    const unreachableMs = this.#deps.clock.now().getTime() - entry.unreachableSince.getTime();
    if (unreachableMs < this.#settings(entry).offlineNotifyMin.value * 60_000) return;
    entry.offlineNotified = true;
    await this.#notify(entry, 'printer_offline');
  }

  async #open(
    printer: StoredPrinter,
    waitingSince: Date | null = null,
    warnings: WarningTracker = new WarningTracker(),
    bedBefore?: BedState['applied'],
  ): Promise<Entry> {
    const secret = await this.#deps.store.getSecret(printer.id);
    const adapter = this.#deps.adapters(printer, secret);
    const entry: Entry = {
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
        lastKlippy: printer.lastKlippy,
        finishedAt: printer.finishedAt,
      },
      capabilities: [],
      cameras: [],
      offlineNotified: false,
      unreachableSince: null,
      waitingSince,
      temperatures: new TemperatureHistory(),
      warnings,
      queue: Promise.resolve(),
    };
    this.#trackWaiting(entry);
    entry.bed.applied = this.#bedSettings(entry);
    await this.#loadBedMeasurements(entry);
    // A printer that is opened again may now resolve to other bed settings (a new profile, say) while
    // a bed warning is open: handle that as a change of the settings, not silently.
    if (bedBefore !== undefined && (await this.#applyBedSettings(entry, bedBefore))) {
      await this.#publish(entry);
    }
    entry.unsubscribe = adapter.subscribe((event) => {
      this.#enqueue(entry, async () => {
        if (event.type === 'snapshot') {
          await this.#onSnapshot(entry, event.snapshot);
        } else if (event.type === 'capabilities') {
          entry.capabilities = [...event.capabilities].sort();
          entry.bed.capabilitiesKnown = true;
          await this.#publish(entry);
        } else if (event.type === 'cameras') {
          if (sameCameras(entry.cameras, event.cameras)) return;
          entry.cameras = event.cameras;
          await this.#publish(entry);
        } else if (event.type === 'temperature_history') {
          entry.temperatures.backfill(this.#deps.clock.now(), event.intervalS, event.series);
        } else if (event.type === 'bed_mesh') {
          await this.#onBedMesh(entry, event.reading);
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

  async #onSnapshot(entry: Entry, snapshot: PrinterSnapshot): Promise<void> {
    const previous = entry.runtime;
    const previousConnection = entry.snapshot.connection;
    let next = applySnapshot(previous, snapshot);
    // A plate that stops being clear holds a print that has just ended (spec 4.1.8).
    if (previous.plateCleared && !next.plateCleared) {
      next = { ...next, finishedAt: this.#deps.clock.now() };
    }
    entry.snapshot = snapshot;
    entry.runtime = next;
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
    const visit = !previous.plateCleared && next.plateCleared && next.mode !== 'out_of_service';
    if (visit) await this.#recordVisit();
    const raised = await this.#trackWarnings(entry, snapshot);
    await this.#publish(entry);
    if (visit) await this.#cameOnMyWay();

    if (previous.needsCheck === null && next.needsCheck !== null) {
      await this.#notify(entry, 'needs_check');
    }
    const finished =
      next.lastJobState !== previous.lastJobState &&
      (previous.lastJobState === 'printing' || previous.lastJobState === 'paused') &&
      next.lastJobState !== null
        ? FINISH_NOTIFICATIONS[next.lastJobState]
        : undefined;
    if (finished !== undefined) {
      await this.#notify(entry, finished);
    }
    if (previousConnection === 'online' && snapshot.connection === 'unreachable') {
      entry.unreachableSince = this.#deps.clock.now();
    } else if (snapshot.connection === 'online') {
      entry.unreachableSince = null;
      if (entry.offlineNotified) {
        entry.offlineNotified = false;
        await this.#notify(entry, 'printer_online');
      }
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
    const change = entry.warnings.update(now, detectWarnings(snapshot, this.#limits));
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
  async #loadBedMeasurements(entry: Entry): Promise<void> {
    try {
      const latest = await this.#deps.store.latestBedMeasurements(entry.printer.id);
      const limits = entry.bed.applied.limits;
      entry.bed.previousQuick = latest.quick?.matrix ?? null;
      entry.bed.latest = {
        quick: latest.quick === null ? null : bedSummary(latest.quick, limits.quickMm),
        controlled:
          latest.controlled === null ? null : bedSummary(latest.controlled, limits.controlledMm),
      };
      entry.bed.done =
        latest.done === null || latest.done.deviationMm === null
          ? null
          : { kind: latest.done.kind, deviationMm: latest.done.deviationMm };
    } catch (error) {
      this.#hookError(error, 'bed-measurements');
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
    entry.bed.done = { kind: 'quick', deviationMm: deviation };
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
   * open bed warning without a notification; a changed limit judges the latest finished measurement
   * again against the new limit, which may open or close the warning. Returns whether anything the
   * view shows changed. `before` is what the printer judged by until now, when that is not what its
   * entry holds (a printer opened again).
   */
  async #applyBedSettings(
    entry: Entry,
    before: BedState['applied'] = entry.bed.applied,
  ): Promise<boolean> {
    const now = this.#bedSettings(entry);
    entry.bed.applied = now;
    const changed = !sameBedSettings(before, now);
    if (!now.checkOn) {
      await this.#closeBedWarning(entry);
      return changed;
    }
    const done = entry.bed.done;
    if (!changed || done === null) return changed;
    const limitMm = limitFor(done.kind, now.limits);
    const opened = await this.#stepBedWarning(entry, { ...done, limitMm });
    if (opened !== null) {
      await this.#publish(entry);
      await this.#notify(entry, 'printer_warning', 'bed_out_of_level', opened);
    }
    return true;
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
      entry.warnings.retitle('bed_out_of_level', open.subject, measurement.kind);
      try {
        await this.#deps.store.retitleWarning(open.id, measurement.kind);
      } catch (error) {
        this.#hookError(error, 'printer-log');
      }
    } else if (action === 'open') {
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
      }
    }
    return null;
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

  async #update(
    id: string,
    change: (runtime: PrinterRuntime) => PrinterRuntime,
  ): Promise<PrinterView> {
    return this.#runExclusive(id, async () => {
      const entry = this.#entries.get(id);
      if (entry === undefined) throw new Error(`Unknown printer ${id}`);
      return this.#enqueue(entry, async () => {
        const previous = entry.runtime;
        entry.runtime = change(previous);
        await this.#deps.store.saveRuntime(id, storedRuntime(entry.runtime));
        await this.#publish(entry);
        if (previous.needsCheck === null && entry.runtime.needsCheck !== null) {
          await this.#notify(entry, 'needs_check');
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
      entry.waitingSince ??= this.#deps.clock.now();
    } else if (state !== 'offline') {
      entry.waitingSince = null;
    }
  }

  #view(entry: Entry): PrinterView {
    const remainingS = estimateRemainingS(entry.snapshot.job);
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
      profileId: entry.printer.profileId,
      photo: entry.printer.photo,
      hiddenTemperatureSeries: entry.printer.hiddenTemperatureSeries,
      hiddenCameras: entry.printer.hiddenCameras,
      mode: entry.runtime.mode,
      needsCheck: entry.runtime.needsCheck,
      state,
      snapshot: entry.snapshot,
      capabilities: entry.capabilities,
      cameras: entry.cameras,
      remainingS,
      endsAt:
        remainingS === null ? null : new Date(this.#deps.clock.now().getTime() + remainingS * 1000),
      waitingSince: entry.waitingSince,
      coolingUntil: cools ? new Date(finishedAt.getTime() + coolingS * 1000) : null,
      coolingS,
      warnings: entry.warnings.list(),
      bedLevel: this.#bedLevelView(entry),
    };
  }

  #bedLevelView(entry: Entry): BedLevelView {
    const { checkOn, limits } = this.#bedSettings(entry);
    return {
      enabled: checkOn,
      availability: this.#bedAvailability(entry),
      limitMm: limits.controlledMm,
      quickLimitMm: limits.quickMm,
      latest: entry.bed.latest,
    };
  }

  async #publish(entry: Entry): Promise<void> {
    this.#trackWaiting(entry);
    await callSafely(this.#deps.hooks.printerUpdated, this.#view(entry), (error, tap) =>
      this.#hookError(error, tap),
    );
  }

  async #notify(
    entry: Entry,
    kind: NotificationKind,
    condition: WarningCondition | null = null,
    bed: BedNotice | null = null,
  ): Promise<void> {
    const notification = await this.#deps.store.addNotification({
      kind,
      printerId: entry.printer.id,
      printerName: entry.printer.name,
      reason: kind === 'needs_check' ? (entry.runtime.needsCheck?.reason ?? null) : condition,
      hold: null,
      bed,
      createdAt: this.#deps.clock.now(),
    });
    await callSafely(this.#deps.hooks.notification, notification, (error, tap) =>
      this.#hookError(error, tap),
    );
  }

  /**
   * Stores and publishes a notification about the farm rather than one printer, such as a printer
   * database refusing an import.
   */
  async announce(kind: NotificationKind, reason: string | null = null): Promise<FarmNotification> {
    const notification = await this.#deps.store.addNotification({
      kind,
      printerId: null,
      printerName: '',
      reason,
      hold: null,
      bed: null,
      createdAt: this.#deps.clock.now(),
    });
    await callSafely(this.#deps.hooks.notification, notification, (error, tap) =>
      this.#hookError(error, tap),
    );
    return notification;
  }

  #hookError(error: unknown, tapName: string): void {
    this.#onHookError?.(error, tapName);
  }

  /** Where errors from hook listeners go; usually the server log. */
  setHookErrorHandler(handler: (error: unknown, tapName: string) => void): void {
    this.#onHookError = handler;
  }
}
