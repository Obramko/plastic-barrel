import {
  type ActionVia,
  type BedLook,
  type Clock,
  callSafely,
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
  restartDue,
  runBedLook,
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
import type { BedHolds } from './bed-holds.ts';
import type { MoonrakerDispatcher } from './dispatcher.ts';
import type { HeaterActor } from './heat-watch.ts';
import type { PrintBlocks } from './print-blocks.ts';

/**
 * What a start prints: a plate version, a file already on the printer, or a one-off upload the farm
 * read and keeps (plain printing 5.1).
 */
export type StartTarget =
  | { kind: 'version'; versionId: string }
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
  /**
   * The person who chose to print on a printer out of service, which stays so (start in repair
   * spec 2), by name for the printer log.
   */
  inRepair?: { by: string | null };
  /**
   * The heat on the printer is its own preparation for a print (`preparationHeat`, F139): the start
   * goes on over it as over stray heat, but nobody decided that, so the run records no override and
   * the printer log says what the heat was.
   */
  overPreparationHeat?: boolean;
  /** Spools the printer's tool macros name that a person replaced in the dialog. */
  replacedSpools?: string[];
  /** The queue row a version start prints for, with the row's order (spec 8.4). */
  row?: { rowId: string; orderId: string | null };
  /**
   * For a start a scheduler made under a print block (scheduler rethink spec 7.7): the bed heats at
   * once, and the print is sent at this moment, when the block ends. Left out: as soon as the bed
   * is hot.
   */
  printAt?: Date;
}

/** Whether a start goes on over heat with nothing behind it: a person's word or a preparation. */
const overStrayHeat = (request: StartRequest): boolean =>
  request.overHeat !== undefined || request.overPreparationHeat === true;

export type StartConflictCode =
  | 'start_in_progress'
  | 'action_in_progress'
  | 'action_waiting'
  | 'stop_in_progress'
  | 'too_late'
  | 'not_found'
  | 'not_unclear'
  | 'restart_waiting'
  | 'filament_change_open';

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

/** The camera saw something on the bed; the message is the run's reason (empty bed check). */
class BedNotEmpty extends Error {
  readonly look: BedLook;

  constructor(look: BedLook) {
    super('bed_not_empty');
    this.look = look;
  }
}

/** How long one look at the bed may take before the homing, which waits for it. */
const FIRST_LOOK_MS = 30_000;
/** How long the looks after the homing may take together; then the start goes on. */
const LOOKS_MS = 60_000;
/** How long after a look that could not tell the farm looks again: the light may be late. */
const LOOK_AGAIN_MS = 5_000;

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
  /** The starts held for a bed that is not empty; without it nobody looks at a bed. */
  bedHolds?: BedHolds;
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
}

