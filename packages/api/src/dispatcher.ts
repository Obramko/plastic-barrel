import {
  type AllocationLine,
  type Clock,
  callSafely,
  type Dispatcher,
  type FarmHooks,
  type FarmRuntime,
  type GcodeEntry,
  heatBack,
  type PrinterAdapter,
  type PrinterView,
  type RunOpening,
  readyForCommand,
  type Scheduler,
  type SchedulerPlate,
  StartRefused,
  StartUnclear,
  type UploadProgress,
  yieldLines,
} from '@plastic-barrel/core';
import {
  OpenRunError,
  type PrinterFileRepository,
  type PrintRunRepository,
} from '@plastic-barrel/db';
import { BED_TOLERANCE_C, type HeaterActor, type HeaterWrites } from './heat-watch.ts';
import type { PrinterFileService } from './printer-files.ts';

const TAP = 'dispatcher';
const UPLOAD_REPORT_MS = 1000;
/** How long a printer that took a start may take to report it printing before it counts as unclear. */
const START_CONFIRM_MS = 30_000;

/** The printer went away or its bed stopped being the farm's during a start. */
export class PrinterAwayError extends Error {}

/** A bed target the farm set changed on the printer while the farm waited for the bed. */
export class BedTargetChangedError extends Error {}

/**
 * How long after the farm took its visit heat back it watches for a print that ran by then with
 * that nozzle at 0, to heat it again (preparation spec 4.3).
 */
export const REHEAT_WATCH_MS = 120_000;

/**
 * The least the farm holds its heat after it saw a printer's Klipper start, and how long it does when
 * it could not read the printer's config. Klipper runs each `[delayed_gcode]` of the config with an
 * `initial_duration` that many seconds after it is ready, and some stock configs set a heater there:
 * one two-zone bed switches its inner zone off 5 s in. A target the farm set before that is lost, so
 * the farm sets its targets after it.
 */
export const KLIPPER_SETTLE_MS = 30_000;
/** Time for the last start-up G-code to run, waits of its own included. */
export const STARTUP_GCODE_MARGIN_MS = 15_000;
/** The longest hold: a config may schedule something minutes later that has nothing to do with heat. */
export const KLIPPER_SETTLE_MAX_MS = 5 * 60_000;

/** How long to hold the heat after a Klipper start, by when the config's last start-up G-code runs. */
export function klipperSettleMs(startupGcodeS: number | null): number {
  const ms = (startupGcodeS ?? 0) * 1000 + STARTUP_GCODE_MARGIN_MS;
  return Math.min(Math.max(ms, KLIPPER_SETTLE_MS), KLIPPER_SETTLE_MAX_MS);
}

/** A nozzle the farm heated for a person on the way: what it set and what it found (R23, R24). */
export interface PrepHeat {
  printerId: string;
  heater: string;
  setC: number;
  foundC: number;
  setAt: Date;
}

export interface DispatcherDeps {
  farm: FarmRuntime;
  hooks: FarmHooks;
  runs: PrintRunRepository;
  printerFiles: PrinterFileRepository;
  files: PrinterFileService;
  clock: Clock;
  schedule: Scheduler;
  /** Where every command to a heater is recorded (notifications plan R24); nothing without it. */
  heat?: HeaterWrites;
  onHookError: (error: unknown, tap: string) => void;
}

function reachable(view: PrinterView): boolean {
  return view.snapshot.connection === 'online' && view.snapshot.klippy === 'ready';
}

function shutDown(view: PrinterView): boolean {
  return view.snapshot.klippy === 'shutdown' || view.snapshot.klippy === 'error';
}

function jobRuns(view: PrinterView): boolean {
  return view.snapshot.job.state === 'printing' || view.snapshot.job.state === 'paused';
}

