import {
  type ActionVia,
  type Allocation,
  type AllocationLine,
  type Clock,
  callSafely,
  type DispatchJobEnd,
  type FarmHooks,
  type FarmRuntime,
  type KlipperRestartKind,
  type PlateVersion,
  type PowerBudget,
  type PowerClaim,
  type PrintRun,
  printTimeS,
  type RunOverrides,
  type RunSlot,
  readyForCommand,
  type Scheduler,
  type SchedulerPlate,
  StartRefused,
  StartUnclear,
} from '@plastic-barrel/core';
import {
  OpenRunError,
  type PlateRepository,
  type PlateUpload,
  type PlateUploadRepository,
  type PrinterFileRepository,
  type PrinterLogRepository,
  type PrintRunRepository,
} from '@plastic-barrel/db';
import type { MoonrakerDispatcher } from './dispatcher.ts';
import type { HeaterActor } from './heat-watch.ts';
import type { PrintBlocks } from './print-blocks.ts';
import { PrintWritesOffError } from './printer-files.ts';

/**
 * What a start prints: a plate version with its allocation, a file already on the printer, or a
 * one-off upload the farm read and keeps (plain printing 5.1), which has no allocation.
 */
export type StartTarget =
  | { kind: 'version'; versionId: string; lines: AllocationLine[] }
  | { kind: 'file'; path: string; sizeBytes: number; modifiedAt: Date; bedTempC: number | null }
  | { kind: 'upload'; uploadId: string };

export interface StartRequest {
  printerId: string;
  target: StartTarget;
  slots: RunSlot[];
  /** Whoever started it; null for a start nobody asked for by name, such as a repeat from the printer. */
  by: string | null;
  /**
   * Where the start came from: an action channel, or `slicer` for a file a slicer sent with a
   * printer chosen; left out for a start the scheduler made.
   */
  via?: ActionVia | 'slicer';
  overrideBlock: boolean;
  power: 'wait' | 'over_budget';
  /** The person who chose to start over stray heat (spec 5.6), by name for the printer log. */
  overHeat?: { by: string | null };
  /** Spools the printer's tool macros name that a person replaced in the dialog. */
  replacedSpools?: string[];
}

export type StartConflictCode =
  | 'start_in_progress'
  | 'action_in_progress'
  | 'action_waiting'
  | 'stop_in_progress'
  | 'too_late'
  | 'not_found'
  | 'not_unclear';

/**
 * Who holds a printer's lock: a print start, a person's action on the printer, or the bookkeeping
 * after an emergency stop or a restart, which take the printer from any other holder (F188).
 */
export type LockHolder = 'start' | 'action' | 'stop' | 'restart';

/** What the work under a printer's lock is given. */
export interface PrinterLock {
  /** Aborted when an emergency stop or a restart takes the printer: the work stops waiting. */
  readonly halt: AbortSignal;
  /** Says that the work waits for Klipper, so whoever meets the lock is told so. */
  waiting(): void;
}

/** A start or its follow-up cannot be done now; the code says why. */
export class StartConflict extends Error {
  readonly code: StartConflictCode;

  constructor(code: StartConflictCode, message: string) {
    super(message);
    this.name = 'StartConflict';
    this.code = code;
  }
}

/** The reason of a run an emergency stop ended. */
const EMERGENCY_STOP = 'emergency_stop';

/** Why a start or an action ended when the server stopped. */
const MANAGER_STOPPED = 'the manager stopped';

/** The reason of a run a firmware restart of a running Klipper ended. */
const FIRMWARE_RESTART = 'firmware_restart';

/**
 * How long an emergency stop or a restart lets the holder it took the printer from wind down before
 * it writes down what it cut off. Holders stop at the halt, so this only bounds a holder that hangs.
 */
const TAKE_OVER_WAIT_MS = 10_000;

/** A person cancelled the start (spec 5.7). */
class StartCancelled extends Error {}

/** The scheduler took its start back: the reservation changed or went (M3 plan Task 7.4). */
class StartWithdrawn extends StartCancelled {}

/**
 * The scheduler's own check refused the next command of its start: the printer was taken, a block
 * began, a guard vetoed (M3 plan Task 7.4). Nothing went wrong on the printer.
 */
export class ScheduledStop extends Error {}

/** The steps of a scheduled start at which the scheduler checks the printer again. */
export type ScheduledStep = 'open' | 'upload' | 'preheat' | 'start';