function plateFor(
  plate: {
    id: string;
    name: string;
    printerProfileId: string;
    requiredTags: string[];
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
      filamentProfileId: slot.filamentProfileId,
      compatibleFilamentIds: null,
      material: '',
      filamentG: slot.grams,
      feed: slot.feed,
    })),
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
        // Under the lock, so no start slips in between the check and a restart armed meanwhile.
        if ((this.#deps.farm.view(request.printerId)?.restartAfterPrint ?? null) !== null) {
          throw new StartConflict(
            'restart_waiting',
            'A restart waits for this printer to be free; no print starts before it',
          );
        }
        if ((this.#deps.farm.view(request.printerId)?.filamentChange ?? null) !== null) {
          throw new StartConflict(
            'filament_change_open',
            'The filament of this printer is being changed; no print starts before that ends',
          );
        }
        const printed = await this.#printed(request.target);
        const run = await this.#createRun(request, printed);
        open.runId = run.id;
        resolve(run.id);
        await this.#sequence(request, printed, run, open);
      }).catch(reject);
    });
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
   * Restarts a free printer (F208) under its lock, so nothing that holds it is cut off: a Klipper
   * that runs with no print running or paused, or one in `shutdown` or `error`. Answers `busy` and
   * sends nothing when something holds the printer or it is not free; rejects when the printer did
   * not take the restart. The caller writes the log entry.
   */
  async restartFree(printerId: string, kind: KlipperRestartKind): Promise<'restarted' | 'busy'> {
    const adapter = this.#deps.farm.adapter(printerId);
    if (adapter?.restart === undefined) throw new Error('This printer has no restart');
    if (this.conflict(printerId) !== null) return 'busy';
    return this.withLock(
      printerId,
      async () => {
        const view = this.#deps.farm.view(printerId);
        if (view === null || !restartDue(view.snapshot)) return 'busy';
        await adapter.restart?.(kind, { free: true });
        return 'restarted';
      },
      'restart',
    );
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
      // A scheduler's start under a block waits for its end; it overrides nothing.
      block: request.printAt === undefined ? this.#blockNow(request) : null,
      overBudget: false,
      ...(request.overHeat === undefined ? {} : { strayHeat: true }),
      ...(request.inRepair === undefined ? {} : { inRepair: true }),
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
        slots,
        startedBy: by,
        ...(via === undefined ? {} : { startedVia: via }),
        overrides,
        ...(request.row === undefined ? {} : { row: request.row }),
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
  ): Promise<void> {
    const { printerId, target } = request;
    const { dispatcher, runs, printerLog, clock } = this.#deps;
    const { plate, upload } = printed;
    const { signal } = open.control;
    const overHeat = overStrayHeat(request);
    try {
      await this.#noteEnd(request, printed);
      if (request.overHeat !== undefined) {
        const subject = request.overHeat.by;
        await printerLog.addEvent(
          printerId,
          { condition: 'start_over_heat', subject },
          clock.now(),
        );
      } else if (request.overPreparationHeat === true) {
        await printerLog.addEvent(
          printerId,
          { condition: 'start_over_preparation_heat', subject: null },
          clock.now(),
        );
      }
      if (request.inRepair !== undefined) {
        await printerLog.addEvent(
          printerId,
          { condition: 'start_in_repair', subject: request.inRepair.by },
          clock.now(),
        );
      }
      if (plate !== null) await dispatcher.uploadPlate(printerId, plate, signal);
      if (upload !== null) await dispatcher.uploadOneOff(printerId, upload.id, signal);
      const path = target.kind === 'file' ? target.path : (await runs.get(run.id))?.path;
      if (path === null || path === undefined) throw new StartRefused('The run has no file');
      const bedTempC = this.#bedOf(target, printed);
      await this.#claimPower(request, run, open);
      if (bedTempC !== null) {
        await dispatcher.preheat(
          printerId,
          bedTempC,
          signal,
          overHeat,
          request.inRepair !== undefined,
        );
        const left = new AbortController();
        const ready = this.#homeAndLook(request, AbortSignal.any([signal, left.signal]));
        try {
          await this.#waitForBed(printerId, bedTempC, AbortSignal.any([signal, ready.failed]));
          // The bed is warm: the heat-up the farm started is over (spec 4.4.2).
          open.claim?.release();
          open.claim = null;
          await ready.done;
        } finally {
          // A start that ends here takes its look along: nothing homes or asks the AI after it.
          left.abort();
        }
      } else {
        await this.#look(request, signal);
      }
      if (request.printAt !== undefined) await this.#waitUntil(request.printAt, signal);
      await this.#lastChecks(request, path);
      signal.throwIfAborted();
      const also = new Set(target.kind === 'file' ? [path] : []);
      await dispatcher.startPath(printerId, path, also, signal, open.halt.signal);
      // A start without a known bed temperature had no heat-up to wait for; it holds until it prints.
      open.claim?.release();
      open.claim = null;
    } catch (error) {
      await this.#stopped(request, run, open, error);
    }
  }

  /** Waits on the farm's timers until `at`, or rejects when the start is cancelled or halted. */
  #waitUntil(at: Date, signal: AbortSignal): Promise<void> {
    const ms = at.getTime() - this.#deps.clock.now().getTime();
    if (ms <= 0) return Promise.resolve();
    return new Promise((resolve, reject) => {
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
  }

  /**
   * Tells the farm when the print should end: after the bed's heating time and the print's own, from
   * the version's finished prints when it has any, else the slicer's; a one-off file's from the
   * slicer's time in the farm's reading of it (plain printing 5.2).
   */
  async #noteEnd({ printerId, target, printAt }: StartRequest, printed: Printed): Promise<void> {
    const { farm, clock } = this.#deps;
    const { plate, upload } = printed;
    const printS = plate !== null ? printTimeS(plate) : (upload?.analysis.printTimeS ?? 0);
    if (printS === 0) return;
    const bedTempC = this.#bedOf(target, printed) ?? 0;
    const heatS = bedTempC > 0 ? (farm.printerSettings(printerId)?.preheatMin.value ?? 0) * 60 : 0;
    const from = Math.max(clock.now().getTime() + heatS * 1000, printAt?.getTime() ?? 0);
    await farm.noteStart(printerId, new Date(from + printS * 1000));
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
   * Step 3: homes the printer while its bed heats, when its settings say so, and looks at the bed
   * before a start of the farm's (empty bed check). A printer that homes is looked at before it as
   * well: the nozzle must not go down on what the camera sees already. `failed` aborts with the
   * reason at once, so nothing waits for the bed in vain; `done` settles with it.
   */
  #homeAndLook(
    request: StartRequest,
    signal: AbortSignal,
  ): { failed: AbortSignal; done: Promise<void> } {
    const { farm, dispatcher } = this.#deps;
    const { printerId } = request;
    const failed = new AbortController();
    const run = async () => {
      if (farm.printerSettings(printerId)?.homeWhileHeating.value === 'on') {
        if (this.#looksAtBed(request)) {
          const look = await this.#lookOnce(printerId, signal, FIRST_LOOK_MS);
          signal.throwIfAborted();
          if (look?.state === 'not_empty') await this.#seen(printerId, look);
        }
        await dispatcher.home(printerId).catch((error: unknown) => {
          throw new HomingFailed(
            `homing failed: ${error instanceof Error ? error.message : error}`,
          );
        });
      }
      await this.#look(request, signal);
    };
    const done = run().catch((failure: unknown) => {
      failed.abort(failure);
      throw failure;
    });
    // A start that ends for another reason leaves the homing to finish on its own.
    done.catch(() => {});
    return { failed: failed.signal, done };
  }

  /** Whether the farm looks at the bed for this start: its own start, and nobody answered for it. */
  #looksAtBed({ printerId, by, via }: StartRequest): boolean {
    const { farm, bedHolds } = this.#deps;
    return (
      bedHolds !== undefined &&
      by === null &&
      via === undefined &&
      farm.printerSettings(printerId)?.cameraBedCheck.value === 'on' &&
      !bedHolds.answered(printerId)
    );
  }

  #lookOnce(printerId: string, signal: AbortSignal, timeoutMs: number): Promise<BedLook | null> {
    const { farm, hooks, onHookError } = this.#deps;
    const printer = farm.view(printerId);
    if (printer === null) return Promise.resolve(null);
    return runBedLook(
      hooks.lookAtBed,
      { printer, signal },
      { timeoutMs, onError: (error) => onHookError(error, 'bed-look') },
    );
  }

  /**
   * Looks at the bed, and once more when that could not tell. Rejects with `BedNotEmpty` when
   * something is on it; anything else, a camera or an AI that fails included, lets the start go on.
   */
  async #look(request: StartRequest, signal: AbortSignal): Promise<void> {
    if (!this.#looksAtBed(request)) return;
    signal.throwIfAborted();
    const { printerId } = request;
    const { clock, schedule } = this.#deps;
    const enough = new AbortController();
    const stop = schedule.after(LOOKS_MS, () => enough.abort());
    const looking = AbortSignal.any([signal, enough.signal]);
    try {
      let look = await this.#lookOnce(printerId, looking, LOOKS_MS);
      if (look?.state === 'cannot_tell' && !looking.aborted) {
        const again = new Date(clock.now().getTime() + LOOK_AGAIN_MS);
        await this.#waitUntil(again, looking).catch(() => {});
        if (!looking.aborted) look = await this.#lookOnce(printerId, looking, LOOKS_MS);
      }
      signal.throwIfAborted();
      if (look !== null) await this.#seen(printerId, look);
    } finally {
      stop();
    }
  }

  /** Writes a look to the printer's log and ends the start when something is on the bed. */
  async #seen(printerId: string, look: BedLook): Promise<void> {
    const { printerLog, clock, onHookError } = this.#deps;
    const subject = look.failed === true ? 'failed' : look.state;
    await printerLog
      .addEvent(printerId, { condition: 'bed_check', subject }, clock.now())
      .catch((error: unknown) => onHookError(error, 'bed-look'));
    if (look.state === 'not_empty') throw new BedNotEmpty(look);
  }

  /**
   * Step 4: the bed within tolerance, in at most three times `preheatMin` (spec 11.1, item 4).
   */
  async #waitForBed(printerId: string, bedTempC: number, signal: AbortSignal): Promise<void> {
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
      await dispatcher.waitForBed(printerId, bedTempC, AbortSignal.any([signal, patience.signal]));
    } finally {
      stop();
    }
  }

  /**
   * Step 5: the printer is still ready, nothing blocks it and the file is the one recorded.
   */
  async #lastChecks(request: StartRequest, path: string): Promise<void> {
    const { farm, hooks, dispatcher, printerFiles } = this.#deps;
    const { printerId, target } = request;
    const view = farm.view(printerId);
    if (view === null) throw new StartRefused('The printer is gone');
    const verdict = await hooks.beforeStart.promise({ printer: view });
    if (verdict !== undefined) throw new StartRefused(verdict.reason);
    const ours = dispatcher.ourBedTargets(printerId);
    if (!readyForCommand(view, ours, overStrayHeat(request), request.inRepair !== undefined)) {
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

  /** Ends a start that did not reach the printer, or leaves an unclear one held (spec 5.7). */
  async #stopped(
    request: StartRequest,
    run: PrintRun,
    open: OpenStart,
    error: unknown,
  ): Promise<void> {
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
    const claim = open.claim;
    open.claim = null;
    try {
      if (error instanceof StartUnclear) {
        await this.#tell(printerId, run.id, 'unclear', by);
        return;
      }
      await dispatcher
        .heatersOff(printerId)
        .catch((failure: unknown) => onHookError(failure, 'print-start'));
      if (aborted instanceof StartCancelled) {
        await dispatcher.endRun(printerId, 'cancelled', aborted.message);
        return;
      }
      if (error instanceof BedNotEmpty) {
        this.#deps.bedHolds?.hold(printerId, error.look.picture);
        // The check says it all; a failed start is not told of besides.
        await farm.latchNeedsCheck(printerId, 'bed_not_empty');
        await dispatcher.endRun(printerId, 'cancelled', error.message);
        return;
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
  }

  #reasonOf(error: unknown): string {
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