/** Puts plates on printers and starts them, moving each printer's open run along (M2b spec 5.7). */
export class MoonrakerDispatcher implements Dispatcher {
  readonly #deps: DispatcherDeps;
  /** The bed targets the farm set and has not taken back, by printer and heater. */
  readonly #targets = new Map<string, Map<string, number>>();
  /** Printers whose start replaced a target left on: until a reading comes, the view shows that one. */
  readonly #overStrayHeat = new Set<string>();
  /** Printers to switch off once they are back, if the farm's targets still stand. */
  readonly #offWhenBack = new Set<string>();
  readonly #watchers = new Map<string, Set<() => void>>();
  readonly #uploads = new Map<string, UploadProgress>();
  /** Bed temperatures of pre-heats sent before a restart, to switch off once the printer is back. */
  readonly #offAfterRestart = new Map<string, number>();
  /** Visit heats to take back once their printer is reachable again, by printer. */
  readonly #backWhenBack = new Map<string, Array<{ heat: PrepHeat; spoolReplaced: boolean }>>();
  /**
   * Visit heats taken back lately, watched until the time given for the paused job going on with
   * that nozzle at 0. A job that ends stops the watch, so a new print is never heated.
   */
  readonly #reheat = new Map<string, Array<{ heat: PrepHeat; until: number }>>();
  /** Printers whose Klipper the farm saw away (starting, shut down, in error) while it reached them. */
  readonly #klipperAway = new Set<string>();
  /** How many times the farm saw each printer's Klipper go away. */
  readonly #klipperRestarts = new Map<string, number>();
  /** When the farm saw a printer's Klipper come back ready, while its start settles (ms). */
  readonly #readyAt = new Map<string, number>();