/** A start the scheduler asks for: its reservation's plate for its orders (M3 plan Task 7.4). */
export interface ScheduledStartRequest {
  printerId: string;
  plate: SchedulerPlate;
  allocation: Allocation;
  leadOrderId: string;
  slots: RunSlot[];
  /** Throws `ScheduledStop` when the printer may not take the command of `step` now. */
  check(step: ScheduledStep): Promise<void>;
  /** Called once the printer acknowledged the pre-heat. */
  preheatSent(): Promise<void>;
}

/**
 * Settles as `work` does, or rejects with the halt's reason as soon as an emergency stop or a
 * restart takes the printer: the command may still be queued in Klipper, but nobody waits for it.
 */
export function untilHalted<T>(work: Promise<T>, halt: AbortSignal): Promise<T> {
  if (halt.aborted) return Promise.reject(halt.reason);
  return new Promise((resolve, reject) => {
    const onHalt = () => reject(halt.reason);
    halt.addEventListener('abort', onHalt, { once: true });
    work.then(resolve, reject).finally(() => halt.removeEventListener('abort', onHalt));
  });
}

/** Whether the printer took a command; its failure is the caller's to answer. */
function tookIt(sent: Promise<void>): Promise<boolean> {
  return sent.then(
    () => true,
    () => false,
  );
}

/** The bed did not reach its temperature in time; the message is the run's reason. */
class PreheatTimedOut extends Error {}

/** The homing sent while the bed heated failed; the message is the run's reason. */
class HomingFailed extends Error {}

export interface PrinterStartsDeps {
  farm: FarmRuntime;
  hooks: FarmHooks;
  runs: PrintRunRepository;
  plates: PlateRepository;
  printerFiles: PrinterFileRepository;
  uploads: Pick<PlateUploadRepository, 'get'>;
  printerLog: PrinterLogRepository;
  dispatcher: MoonrakerDispatcher;
  power: PowerBudget;
  blocks: PrintBlocks;
  clock: Clock;
  schedule: Scheduler;
  onHookError: (error: unknown, tap: string) => void;
}

/**
 * What a start prints, read once before its run: a version's plate, or a one-off upload with its
 * reading; neither for a file on the printer.
 */
interface Printed {
  plate: SchedulerPlate | null;
  upload: PlateUpload | null;
}

/** One holder of a printer's lock, mostly a start under way: what cancels it and what it holds. */
interface OpenStart {
  holder: LockHolder;
  /** Whether the holder waits for Klipper; see `PrinterLock.waiting`. */
  waiting: boolean;
  runId: string | null;
  control: AbortController;
  /**
   * Aborted by an emergency stop or a restart, which also ends the wait for the printer to report
   * the print, or for Klipper to answer a person's action.
   */
  halt: AbortController;
  claim: PowerClaim | null;
  finished: Promise<void>;
  /** Whether a scheduled start runs here; a person's start cannot take its place (M3 plan 7.4). */
  scheduled: boolean;
}

function plateFor(
  plate: {
    id: string;
    name: string;
    printerProfileId: string;
    requiredTags: string[];
    hassle: SchedulerPlate['hassle'];
  },
  version: PlateVersion,
): SchedulerPlate {
  return {
    id: plate.id,
    versionId: version.id,
    name: plate.name,
    profileId: plate.printerProfileId,
    requiredTags: plate.requiredTags,
    durationS: version.durationS ?? 0,
    historyS: version.historyS ?? null,
    filamentG: version.slots.reduce((sum, slot) => sum + slot.grams, 0),
    bedTempC: version.bedTempC ?? 0,
    yields: version.yields,
    slots: version.slots.map((slot) => ({
      slot: slot.slot,
      compatibleFilamentIds: null,
      material: '',
      filamentG: slot.grams,
      feed: slot.feed,
    })),
    hassle: plate.hassle,
    roles: version.roles,
  };
}

/** Runs the start sequence of spec 5.7, one start per printer at a time (M2b plan R9). */
export class PrinterStarts {
  readonly #deps: PrinterStartsDeps;
  readonly #open = new Map<string, OpenStart>();

  constructor(deps: PrinterStartsDeps) {
    this.#deps = deps;
  }

  /** Whether a start, or another holder of the lock, holds the printer now. */
  holds(printerId: string): boolean {
    return this.#open.has(printerId);
  }

  /** Why the lock refuses another holder now, or null while it is free. */
  conflict(printerId: string): StartConflict | null {
    const open = this.#open.get(printerId);
    if (open === undefined) return null;
    if (open.holder === 'start') {
      return new StartConflict('start_in_progress', 'A start is under way on this printer');
    }
    if (open.holder === 'action') {
      return open.waiting
        ? new StartConflict(
            'action_waiting',
            'Klipper is still running a command, and an action waits for it',
          )
        : new StartConflict('action_in_progress', 'Another action is under way on this printer');
    }
    return new StartConflict(
      'stop_in_progress',
      'An emergency stop or a restart is under way on this printer',
    );
  }