  constructor(deps: DispatcherDeps) {
    this.#deps = deps;
    deps.hooks.printerUpdated.tapPromise(TAP, async (view) => {
      this.#followKlipper(view);
      for (const look of [...(this.#watchers.get(view.id) ?? [])]) look();
      if (this.#showsOurTargets(view)) this.#overStrayHeat.delete(view.id);
      const restarted = this.#offAfterRestart.get(view.id);
      if (restarted !== undefined && reachable(view)) {
        this.#offAfterRestart.delete(view.id);
        await this.#adoptAndSwitchOff(view, restarted);
      }
      if (this.#offWhenBack.has(view.id) && reachable(view)) {
        await this.#switchOff(view.id, true);
      }
      const later = this.#backWhenBack.get(view.id);
      if (later !== undefined && reachable(view)) {
        this.#backWhenBack.delete(view.id);
        for (const { heat, spoolReplaced } of later) await this.takeNozzleBack(heat, spoolReplaced);
      }
      await this.#reheatIfPrinting(view);
    });
  }

  /**
   * After a restart, switches off the bed a pre-heat of the farm heated before it, once the printer
   * is reachable (H11): only beds whose target is still the one that pre-heat set, clamped as it was,
   * and nothing while a print runs. The one command the farm sends a latched printer. The scheduler
   * asks before the farm has loaded its printers, so a printer it does not know yet waits too.
   */
  async offAfterRestart(printerId: string, bedTempC: number): Promise<void> {
    if (this.#targets.has(printerId)) return;
    const view = this.#deps.farm.view(printerId);
    if (view === null || !reachable(view)) {
      this.#offAfterRestart.set(printerId, bedTempC);
      return;
    }
    await this.#adoptAndSwitchOff(view, bedTempC);
  }

  async #adoptAndSwitchOff(view: PrinterView, bedTempC: number): Promise<void> {
    if (this.#targets.has(view.id)) return;
    const limits = this.#deps.farm.adapter(view.id)?.heaterLimits?.() ?? [];
    const targets = view.snapshot.heaters
      .filter((heater) => heater.kind === 'bed')
      .map(({ id }) => {
        const limit = limits.find((candidate) => candidate.id === id)?.maxTempC ?? bedTempC;
        return [id, Math.min(bedTempC, limit)] as const;
      });
    if (targets.length === 0) return;
    this.#targets.set(view.id, new Map(targets));
    await this.#switchOff(view.id, true);
  }

  /**
   * Until when the farm holds its heat on a printer whose Klipper it saw start (`klipperSettleMs`);
   * null when it holds none. A printer the farm finds ready when it connects counts as settled: the
   * farm does not know when that Klipper started.
   */
  heatHeldUntil(printerId: string): Date | null {
    const readyAt = this.#readyAt.get(printerId);
    if (readyAt === undefined) return null;
    const startupGcodeS = this.#deps.farm.adapter(printerId)?.startupGcodeS?.() ?? null;
    const until = readyAt + klipperSettleMs(startupGcodeS);
    if (until <= this.#deps.clock.now().getTime()) {
      this.#readyAt.delete(printerId);
      return null;
    }
    return new Date(until);
  }

  /**
   * How many times the farm has seen this printer's Klipper go away since the server started. The
   * farm publishes a printer's states one by one, so by the time a printer shows as ready again the
   * restart behind it is counted.
   */
  klipperRestarts(printerId: string): number {
    return this.#klipperRestarts.get(printerId) ?? 0;
  }

  /** Notes a Klipper that goes away and comes back ready while the farm reaches the printer. */
  #followKlipper(view: PrinterView): void {
    const { connection, klippy } = view.snapshot;
    if (connection !== 'online' || klippy === null) return;
    if (klippy !== 'ready') {
      if (!this.#klipperAway.has(view.id)) {
        this.#klipperAway.add(view.id);
        this.#klipperRestarts.set(view.id, this.klipperRestarts(view.id) + 1);
      }
      this.#readyAt.delete(view.id);
    } else if (this.#klipperAway.delete(view.id)) {
      this.#readyAt.set(view.id, this.#deps.clock.now().getTime());
    }
  }

  /** Waits on the farm's timers while the farm holds its heat on the printer (`heatHeldUntil`). */
  async #settled(printerId: string, signal: AbortSignal): Promise<void> {
    for (let until = this.heatHeldUntil(printerId); until !== null; ) {
      const ms = until.getTime() - this.#deps.clock.now().getTime();
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          stop();
          reject(signal.reason);
        };
        const stop = this.#deps.schedule.after(ms, () => {
          signal.removeEventListener('abort', onAbort);
          resolve();
        });
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      });
      until = this.heatHeldUntil(printerId);
    }
  }

  /** The bed targets the farm holds on a printer, for `readyForCommand`; null when it holds none. */
  ourBedTargets(printerId: string): ReadonlyMap<string, number> | null {
    return this.#targets.get(printerId) ?? null;
  }

  /** How far the run's file got, while it uploads. */
  uploadReport(runId: string): UploadProgress | null {
    return this.#uploads.get(runId) ?? null;
  }

  async openRun(
    printerId: string,
    plate: SchedulerPlate,
    opening: RunOpening,
  ): Promise<{ runId: string; allocation: AllocationLine[] } | null> {
    const view = this.#view(printerId);
    const orderId = opening.row?.orderId ?? null;
    const lines = yieldLines(plate.yields).map((line) => ({ ...line, orderId }));
    try {
      const run = await this.#deps.runs.create({
        printerId,
        printerName: view.name,
        versionId: plate.versionId,
        source: 'manager',
        startedBy: opening.startedBy,
        ...(opening.startedVia === undefined ? {} : { startedVia: opening.startedVia }),
        path: null,
        state: 'uploading',
        yields: plate.yields,
        allocation: lines,
        slots: opening.slots,
        overrides: opening.overrides,
        rowId: opening.row?.rowId ?? null,
        creditsOrders: opening.row !== undefined,
        ...(plate.repeat == null ? {} : { loop: { pass: 1, markMm: 0, markS: 0 } }),
        at: this.#deps.clock.now(),
      });
      await this.#raise(run.id, printerId);
      return { runId: run.id, allocation: lines };
    } catch (error) {
      if (error instanceof OpenRunError) return null;
      throw error;
    }
  }

  async endRun(printerId: string, outcome: 'cancelled' | 'error', reason: string): Promise<void> {
    const run = await this.#deps.runs.open(printerId);
    if (run === null) return;
    await this.#deps.runs.setState(run.id, 'ended', this.#deps.clock.now(), { outcome, reason });
    this.#uploads.delete(run.id);
    await this.#raise(run.id, printerId);
  }

  async uploadPlate(printerId: string, plate: SchedulerPlate, signal: AbortSignal): Promise<void> {
    await this.#upload(printerId, (onProgress) =>
      this.#deps.files.ensure(printerId, plate.versionId, signal, onProgress),
    );
  }

  /** Puts a one-off file on the printer for its open run, as `uploadPlate` puts a version's. */
  async uploadOneOff(printerId: string, uploadId: string, signal: AbortSignal): Promise<void> {
    await this.#upload(printerId, (onProgress) =>
      this.#deps.files.ensureUpload(printerId, uploadId, signal, onProgress),
    );
  }

  /** Runs `put` for the printer's open run, telling how far it got, and records the path. */
  async #upload(
    printerId: string,
    put: (onProgress: (sentBytes: number, totalBytes: number) => void) => Promise<{ path: string }>,
  ): Promise<void> {
    const run = await this.#openRun(printerId);
    let reportedAt: number | null = null;
    const report = (progress: UploadProgress) => {
      this.#uploads.set(run.id, progress);
      void this.#raise(run.id, printerId, progress);
    };
    const { path } = await put((sentBytes, totalBytes) => {
      const now = this.#deps.clock.now().getTime();
      if (reportedAt !== null && now - reportedAt < UPLOAD_REPORT_MS) return;
      reportedAt = now;
      report({ sentBytes, totalBytes });
    });
    const total = this.#uploads.get(run.id)?.totalBytes;
    if (total !== undefined) report({ sentBytes: total, totalBytes: total });
    await this.#deps.runs.setState(run.id, 'uploading', this.#deps.clock.now(), { path });
    await this.#raise(run.id, printerId);
  }

  async preheat(
    printerId: string,
    bedTempC: number,
    signal: AbortSignal,
    ignoreStrayHeat = false,
    inRepair = false,
  ): Promise<void> {
    signal.throwIfAborted();
    const adapter = await this.#writer(printerId);
    const run = await this.#openRun(printerId);
    // Right after a Klipper start, the printer's own start-up G-code may still set its heaters.
    await this.#settled(printerId, signal);
    const view = this.#view(printerId);
    // Upload and power can take hours; the printer may have begun something of its own since. Heat
    // the farm set itself, as for a wait (`warm`), is no one else's.
    if (!readyForCommand(view, this.#targets.get(printerId) ?? null, ignoreStrayHeat, inRepair)) {
      throw new StartRefused(`${view.name} is not ready`);
    }
    const limits = adapter.heaterLimits?.() ?? [];
    const targets = view.snapshot.heaters
      .filter((heater) => heater.kind === 'bed')
      .map(({ id }) => {
        const limit = limits.find((candidate) => candidate.id === id)?.maxTempC ?? bedTempC;
        return { heater: id, targetC: Math.min(bedTempC, limit) };
      });
    if (targets.length === 0 || adapter.setBedTargets === undefined) {
      throw new StartRefused('The printer has no bed to heat');
    }
    await this.#deps.runs.setState(run.id, 'preheating', this.#deps.clock.now());
    await this.#raise(run.id, printerId);
    this.#targets.set(printerId, new Map(targets.map((t) => [t.heater, t.targetC])));
    if (ignoreStrayHeat) this.#overStrayHeat.add(printerId);
    await adapter.setBedTargets(targets);
    // The record never holds up a start.
    void this.#recordHeat(view, targets, 'preheat', null);
  }

  /**
   * Heats the beds of a printer with no run to `bedTempC`, clamped to their limits, as the farm's
   * own heat: a cleared printer that waits for the rest of its visit (rethink spec 7.3a). The start
   * that follows heats on from it; `heatersOff` switches it off. Refused for a printer that is not
   * idle or heats to targets other than the farm's, and for one whose Klipper started a moment ago
   * (`heatHeldUntil`): the wait asks again later.
   *
   * `overPreparation` takes over the heat the printer's own preparation for a print left on
   * (`heatToTakeOver`): the beds go to `bedTempC` and every other heater goes off. The preparation
   * heats the nozzle only to wipe it, the start macro heats it to print whether or not it skips the
   * wipe, and filament cooks and oozes in a nozzle that stands hot for the minutes a wait takes.
   */
  async warm(printerId: string, bedTempC: number, overPreparation = false): Promise<void> {
    const adapter = await this.#writer(printerId);
    const view = this.#view(printerId);
    const held = this.heatHeldUntil(printerId);
    if (held !== null) {
      throw new StartRefused(
        `${view.name} settles after a Klipper start until ${held.toISOString()}`,
      );
    }
    if (!readyForCommand(view, this.#targets.get(printerId) ?? null, overPreparation)) {
      throw new StartRefused(`${view.name} is not ready`);
    }
    const limits = adapter.heaterLimits?.() ?? [];
    const targets = view.snapshot.heaters
      .filter((heater) => heater.kind === 'bed')
      .map(({ id }) => {
        const limit = limits.find((candidate) => candidate.id === id)?.maxTempC ?? bedTempC;
        return { heater: id, targetC: Math.min(bedTempC, limit) };
      });
    if (targets.length === 0 || adapter.setBedTargets === undefined) {
      throw new StartRefused('The printer has no bed to heat');
    }
    this.#targets.set(printerId, new Map(targets.map((t) => [t.heater, t.targetC])));
    if (overPreparation) this.#overStrayHeat.add(printerId);
    const others = overPreparation
      ? view.snapshot.heaters.filter(({ kind, target }) => kind !== 'bed' && target > 0)
      : [];
    for (const { id } of others) await adapter.setHeaterTarget?.(id, 0);
    await adapter.setBedTargets(targets);
    const off = others.map(({ id }) => ({ heater: id, targetC: 0 }));
    void this.#recordHeat(view, [...targets, ...off], 'preheat', null);
  }

  /** Whether a reading shows every bed the farm set at the farm's target. */
  #showsOurTargets(view: PrinterView): boolean {
    const ours = this.#targets.get(view.id);
    if (ours === undefined) return false;
    return view.snapshot.heaters.every(({ id, target }) => (ours.get(id) ?? target) === target);
  }

  /**
   * Waits for the beds to reach their targets. A printer that drops away waits as long as the farm
   * waits before it calls a printer offline (`offlineNotifyMin`), since a short loss of the link
   * leaves the printer heating; one that stays away longer, or whose Klipper shuts down, ends it.
   */
  async waitForBed(
    printerId: string,
    bedTempC: number,
    signal: AbortSignal,
    endWhenTargetChanged = false,
  ): Promise<void> {
    const ours = this.#targets.get(printerId);
    /** Beds the printer has shown at the farm's target since the pre-heat. */
    const seen = new Set<string>();
    const graceMs =
      (this.#deps.farm.printerSettings(printerId)?.offlineNotifyMin.value ?? 0) * 60_000;
    const gone = new AbortController();
    const grace: { cancel: (() => void) | null } = { cancel: null };
    const check = (view: PrinterView) => {
      if (shutDown(view)) throw new PrinterAwayError(`${view.name} shut down`);
      if (!reachable(view)) {
        const away = new PrinterAwayError(`${view.name} went away`);
        if (graceMs === 0) throw away;
        grace.cancel ??= this.#deps.schedule.after(graceMs, () => gone.abort(away));
        return false;
      }
      grace.cancel?.();
      grace.cancel = null;
      const beds = view.snapshot.heaters.filter((heater) => heater.kind === 'bed');
      // Every bed is looked at, so a target changed on any of them is seen.
      const hot = beds.map((bed) => {
        const target = ours?.get(bed.id) ?? bedTempC;
        if (bed.target === target) seen.add(bed.id);
        if (bed.target !== target && ours !== undefined) {
          if (endWhenTargetChanged && seen.has(bed.id)) {
            throw new BedTargetChangedError(
              `the bed target of ${view.name} changed to ${bed.target} °C on the printer`,
            );
          }
          // The first reading after `preheat` may be older than the command.
          return false;
        }
        return Math.abs(bed.temperature - target) <= BED_TOLERANCE_C;
      });
      return hot.every(Boolean);
    };
    try {
      await this.#until(printerId, AbortSignal.any([signal, gone.signal]), check);
    } finally {
      grace.cancel?.();
    }
  }

  /** The printer's own listing of a file, asked now; null when the printer lacks it. */
  async listed(printerId: string, path: string): Promise<GcodeEntry | null> {
    const adapter = this.#deps.farm.adapter(printerId);
    const slash = path.lastIndexOf('/');
    const entries = await adapter?.gcodeDirectory?.(slash === -1 ? '' : path.slice(0, slash));
    return entries?.find((entry) => entry.path === path) ?? null;
  }

  async cancelPreheat(printerId: string): Promise<void> {
    await this.heatersOff(printerId);
  }

  async startPrint(printerId: string, _plate: SchedulerPlate): Promise<void> {
    await this.#writer(printerId);
    const run = await this.#openRun(printerId);
    if (run.path === null) throw new StartRefused('The run has no file');
    await this.startPath(printerId, run.path, new Set());
  }

  /**
   * Sends the print of `path`, which the manager recorded on the printer or which is in `also`, and
   * resolves once the printer reports it printing. Rejects with `StartRefused` or `StartUnclear`,
   * or with the reason of `halted`, which stops the wait for that report as `signal` does not: after
   * a manager's shutdown the print may well run.
   */
  async startPath(
    printerId: string,
    path: string,
    also: ReadonlySet<string>,
    signal?: AbortSignal,
    halted?: AbortSignal,
  ): Promise<void> {
    const { runs, clock, printerFiles, schedule } = this.#deps;
    const adapter = await this.#writer(printerId);
    if (adapter.startPrint === undefined) throw new StartRefused('This printer takes no prints');
    const run = await this.#openRun(printerId);
    const recorded = new Set([...(await printerFiles.paths(printerId)), ...also]);
    // The last moment to cancel: a run that reads `starting` is the printer's (spec 5.7).
    signal?.throwIfAborted();
    await runs.setState(run.id, 'starting', clock.now());
    await this.#raise(run.id, printerId);
    halted?.throwIfAborted();
    const prints = (view: PrinterView) =>
      view.snapshot.job.state === 'printing' && view.snapshot.job.filename === path;
    const klipperDown = `${path} did not start: Klipper shut down`;
    try {
      await adapter.startPrint(path, recorded);
      const patience = new AbortController();
      const stop = schedule.after(START_CONFIRM_MS, () => patience.abort());
      const giveUp =
        halted === undefined ? patience.signal : AbortSignal.any([patience.signal, halted]);
      await this.#until(printerId, giveUp, (view) => prints(view) || shutDown(view))
        .catch(() => {
          halted?.throwIfAborted();
          throw new StartUnclear(`${path} did not show as printing`);
        })
        .finally(stop);
      if (shutDown(this.#view(printerId))) throw new StartRefused(klipperDown);
    } catch (error) {
      if (!(error instanceof StartUnclear)) throw error;
      halted?.throwIfAborted();
      // A Klipper that shut down prints nothing, so there is nothing unclear to ask a person.
      if (shutDown(this.#view(printerId))) throw new StartRefused(klipperDown);
      if (!prints(this.#view(printerId))) {
        await runs.setState(run.id, 'unclear', clock.now());
        await this.#raise(run.id, printerId);
        throw error;
      }
    }
    this.#targets.delete(printerId);
    this.#overStrayHeat.delete(printerId);
    const current = await runs.get(run.id);
    if (current?.state === 'starting') {
      await runs.setState(run.id, 'printing', clock.now());
      await this.#raise(run.id, printerId);
    }
  }

  /**
   * Switches off the beds the farm turned on; nothing while a job runs, and a bed with another target
   * than the farm's stays as it is, like any heater a person set. A printer that is away is switched
   * off once it is back, if the targets still stand then (M2b plan, review focus 2).
   */
  async heatersOff(printerId: string): Promise<void> {
    await this.#switchOff(printerId, false);
  }

  /**
   * Homes the printer unless it is homed already (M2b spec 5.7, step 3); rejects with the printer's
   * message when the homing fails.
   */
  async home(printerId: string): Promise<void> {
    const adapter = await this.#writer(printerId);
    if (adapter.home === undefined)
      throw new Error('This printer cannot be homed from the manager');
    await adapter.home();
  }

  /** Switches off every heater of the printer, whoever set it, as a person asked. */
  async everyHeaterOff(printerId: string, by: HeaterActor): Promise<void> {
    const adapter = await this.#writer(printerId);
    if (adapter.heatersOff === undefined) throw new Error('This printer has no heaters to switch');
    const before = this.#deps.farm.view(printerId);
    await adapter.heatersOff();
    if (before === null) return;
    const writes = before.snapshot.heaters.map(({ id }) => ({ heater: id, targetC: 0 }));
    await this.#recordHeat(before, writes, 'person', by);
  }

  /**
   * Heats one nozzle of a paused print for a person on the way (preparation spec 4, R23), through
   * the write guard, and records it as `visit_prep` with the target it found. Never all heaters.
   */
  async setNozzle(printerId: string, heater: string, targetC: number): Promise<PrepHeat> {
    const adapter = await this.#writer(printerId);
    if (adapter.setHeaterTarget === undefined)
      throw new Error('This printer has no heaters to set');
    const view = this.#view(printerId);
    const found = view.snapshot.heaters.find((reading) => reading.id === heater);
    if (found === undefined) throw new Error(`${view.name} has no heater ${heater}`);
    await adapter.setHeaterTarget(heater, targetC);
    const heat = {
      printerId,
      heater,
      setC: targetC,
      foundC: found.target,
      setAt: this.#deps.clock.now(),
    };
    await this.#recordHeat(view, [{ heater, targetC }], 'visit_prep', null);
    return heat;
  }

  /**
   * Sets back the target the farm found before `heat`, by `heatBack` (P4.3): only while the job is
   * paused in the pause the farm heated, the target is still the farm's and no spool was replaced.
   * The state is read again right before the command; a printer that is away is taken back once it
   * returns (`later`). For a while after, a print found running with that nozzle at 0 is heated
   * again and warned of.
   */
  async takeNozzleBack(heat: PrepHeat, spoolReplaced: boolean): Promise<'set' | 'left' | 'later'> {
    const view = this.#deps.farm.view(heat.printerId);
    if (view === null) return 'left';
    if (!reachable(view)) {
      const later = this.#backWhenBack.get(heat.printerId) ?? [];
      later.push({ heat, spoolReplaced });
      this.#backWhenBack.set(heat.printerId, later);
      return 'later';
    }
    const reading = view.snapshot.heaters.find((candidate) => candidate.id === heat.heater);
    const since = view.waitingSince?.getTime() ?? Number.POSITIVE_INFINITY;
    const back =
      reading === undefined
        ? null
        : heatBack({
            samePause:
              view.state === 'paused' &&
              view.snapshot.job.state === 'paused' &&
              since <= heat.setAt.getTime(),
            targetNow: reading.target,
            setC: heat.setC,
            foundC: heat.foundC,
            spoolReplaced,
          });
    if (spoolReplaced) await this.#settle(heat, 'spool_replaced');
    if (back === null) return 'left';
    const adapter = await this.#writer(heat.printerId);
    if (adapter.setHeaterTarget === undefined) return 'left';
    await adapter.setHeaterTarget(heat.heater, back);
    await this.#settle(heat, 'taken_back');
    await this.#recordHeat(view, [{ heater: heat.heater, targetC: back }], 'take_back', null);
    const watched = this.#reheat.get(heat.printerId) ?? [];
    watched.push({ heat, until: this.#deps.clock.now().getTime() + REHEAT_WATCH_MS });
    this.#reheat.set(heat.printerId, watched);
    return 'set';
  }

  /** Heats a nozzle again that the farm took back from a print that ran by then (P4.3). */
  async #reheatIfPrinting(view: PrinterView): Promise<void> {
    const watched = this.#reheat.get(view.id);
    if (watched === undefined) return;
    const job = view.snapshot.job.state;
    const now = this.#deps.clock.now().getTime();
    // A job that ended, or a reading that does not know, ends the watch: the job is gone.
    const left =
      reachable(view) && (job === 'paused' || job === 'printing')
        ? watched.filter((entry) => entry.until > now)
        : [];
    if (job === 'printing') {
      for (const entry of [...left]) {
        const reading = view.snapshot.heaters.find((heater) => heater.id === entry.heat.heater);
        if (reading === undefined || reading.target !== 0) continue;
        left.splice(left.indexOf(entry), 1);
        const { heater, setC } = entry.heat;
        const adapter = await this.#writer(view.id);
        await adapter.setHeaterTarget?.(heater, setC);
        await this.#recordHeat(view, [{ heater, targetC: setC }], 'visit_prep', null);
        // Not awaited: this runs inside the printer's own update, which the warning waits for.
        this.#deps.farm
          .nozzleResetWhilePrinting(view.id, heater, setC)
          .catch((error: unknown) => this.#deps.onHookError(error, TAP));
      }
    }
    if (left.length === 0) this.#reheat.delete(view.id);
    else this.#reheat.set(view.id, left);
  }

  async #settle(heat: PrepHeat, reason: 'taken_back' | 'spool_replaced'): Promise<void> {
    try {
      await this.#deps.heat?.settle(heat.printerId, heat.heater, reason);
    } catch (error) {
      this.#deps.onHookError(error, TAP);
    }
  }

  /** Records commands sent to heaters; a record that fails never fails the command. */
  async #recordHeat(...args: Parameters<HeaterWrites['wrote']>): Promise<void> {
    try {
      await this.#deps.heat?.wrote(...args);
    } catch (error) {
      this.#deps.onHookError(error, TAP);
    }
  }

  /**
   * `back` asks for a target that still stands. Otherwise a bed the view shows at 0 counts too: right
   * after `preheat` the view may be older than the command. Over stray heat every bed of ours goes,
   * since that older view shows the target the start replaced.
   */
  async #switchOff(printerId: string, back: boolean): Promise<void> {
    const ours = this.#targets.get(printerId);
    const view = this.#deps.farm.view(printerId);
    if (ours === undefined || view === null) return;
    if (!reachable(view)) {
      this.#offWhenBack.add(printerId);
      return;
    }
    this.#offWhenBack.delete(printerId);
    this.#targets.delete(printerId);
    const overStrayHeat = this.#overStrayHeat.delete(printerId);
    if (jobRuns(view)) return;
    const beds = view.snapshot.heaters.filter(
      (heater) =>
        ours.has(heater.id) &&
        (heater.target === ours.get(heater.id) || overStrayHeat || (!back && heater.target === 0)),
    );
    if (beds.length === 0) return;
    const adapter = await this.#writer(printerId);
    if (adapter.setBedTargets === undefined) return;
    const writes = beds.map(({ id }) => ({ heater: id, targetC: 0 }));
    await adapter.setBedTargets(writes);
    void this.#recordHeat(view, writes, 'start_cancelled', null);
  }

  #view(printerId: string): PrinterView {
    const view = this.#deps.farm.view(printerId);
    if (view === null) throw new PrinterAwayError(`Unknown printer ${printerId}`);
    return view;
  }

  async #openRun(printerId: string) {
    const run = await this.#deps.runs.open(printerId);
    if (run === null) throw new Error(`The printer ${printerId} has no open run`);
    return run;
  }

  async #writer(printerId: string): Promise<PrinterAdapter> {
    const adapter = this.#deps.farm.adapter(printerId);
    if (adapter === null) throw new PrinterAwayError(`Unknown printer ${printerId}`);
    return adapter;
  }

  async #raise(runId: string, printerId: string, upload?: UploadProgress): Promise<void> {
    await callSafely(
      this.#deps.hooks.runChanged,
      { runId, printerId, ...(upload === undefined ? {} : { upload }) },
      this.#deps.onHookError,
    );
  }

  /** Resolves once `check` holds for the printer's view; a throw from `check` rejects. */
  #until(
    printerId: string,
    signal: AbortSignal,
    check: (view: PrinterView) => boolean,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const watchers = this.#watchers.get(printerId) ?? new Set();
      this.#watchers.set(printerId, watchers);
      const done = () => {
        watchers.delete(look);
        signal.removeEventListener('abort', aborted);
      };
      const aborted = () => {
        done();
        reject(signal.reason);
      };
      const look = () => {
        try {
          if (!check(this.#view(printerId))) return;
        } catch (error) {
          done();
          reject(error);
          return;
        }
        done();
        resolve();
      };
      if (signal.aborted) {
        reject(signal.reason);
        return;
      }
      watchers.add(look);
      signal.addEventListener('abort', aborted);
      look();
    });
  }
}