  /**
   * Holds the printer's lock while `work` runs; a second holder is refused, not queued. An emergency
   * stop or a restart may take the printer meanwhile: `lock.halt` then aborts, and `work` should
   * stop waiting for the printer.
   */
  async withLock<T>(
    printerId: string,
    work: (lock: PrinterLock) => Promise<T>,
    holder: LockHolder = 'start',
  ): Promise<T> {
    const conflict = this.conflict(printerId);
    if (conflict !== null) throw conflict;
    const open = this.#newOpen(holder);
    this.#open.set(printerId, open);
    const running = work({
      halt: open.halt.signal,
      waiting: () => {
        open.waiting = true;
      },
    });
    open.finished = running.then(
      () => {},
      () => {},
    );
    try {
      return await running;
    } finally {
      await this.#release(printerId, open);
    }
  }

  #newOpen(holder: LockHolder): OpenStart {
    return {
      holder,
      waiting: false,
      runId: null,
      control: new AbortController(),
      halt: new AbortController(),
      claim: null,
      finished: Promise.resolve(),
      scheduled: false,
    };
  }

  /** Lets go of the lock, unless an emergency stop or a restart took it in the meantime. */
  async #release(printerId: string, open: OpenStart): Promise<void> {
    if (this.#open.get(printerId) !== open) return;
    this.#open.delete(printerId);
    await this.#deps.farm.noteStart(printerId, null);
  }

  /**
   * Takes the printer from whoever holds it, at once: the holder is halted with `reason`, and the
   * lock passes to `holder` until `after` has run. `after` gets the holder it took over from, which
   * it may wait for with `#woundDown`. A failure in `after` is only logged.
   */
  #takeOver(
    printerId: string,
    holder: 'stop' | 'restart',
    reason: StartCancelled,
    after: (previous: OpenStart | undefined) => Promise<void>,
  ): void {
    const previous = this.#open.get(printerId);
    previous?.halt.abort(reason);
    previous?.control.abort(reason);
    const open = this.#newOpen(holder);
    this.#open.set(printerId, open);
    open.finished = (async () => {
      try {
        await after(previous);
      } catch (failure) {
        this.#deps.onHookError(failure, 'print-start');
      } finally {
        await this.#release(printerId, open);
      }
    })();
  }

  /** Waits for a holder that was taken over to wind down, but never longer than a hang allows. */
  async #woundDown(previous: OpenStart | undefined): Promise<void> {
    if (previous === undefined) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, TAKE_OVER_WAIT_MS);
    });
    try {
      await Promise.race([previous.finished, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Creates the run and runs the sequence in the background; resolves once the run exists. */
  start(request: StartRequest): Promise<string> {
    return new Promise((resolve, reject) => {
      this.withLock(request.printerId, async () => {
        const open = this.#open.get(request.printerId);
        if (open === undefined) throw new Error('The lock is gone');
        const printed = await this.#printed(request.target);
        const run = await this.#createRun(request, printed);
        open.runId = run.id;
        resolve(run.id);
        await this.#sequence(request, printed, run, open);
      }).catch(reject);
    });
  }

  /**
   * Runs the scheduler's start of a reserved plate under the printer's lock, which a person's start
   * shares: the same sequence as `start`, with the scheduler's checks before the upload, the
   * pre-heat and the print (M3 plan Task 7.4). Opens no run when the reservation's lead order gets
   * nothing. Aborting `signal` takes the start back until the print is sent. Resolves with how the
   * start ended; never rejects for the printer's sake.
   */
  async startScheduled(
    request: ScheduledStartRequest,
    signal: AbortSignal,
  ): Promise<DispatchJobEnd | { kind: 'no_run' }> {
    const { printerId, plate } = request;
    try {
      return await this.withLock(printerId, async () => {
        const open = this.#open.get(printerId);
        if (open === undefined) throw new Error('The lock is gone');
        open.scheduled = true;
        // A job that found the printer taken from it stops as its own check would have stopped it.
        const withdraw = () =>
          open.control.abort(
            signal.reason instanceof ScheduledStop
              ? signal.reason
              : new StartWithdrawn(String(signal.reason ?? 'withdrawn')),
          );
        if (signal.reason instanceof ScheduledStop) throw signal.reason;
        if (signal.aborted) return { kind: 'aborted' as const };
        signal.addEventListener('abort', withdraw);
        try {
          await request.check('open');
          const opened = await this.#deps.dispatcher.openRun(printerId, plate, {
            allocation: {
              kind: 'orders',
              allocation: request.allocation,
              leadOrderId: request.leadOrderId,
            },
            slots: request.slots,
            startedBy: null,
            overrides: { block: null, overBudget: false },
          });
          if (opened === null) return { kind: 'no_run' as const };
          const run = await this.#deps.runs.get(opened.runId);
          if (run === null) throw new Error('The scheduled run is gone');
          open.runId = run.id;
          const start: StartRequest = {
            printerId,
            target: { kind: 'version', versionId: plate.versionId, lines: opened.allocation },
            slots: request.slots,
            by: null,
            overrideBlock: false,
            power: 'wait',
          };
          return await this.#sequence(start, { plate, upload: null }, run, open, request);
        } finally {
          signal.removeEventListener('abort', withdraw);
        }
      });
    } catch (error) {
      if (error instanceof StartConflict) {
        return { kind: 'failed', reason: 'a start is under way', retry: 'after_tick' };
      }
      if (error instanceof ScheduledStop) {
        return { kind: 'failed', reason: error.message, retry: 'after_tick' };
      }
      throw error;
    }
  }

  /** Stops a start that has not reached `starting`; after it, the print is the printer's. */
  async cancel(runId: string, _by: string): Promise<void> {
    const run = await this.#deps.runs.get(runId);
    if (run === null) throw new StartConflict('not_found', 'No such run');
    const open = run.printerId === null ? undefined : this.#open.get(run.printerId);
    const before =
      run.state === 'waiting_for_power' || run.state === 'uploading' || run.state === 'preheating';
    if (!before || open === undefined || open.runId !== runId) {
      throw new StartConflict('too_late', 'The start has gone too far to cancel');
    }
    open.control.abort(new StartCancelled('cancelled'));
    await open.finished;
    // The sequence may have passed its last check while the state read above was still true.
    const after = await this.#deps.runs.get(runId);
    if (after?.outcome !== 'cancelled') {
      throw new StartConflict('too_late', 'The start had gone too far to cancel');
    }
  }

  /**
   * Halts the printer, and resolves as soon as the printer took the stop: nothing that holds the
   * printer delays it (F188). Whoever held the printer is halted; a start under way is cancelled and
   * gives its power slot back. After the answer the stop ends what it cut off: a run the printer had
   * is an error and lands no parts, and the printer needs a check. No new start or action goes
   * until that is done. Rejects only when the printer did not take the stop; a start not yet at the
   * printer is cancelled even then, since a person wanted it to stop.
   */
  async emergencyStop(printerId: string, by: string | null): Promise<void> {
    const adapter = this.#deps.farm.adapter(printerId);
    if (adapter?.emergencyStop === undefined) throw new Error('This printer has no emergency stop');
    const sent = adapter.emergencyStop();
    // Halt the holder before the answer: the news of the shutdown may come first, and would read as
    // a failed start.
    this.#takeOver(printerId, 'stop', new StartCancelled(EMERGENCY_STOP), async (previous) => {
      if (!(await tookIt(sent))) return;
      await this.#afterStop(printerId, by, previous);
    });
    await sent;
  }

  /** Once the printer took the stop it has stopped, so a failure from here on is only logged. */
  async #afterStop(printerId: string, by: string | null, previous?: OpenStart): Promise<void> {
    const { farm, printerLog, clock, dispatcher, onHookError } = this.#deps;
    const note = (failure: unknown) => onHookError(failure, 'print-start');
    if (farm.view(printerId)?.mode !== 'out_of_service') {
      await farm.latchNeedsCheck(printerId, 'emergency_stop').catch(note);
    }
    await printerLog
      .addEvent(printerId, { condition: 'emergency_stop', subject: by }, clock.now())
      .catch(note);
    await this.#woundDown(previous);
    await dispatcher.endRun(printerId, 'error', EMERGENCY_STOP).catch(note);
  }

  /**
   * Restarts Klipper and logs who asked, and resolves as soon as the printer took it: nothing that
   * holds the printer refuses or delays it (F188). A restart goes to a Klipper in `shutdown` or
   * `error`; a firmware restart with `interrupt` also to one that runs, which ends what it does: a
   * start under way is cancelled, a print is an error, and the printer needs a check. A check the
   * printer latched stays: a person still looks it over. Rejects when the printer did not take it.
   */
  async restart(
    printerId: string,
    kind: KlipperRestartKind,
    by: string | null,
    interrupt = false,
  ): Promise<void> {
    const { farm, printerLog, clock, dispatcher, onHookError } = this.#deps;
    const adapter = farm.adapter(printerId);
    if (adapter?.restart === undefined) throw new Error('This printer has no restart');
    const condition = kind === 'firmware' ? 'firmware_restart' : 'klipper_restart';
    const view = farm.view(printerId);
    const running = view?.snapshot.klippy === 'ready' || view?.snapshot.klippy === 'startup';
    const job = view?.snapshot.job.state;
    const printing = running && (job === 'printing' || job === 'paused');
    const sent = adapter.restart(kind, { interrupt });
    this.#takeOver(printerId, 'restart', new StartCancelled(condition), async (previous) => {
      if (!(await tookIt(sent))) return;
      const note = (failure: unknown) => onHookError(failure, 'print-start');
      await printerLog.addEvent(printerId, { condition, subject: by }, clock.now()).catch(note);
      await this.#woundDown(previous);
      // A start the restart cancelled has ended its run itself; a print is cut off here.
      if (!printing) return;
      if (farm.view(printerId)?.mode !== 'out_of_service') {
        await farm.latchNeedsCheck(printerId, 'print_failed').catch(note);
      }
      await dispatcher.endRun(printerId, 'error', FIRMWARE_RESTART).catch(note);
    });
    await sent;
  }

  /**
   * Switches off every heater on a person's word; a start under way keeps its heat (spec 5.3). `by`
   * names the person in the printer log, `actor` in the record of heater commands.
   */
  heatersOff(printerId: string, by: string | null, actor: HeaterActor): Promise<void> {
    const { dispatcher, printerLog, clock, onHookError } = this.#deps;
    return this.withLock(
      printerId,
      async ({ halt }) => {
        await untilHalted(dispatcher.everyHeaterOff(printerId, actor), halt);
        await printerLog
          .addEvent(printerId, { condition: 'heaters_off', subject: by }, clock.now())
          .catch((failure: unknown) => onHookError(failure, 'print-start'));
      },
      'action',
    );
  }

  /** A person's answer to an unclear start (M2b plan R11). */
  async resolveUnclear(runId: string, printing: boolean, _by: string): Promise<void> {
    const { runs, clock, dispatcher, hooks, onHookError } = this.#deps;
    const run = await runs.get(runId);
    if (run === null) throw new StartConflict('not_found', 'No such run');
    if (run.state !== 'unclear' || run.printerId === null) {
      throw new StartConflict('not_unclear', 'The run is not unclear');
    }
    if (printing) {
      await runs.setState(run.id, 'printing', clock.now());
    } else {
      await dispatcher.heatersOff(run.printerId);
      await runs.setState(run.id, 'ended', clock.now(), {
        outcome: 'error',
        reason: 'it did not start',
      });
    }
    await callSafely(hooks.runChanged, { runId, printerId: run.printerId }, onHookError);
  }

  /**
   * Cancels what is under way; a shutdown leaves the rest to the next start (M2b plan R10). An
   * action that waits for Klipper stops waiting, or the shutdown would wait with it (F188).
   */
  async stop(): Promise<void> {
    const open = [...this.#open.values()];
    for (const holder of open) {
      const stopped = new StartCancelled(MANAGER_STOPPED);
      if (holder.holder !== 'start') holder.halt.abort(stopped);
      holder.control.abort(stopped);
    }
    await Promise.all(open.map((holder) => holder.finished));
  }

  async #printed(target: StartTarget): Promise<Printed> {
    if (target.kind === 'file') return { plate: null, upload: null };
    if (target.kind === 'upload') {
      const upload = await this.#deps.uploads.get(target.uploadId);
      // A file that was discarded or linked meanwhile is no longer a one-off file to print.
      if (upload?.state !== 'one_off') {
        throw new StartConflict('not_found', 'No such one-off file');
      }
      return { plate: null, upload };
    }
    const version = await this.#deps.plates.version(target.versionId);
    const plate = version === null ? null : await this.#deps.plates.get(version.plateId);
    if (version === null || plate === null) {
      throw new StartConflict('not_found', 'No such version');
    }
    return { plate: plateFor(plate, version), upload: null };
  }

  /** Records the block a person started through, as soon as it is known. */
  #overrides(request: StartRequest): RunOverrides {
    return {
      block: this.#blockNow(request),
      overBudget: false,
      ...(request.overHeat === undefined ? {} : { strayHeat: true }),
      ...(request.replacedSpools === undefined ? {} : { replacedSpools: request.replacedSpools }),
    };
  }

  #blockNow(request: StartRequest): RunOverrides['block'] {
    const blocking = this.#deps.blocks.schedule.at(
      request.printerId,
      this.#deps.clock.now(),
    ).blocking;
    const block = blocking[0];
    return block === undefined ? null : { id: block.id, note: block.note };
  }

  async #createRun(request: StartRequest, { plate }: Printed): Promise<PrintRun> {
    const { target, printerId, by, via, slots } = request;
    const { dispatcher, farm, runs, clock } = this.#deps;
    const overrides = this.#overrides(request);
    if (plate !== null && target.kind === 'version') {
      const opened = await dispatcher.openRun(printerId, plate, {
        allocation: { kind: 'batches', lines: target.lines },
        slots,
        startedBy: by,
        ...(via === undefined ? {} : { startedVia: via }),
        overrides,
      });
      const run = opened === null ? null : await runs.get(opened.runId);
      if (run === null) throw new StartConflict('start_in_progress', 'The printer has an open run');
      return run;
    }
    if (target.kind === 'version') throw new Error('A version start needs its plate');
    try {
      const run = await runs.create({
        printerId,
        printerName: farm.view(printerId)?.name ?? '',
        versionId: null,
        ...(target.kind === 'upload' ? { uploadId: target.uploadId } : {}),
        source: 'manager',
        startedBy: by,
        ...(via === undefined ? {} : { startedVia: via }),
        path: target.kind === 'file' ? target.path : null,
        // A one-off upload goes to the printer first, as a version's file does.
        state: target.kind === 'file' ? 'waiting_for_power' : 'uploading',
        yields: {},
        allocation: [],
        slots,
        overrides,
        at: clock.now(),
      });
      await callSafely(
        this.#deps.hooks.runChanged,
        { runId: run.id, printerId },
        this.#deps.onHookError,
      );
      if (target.kind === 'upload') {
        // The file left to the farm no longer waits for a printer (plain printing 4.5).
        await farm
          .closeAbout(
            'one_off_waiting',
            null,
            'print_started',
            (n) => n.upload?.uploadId === target.uploadId,
          )
          .catch((error: unknown) => this.#deps.onHookError(error, 'closeAbout'));
      }
      return run;
    } catch (error) {
      if (error instanceof OpenRunError) {
        throw new StartConflict('start_in_progress', 'The printer has an open run');
      }
      throw error;
    }
  }

  async #sequence(
    request: StartRequest,
    printed: Printed,
    run: PrintRun,
    open: OpenStart,
    scheduled?: ScheduledStartRequest,
  ): Promise<DispatchJobEnd> {
    const { printerId, target } = request;
    const { dispatcher, runs, printerLog, clock } = this.#deps;
    const { plate, upload } = printed;
    const { signal } = open.control;
    const overHeat = request.overHeat !== undefined;
    try {
      await this.#noteEnd(request, printed);
      if (request.overHeat !== undefined) {
        const subject = request.overHeat.by;
        await printerLog.addEvent(
          printerId,
          { condition: 'start_over_heat', subject },
          clock.now(),
        );
      }
      if (plate !== null) {
        await scheduled?.check('upload');
        await dispatcher.uploadPlate(printerId, plate, signal);
      }
      if (upload !== null) await dispatcher.uploadOneOff(printerId, upload.id, signal);
      const path = target.kind === 'file' ? target.path : (await runs.get(run.id))?.path;
      if (path === null || path === undefined) throw new StartRefused('The run has no file');
      const bedTempC = this.#bedOf(target, printed);
      await this.#claimPower(request, run, open);
      if (bedTempC !== null) {
        await scheduled?.check('preheat');
        await dispatcher.preheat(printerId, bedTempC, signal, overHeat);
        await scheduled?.preheatSent();
        const homing = this.#homeWhileHeating(printerId);
        await this.#waitForBed(
          printerId,
          bedTempC,
          AbortSignal.any([signal, homing.failed]),
          scheduled !== undefined,
        );
        // The bed is warm: the heat-up the farm started is over (spec 4.4.2).
        open.claim?.release();
        open.claim = null;
        await homing.done;
      }
      await this.#lastChecks(request, path, scheduled);
      signal.throwIfAborted();
      const also = new Set(target.kind === 'file' ? [path] : []);
      await dispatcher.startPath(printerId, path, also, signal, open.halt.signal);
      // A start without a known bed temperature had no heat-up to wait for; it holds until it prints.
      open.claim?.release();
      open.claim = null;
      return { kind: 'started' };
    } catch (error) {
      return await this.#stopped(request, run, open, error);
    }
  }

  /**
   * Tells the farm when the print should end: after the bed's heating time and the print's own, from
   * the version's finished prints when it has any, else the slicer's; a one-off file's from the
   * slicer's time in the farm's reading of it (plain printing 5.2).
   */
  async #noteEnd({ printerId, target }: StartRequest, printed: Printed): Promise<void> {
    const { farm, clock } = this.#deps;
    const { plate, upload } = printed;
    const printS = plate !== null ? printTimeS(plate) : (upload?.analysis.printTimeS ?? 0);
    if (printS === 0) return;
    const bedTempC = this.#bedOf(target, printed) ?? 0;
    const heatS = bedTempC > 0 ? (farm.printerSettings(printerId)?.preheatMin.value ?? 0) * 60 : 0;
    await farm.noteStart(printerId, new Date(clock.now().getTime() + (heatS + printS) * 1000));
  }

  /**
   * The bed temperature the farm heats to before the print: the version's, a one-off file's first
   * layer from the reading, or what a file on the printer says; null skips the pre-heat.
   */
  #bedOf(target: StartTarget, { plate, upload }: Printed): number | null {
    if (plate !== null) return plate.bedTempC || null;
    if (upload !== null) return upload.analysis.slots[0]?.firstLayerBedC || null;
    return target.kind === 'file' ? target.bedTempC : null;
  }

  /** Step 2: a claim, a wait for one, or going over the budget (spec 5.6). */
  async #claimPower(request: StartRequest, run: PrintRun, open: OpenStart): Promise<void> {
    const { power, clock, runs, hooks, printerLog, onHookError } = this.#deps;
    const { printerId } = request;
    open.claim = power.tryClaim(printerId, 'preheat', clock.now());
    if (open.claim !== null) return;
    if (request.power === 'over_budget') {
      await runs.setOverrides(run.id, { ...run.overrides, overBudget: true });
      await printerLog.addEvent(
        printerId,
        { condition: 'start_over_budget', subject: null },
        clock.now(),
      );
      return;
    }
    await runs.setState(run.id, 'waiting_for_power', clock.now());
    await callSafely(hooks.runChanged, { runId: run.id, printerId }, onHookError);
    open.claim = await power.acquire(printerId, 'preheat', open.control.signal);
  }

  /**
   * Step 3: homes the printer while its bed heats, when its settings say so. `failed` aborts with
   * `HomingFailed` at once, so a failed homing does not wait for the bed; `done` settles with it.
   */
  #homeWhileHeating(printerId: string): { failed: AbortSignal; done: Promise<void> } {
    const { farm, dispatcher } = this.#deps;
    const failed = new AbortController();
    if (farm.printerSettings(printerId)?.homeWhileHeating.value !== 'on') {
      return { failed: failed.signal, done: Promise.resolve() };
    }
    const done = dispatcher.home(printerId).catch((error: unknown) => {
      const failure =
        error instanceof PrintWritesOffError
          ? error
          : new HomingFailed(`homing failed: ${error instanceof Error ? error.message : error}`);
      failed.abort(failure);
      throw failure;
    });
    // A start that ends for another reason leaves the homing to finish on its own.
    done.catch(() => {});
    return { failed: failed.signal, done };
  }

  /**
   * Step 4: the bed within tolerance, in at most three times `preheatMin` (spec 11.1, item 4). A
   * scheduled start also ends when a bed target the farm set changes on the printer (M3 plan 7.4).
   */
  async #waitForBed(
    printerId: string,
    bedTempC: number,
    signal: AbortSignal,
    endWhenTargetChanged = false,
  ): Promise<void> {
    const { dispatcher, schedule, farm } = this.#deps;
    const preheatMin = farm.printerSettings(printerId)?.preheatMin.value ?? 10;
    const limitMin = preheatMin * 3;
    const patience = new AbortController();
    const stop = schedule.after(limitMin * 60_000, () =>
      patience.abort(
        new PreheatTimedOut(`the bed did not reach ${bedTempC} °C in ${limitMin} min`),
      ),
    );
    try {
      await dispatcher.waitForBed(
        printerId,
        bedTempC,
        AbortSignal.any([signal, patience.signal]),
        endWhenTargetChanged,
      );
    } finally {
      stop();
    }
  }

  /**
   * Step 5: the printer is still ready, nothing blocks it and the file is the one recorded. A
   * scheduled start runs the scheduler's checks first, and a guard's veto stops it the same way.
   */
  async #lastChecks(
    request: StartRequest,
    path: string,
    scheduled?: ScheduledStartRequest,
  ): Promise<void> {
    const { farm, hooks, dispatcher, printerFiles } = this.#deps;
    const { printerId, target } = request;
    await scheduled?.check('start');
    const view = farm.view(printerId);
    if (view === null) throw new StartRefused('The printer is gone');
    const verdict = await hooks.beforeStart.promise({ printer: view });
    if (verdict !== undefined) {
      throw scheduled === undefined
        ? new StartRefused(verdict.reason)
        : new ScheduledStop(`a guard vetoed: ${verdict.reason}`);
    }
    const ours = dispatcher.ourBedTargets(printerId);
    if (!readyForCommand(view, ours, request.overHeat !== undefined)) {
      throw new StartRefused(`${view.name} is not ready`);
    }
    const block = this.#blockNow(request);
    if (block !== null && !request.overrideBlock) {
      throw new StartRefused(`a print block: ${block.note}`);
    }
    if (block !== null) await this.#recordBlock(request, block);
    const records = await printerFiles.forPrinter(printerId);
    const expected = target.kind === 'file' ? target : records.find((file) => file.path === path);
    const entry = await dispatcher.listed(printerId, path);
    const same =
      entry !== null &&
      entry.sizeBytes === expected?.sizeBytes &&
      entry.modifiedAt.getTime() === expected.modifiedAt.getTime();
    if (!same) throw new StartRefused('file_changed');
  }

  async #recordBlock(request: StartRequest, block: RunOverrides['block']): Promise<void> {
    const { runs } = this.#deps;
    const run = await runs.open(request.printerId);
    if (run !== null && run.overrides.block === null) {
      await runs.setOverrides(run.id, { ...run.overrides, block });
    }
  }

  /**
   * Ends a start that did not reach the printer, or leaves an unclear one held (spec 5.7), and says
   * how it ended. A scheduled start that its own check stopped ends `cancelled` and tells nobody.
   */
  async #stopped(
    request: StartRequest,
    run: PrintRun,
    open: OpenStart,
    error: unknown,
  ): Promise<DispatchJobEnd> {
    const { printerId, by } = request;
    const { dispatcher, farm, runs, onHookError } = this.#deps;
    const { signal } = open.control;
    // Why the start was aborted, as it stood when it stopped: a later abort changes nothing here.
    let aborted: unknown = signal.aborted ? signal.reason : undefined;
    // A cancel holds only until the run reads `starting`: after that the print is the printer's,
    // `cancel` has said it came too late, and a start that fails then fails for its own reason
    // (spec 5.7). An emergency stop halts the printer and counts at any step.
    if (
      aborted instanceof StartCancelled &&
      !open.halt.signal.aborted &&
      (await runs.get(run.id))?.state === 'starting'
    ) {
      aborted = undefined;
    }
    const stop =
      error instanceof ScheduledStop ? error : aborted instanceof ScheduledStop ? aborted : null;
    const claim = open.claim;
    open.claim = null;
    let end: DispatchJobEnd = {
      kind: 'failed',
      reason: this.#reasonOf(error),
      retry: 'after_clear',
    };
    try {
      if (error instanceof StartUnclear) {
        await this.#tell(printerId, run.id, 'unclear', by);
        return { kind: 'started' };
      }
      await dispatcher
        .heatersOff(printerId)
        .catch((failure: unknown) => onHookError(failure, 'print-start'));
      if (aborted instanceof StartCancelled) {
        await dispatcher.endRun(printerId, 'cancelled', aborted.message);
        end =
          aborted instanceof StartWithdrawn ? { kind: 'aborted' } : { kind: 'cancelled_by_person' };
        return end;
      }
      if (stop !== null) {
        end = { kind: 'failed', reason: stop.message, retry: 'after_tick' };
        await dispatcher.endRun(printerId, 'cancelled', stop.message);
        return end;
      }
      const reason = this.#reasonOf(error);
      if (error instanceof PreheatTimedOut) {
        await farm.latchNeedsCheck(printerId, 'preheat_timeout');
      }
      if (error instanceof HomingFailed) {
        await farm.latchNeedsCheck(printerId, 'homing_failed');
      }
      await dispatcher.endRun(printerId, 'error', reason);
      await this.#tell(printerId, run.id, reason, by);
    } catch (failure) {
      onHookError(failure, 'print-start');
    } finally {
      claim?.release();
    }
    return end;
  }

  #reasonOf(error: unknown): string {
    if (error instanceof PrintWritesOffError) return 'print_writes_off';
    return error instanceof Error ? error.message : String(error);
  }

  /**
   * `print_start_failed` goes to the person who started the run (spec 9) and to the dispatchers
   * (notifications design section 8).
   */
  async #tell(printerId: string, _runId: string, reason: string, by: string | null): Promise<void> {
    const name = this.#deps.farm.view(printerId)?.name ?? '';
    await this.#deps.farm.announce(
      'print_start_failed',
      reason,
      by === null
        ? { recipientIds: null, toGroupChats: true }
        : { recipientIds: [by], toGroupChats: false },
      { printer: { id: printerId, name }, actorId: by },
    );
  }
}
