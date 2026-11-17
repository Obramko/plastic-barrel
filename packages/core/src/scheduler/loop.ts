import type { Clock } from '../clock.ts';
import type { HoldActor } from '../hold.ts';
import { callSafely, type FarmHooks, rankSafely } from '../hooks.ts';
import { type Scheduler, timerScheduler } from '../light/runner.ts';
import { decide } from './decide.ts';
import { explain } from './explain.ts';
import { forecastDeadlines, nextAtRisk } from './forecast.ts';
import { likelyDecisions } from './likely.ts';
import type {
  DecideOptions,
  Decision,
  Option,
  PresenceChange,
  Reservation,
  ReservationStore,
  SchedulerInput,
  SchedulerPlate,
  SchedulerPrinter,
  StartDecision,
} from './model.ts';
import { type EndChoice, endChoices, endDependence, type OpenEnd, openEnds } from './shift-end.ts';

/**
 * What the loop does with its decisions (scheduler spec 3.3):
 *
 * - `off`: nothing. No decision run reads the farm and no reservation is kept.
 * - `shadow`: it decides, keeps its reservations and records every changed decision, but never
 *   heats, uploads, starts or notifies. It shows what the engine would do next to the starts people
 *   make (backlog F160).
 * - `on`: as `shadow`, and each reservation whose pre-heat time has come goes to its dispatch job.
 *   The farm setting offers it once dispatch jobs exist (M3 plan Task 7.4).
 */
export type SchedulerMode = 'off' | 'shadow' | 'on';

/** What makes the loop decide again (M3 plan Task 7.3). */
export type SchedulerEventKind =
  | 'plate_cleared'
  | 'print_ended'
  | 'run_changed'
  | 'printer_changed'
  | 'external_print_adopted'
  | 'order_changed'
  | 'stock_changed'
  | 'queue_changed'
  | 'spool_replaced'
  | 'power_changed'
  | 'power_freed'
  | 'presence_changed'
  | 'block_changed'
  | 'block_boundary'
  | 'settings_changed'
  | 'start_confirmed'
  | 'measurement_finished'
  | 'cancelled_by_person'
  | 'switched_by_person'
  | 'heat_at'
  | 'shift_end_wait'
  | 'restart'
  | 'tick';

export interface SchedulerEvent {
  kind: SchedulerEventKind;
  /** The printer the event is about, when it is about one. */
  printerId?: string;
  /** The announced presence change behind a `presence_changed`, so a changed plate can say so. */
  presenceChange?: PresenceChange;
}

/** Where a decision run reads the farm from: the whole input as of now (M3 plan Task 7.1). */
export interface SchedulerInputSource {
  snapshot(): Promise<SchedulerInput>;
}

/** How a dispatch job ended (M3 plan Task 7.4). */
export type DispatchJobEnd =
  /** The print runs, or its start is unclear and the run holds the printer for a person. */
  | { kind: 'started' }
  /** The loop aborted it: the reservation changed or went, or the loop left the mode `on`. */
  | { kind: 'aborted' }
  /** A person cancelled the start or stopped the printer. */
  | { kind: 'cancelled_by_person' }
  /**
   * It ended without a print; `reason` says why, in English, for the log and the explanation.
   * `retry` says when the printer may get another start: `after_clear` when the printer or the
   * start went wrong and a person should look (a refused start, a pre-heat that timed out, a failed
   * upload), `after_tick` when the scheduler's own check stopped it (the printer was taken, a block,
   * a guard, an order that needs the plate no more).
   */
  | { kind: 'failed'; reason: string; retry: 'after_clear' | 'after_tick' };

/** One printer's way from a reservation to a running print (M3 plan Task 7.4). */
export interface DispatchJob {
  /** Stops the job; a job that already sent the print ignores it. */
  abort(reason: string): void;
}

/**
 * Makes dispatch jobs (M3 plan Task 7.4). The loop calls it only in the mode `on`; in `off` and
 * `shadow` nothing reaches a printer.
 */
export interface DispatchJobFactory {
  /**
   * Starts the job that heats the printer and starts the reservation's plate. `done` is called once
   * the job has nothing more to do: the print runs, or the job ended without one.
   */
  start(
    reservation: Reservation,
    plate: SchedulerPlate,
    done: (end: DispatchJobEnd) => void,
  ): DispatchJob;
  /**
   * After a restart, a reservation whose pre-heat was sent and that no print took over: the job
   * switches off the heaters the farm turned on, once the printer is idle (H11).
   */
  interrupted(reservation: Reservation): Promise<void>;
}

/** The kinds of decision the log keeps: the engine's three, and `none` for a printer it skipped. */
export type LoggedDecisionKind = 'start' | 'wait' | 'measure' | 'none';

/**
 * One printer's decision as the log keeps it. A row is written when it differs from the printer's
 * previous one (see `sameLoggedDecision`), so the log shows what the engine wanted and since when.
 */
export interface LoggedDecision {
  printerId: string;
  decidedAt: Date;
  /** The mode the loop ran in; `off` marks the moment it stopped deciding. */
  mode: SchedulerMode;
  kind: LoggedDecisionKind;
  /**
   * For `start` the rule that chose the plate, for `wait` the wait reason, for `measure` its
   * reason, and for `none` why the engine left the printer out: `busy`, `measuring`,
   * `preheating`, an unavailable state's reason such as `not_cleared`, or `off`.
   */
  reason: string;
  plateId: string | null;
  versionId: string | null;
  /** The lead order of a start. */
  orderId: string | null;
  /** When pre-heat would begin, or when a measurement would. */
  heatAt: Date | null;
  printAt: Date | null;
  endsAt: Date | null;
  awaitsConfirmation: boolean;
  /** The engine's explanation (scheduler spec 11), one line each, in English. */
  explanation: string[];
}

/**
 * A person's pick of a printer's next plate (M3 plan Task 7.6a): a switch to a plate, or the
 * confirmation of the scheduler's start, with what the scheduler had chosen at that moment.
 */
export interface PersonPick {
  printerId: string;
  pickedAt: Date;
  by: HoldActor;
  kind: 'switch' | 'confirm';
  plateId: string;
  /** The plate the scheduler had chosen or expected for the printer; null when it had none. */
  schedulerPlateId: string | null;
  /** The person picked the scheduler's plate. */
  matched: boolean;
}

/** Where the loop records its decisions. */
export interface DecisionLog {
  /** Records a person's pick, so the shadow comparison tells agreement from an override. */
  appendPick(pick: PersonPick): Promise<void>;
  /** The newest entry of each printer, for the comparison after a restart. */
  latest(): Promise<LoggedDecision[]>;
  append(entries: LoggedDecision[]): Promise<void>;
  /** Drops entries decided before `before`; answers how many went. */
  prune(before: Date): Promise<number>;
}

/** A request the loop cannot carry out in the printer's state, such as a confirmation nobody awaits. */
export class SchedulerConflictError extends Error {
  override name = 'SchedulerConflictError';
}

/**
 * What the farm knows of the questions about the end of a shift (shift-end spec 4, 5): whose
 * question of the day is closed, and until when the farm waits for a person's answer.
 */
export interface ShiftEndGate {
  closed(userId: string, locationId: string, now: Date): boolean;
  /** The end of the wait for the person's answer; null, or a time past, when the farm does not wait. */
  waitsFor(userId: string, locationId: string, now: Date): Date | null;
}

/** An open end as the last decision run saw it (shift-end spec 3, 4.1, 6). */
export interface ShiftEndView extends OpenEnd {
  /** The ready printers of the location whose decision depends on the answer. */
  dependent: string[];
  /** The times the question offers; empty when there is nothing to offer (spec 6.5). */
  choices: EndChoice[];
  /** Until when the dependent printers wait for the answer; null when they do not. */
  waitsUntil: Date | null;
}

export interface SchedulerLoopDeps {
  clock: Clock;
  input: SchedulerInputSource;
  reservations: ReservationStore;
  log: DecisionLog;
  /** The mode in force now; read at the start of every decision run. */
  mode: () => SchedulerMode;
  /** Dispatch jobs for the mode `on`; null while the farm has none (M3 plan Task 7.4). */
  jobs: DispatchJobFactory | null;
  /** The questions about the end of a shift; without it no open end is looked at. */
  shiftEnd?: ShiftEndGate;
  /** Errors of a decision run, of a job's recovery and of hook taps; the loop carries on. */
  onError: (error: unknown) => void;
  /**
   * The hooks the loop calls: `rankCandidates` inside every decision and its forecasts, and
   * `schedulerDecided` after every run. Without them the engine ranks alone and nobody hears.
   */
  hooks?: Pick<FarmHooks, 'rankCandidates' | 'schedulerDecided'>;
  timers?: Scheduler;
  /** The slow tick; five minutes by default (C2). */
  tickMs?: number;
  /** How long events gather into one decision run; 500 ms by default (H22). */
  coalesceMs?: number;
  /** How long the log keeps an entry; 90 days by default. */
  keepLogMs?: number;
  /** How instants read in the explanations; ISO 8601 by default. */
  formatTime?: (at: Date) => string;
}

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
/** Two start times this close are the same plan for the log; the tick is five minutes. */
const SAME_TIME_MS = 5 * MINUTE_MS;
/** The log is pruned at most this often. */
const PRUNE_EVERY_MS = 60 * MINUTE_MS;

/** Events that change the work left, so the deadline forecast runs again at once. */
const FORECAST_EVENTS: ReadonlySet<SchedulerEventKind> = new Set<SchedulerEventKind>([
  'order_changed',
  'stock_changed',
  'queue_changed',
  'restart',
  'settings_changed',
]);

/** One decision run: the events it answered, when it ran, in which mode and whether it failed. */
export interface DecisionRun {
  events: SchedulerEventKind[];
  mode: SchedulerMode;
  startedAt: Date;
  endedAt: Date;
  failed: boolean;
}

/** Hears the decisions of every decision run and the mode it ran in. */
export type DecidedListener = (
  decisions: ReadonlyMap<string, Decision>,
  mode: SchedulerMode,
) => void;

/** A waiting `poke` and its event. */
interface Pending {
  event: SchedulerEvent;
  resolve: () => void;
}

/** A failed hook tap as an error that names the hook and the tap. */
function hookError(hook: string, tap: string, error: unknown): Error {
  const reason = error instanceof Error ? error.message : String(error);
  return new Error(`The ${hook} tap ${tap} failed: ${reason}`, { cause: error });
}

/** The engine's state of a reserved printer, from its reservation. */
function reservedState(reservation: Reservation): SchedulerPrinter['state'] {
  return {
    kind: 'reserved',
    plateId: reservation.plateId,
    orderId: reservation.orderId,
    allocation: reservation.allocation,
    heatAt: reservation.heatAt,
    printAt: reservation.printAt,
    endsAt: reservation.endsAt,
    awaitsConfirmation: reservation.awaitsConfirmation,
    confirmedAt: reservation.confirmedAt,
    preheatSentAt: reservation.preheatSentAt,
  };
}

/** Why the engine left a printer out of the decisions, for the log. */
function skippedReason(printer: SchedulerPrinter): string {
  const { state } = printer;
  switch (state.kind) {
    case 'unavailable':
      return state.reason;
    case 'reserved':
      return 'preheating';
    case 'ready':
      return 'ready';
    default:
      return state.kind;
  }
}

/** A start decision as the reservation it makes, keeping what a person did to the same plate. */
export function reservationOf(
  decision: StartDecision,
  plate: SchedulerPlate,
  before: Reservation | undefined,
  now: Date,
  explanation: string[],
): Reservation {
  const { chosen } = decision;
  const same = before !== undefined && before.plateId === chosen.plateId;
  return {
    printerId: decision.printerId,
    plateId: chosen.plateId,
    versionId: plate.versionId,
    orderId: chosen.orderId,
    allocation: chosen.allocation,
    heatAt: chosen.heatAt,
    printAt: chosen.printAt,
    endsAt: chosen.endsAt,
    awaitsConfirmation: decision.awaitsConfirmation,
    confirmedAt: same ? before.confirmedAt : null,
    confirmedById: same ? before.confirmedById : null,
    confirmedBy: same ? before.confirmedBy : null,
    frozen: same ? before.frozen : false,
    preheatSentAt: same && !decision.cancelsPreheat ? before.preheatSentAt : null,
    decision: {
      rule: decision.rule,
      confirmationReasons: decision.confirmationReasons,
      powerWaitS: decision.powerWaitS,
      explanation,
    },
    createdAt: same ? before.createdAt : now,
  };
}

/** What of a reservation a later decision run may change; the rest is kept or set by people. */
function planOf(reservation: Reservation): string {
  return JSON.stringify([
    reservation.plateId,
    reservation.versionId,
    reservation.orderId,
    reservation.allocation,
    reservation.heatAt.getTime(),
    reservation.printAt.getTime(),
    reservation.endsAt.getTime(),
    reservation.awaitsConfirmation,
    reservation.preheatSentAt?.getTime() ?? null,
  ]);
}

/**
 * What a dispatch job was given: a reservation whose plate and orders change aborts its job, one
 * whose times only moved does not.
 */
function jobPlanOf(reservation: Reservation): string {
  return JSON.stringify([
    reservation.plateId,
    reservation.versionId,
    reservation.orderId,
    reservation.allocation,
  ]);
}

/** A decision as the log keeps it. */
export function loggedOf(
  printer: SchedulerPrinter,
  decision: Decision | undefined,
  input: SchedulerInput,
  mode: SchedulerMode,
  formatTime: (at: Date) => string,
): LoggedDecision {
  const base = {
    printerId: printer.id,
    decidedAt: input.now,
    mode,
    plateId: null,
    versionId: null,
    orderId: null,
    heatAt: null,
    printAt: null,
    endsAt: null,
    awaitsConfirmation: false,
  };
  if (decision === undefined) {
    return { ...base, kind: 'none', reason: skippedReason(printer), explanation: [] };
  }
  const explanation = explain(decision, input, formatTime);
  if (decision.kind === 'wait') {
    return { ...base, kind: 'wait', reason: decision.reason, explanation };
  }
  if (decision.kind === 'measure') {
    return {
      ...base,
      kind: 'measure',
      reason: decision.reason,
      heatAt: decision.at,
      endsAt: decision.endsAt,
      explanation,
    };
  }
  const { chosen } = decision;
  const plate = input.plates.find((candidate) => candidate.id === chosen.plateId);
  return {
    ...base,
    kind: 'start',
    reason: decision.rule,
    plateId: chosen.plateId,
    versionId: plate?.versionId ?? null,
    orderId: chosen.orderId,
    heatAt: chosen.heatAt,
    printAt: chosen.printAt,
    endsAt: chosen.endsAt,
    awaitsConfirmation: decision.awaitsConfirmation,
    explanation,
  };
}

/**
 * Whether a new decision says the same as the last one logged for the printer. The rule that chose
 * a plate and the explanation are left out: they move with other printers. A start time counts as
 * the same when both are due by the time they were decided (a plate that waits for nobody is "now"
 * at every run) or they lie within five minutes of each other.
 */
export function sameLoggedDecision(previous: LoggedDecision, next: LoggedDecision): boolean {
  if (
    previous.mode !== next.mode ||
    previous.kind !== next.kind ||
    previous.plateId !== next.plateId ||
    previous.versionId !== next.versionId ||
    previous.orderId !== next.orderId ||
    previous.awaitsConfirmation !== next.awaitsConfirmation
  ) {
    return false;
  }
  if (next.kind !== 'start' && previous.reason !== next.reason) return false;
  if (previous.heatAt === null || next.heatAt === null) return previous.heatAt === next.heatAt;
  const due = (entry: LoggedDecision) =>
    (entry.heatAt as Date).getTime() <= entry.decidedAt.getTime() + SAME_TIME_MS;
  if (due(previous) && due(next)) return true;
  return Math.abs(previous.heatAt.getTime() - next.heatAt.getTime()) < SAME_TIME_MS;
}

/**
 * The scheduler's loop (scheduler spec 3.3, M3 plan Task 7.3): it runs decisions on farm events
 * and timers, keeps the reservations and records each printer's decision when it changes.
 *
 * Events that arrive within half a second make one decision run, and runs never overlap. A run
 * reads the input, puts each ready printer's reservation into it, forecasts deadlines, decides,
 * saves new and changed reservations and drops those the decisions no longer hold. It never waits
 * for a printer (C3). A timer runs it every five minutes, and in the mode `on` also at the next
 * pre-heat time; the caller pokes it on block boundaries.
 *
 * The mode is read at every run. Only `on` hands reservations to dispatch jobs; `shadow` and `off`
 * never call the job factory, so nothing reaches a printer.
 */
export class SchedulerLoop {
  readonly #deps: SchedulerLoopDeps;
  readonly #timers: Scheduler;
  readonly #tickMs: number;
  readonly #coalesceMs: number;
  readonly #keepLogMs: number;
  readonly #formatTime: (at: Date) => string;
  #started = false;
  /** The mode of the last run; undefined before the first. */
  #mode: SchedulerMode | undefined;
  #pending: Pending[] = [];
  #cancelFlush: (() => void) | null = null;
  #running: Promise<void> | null = null;
  #cancelTimer: (() => void) | null = null;
  #decisions = new Map<string, Decision>();
  /** What each printing printer would likely get at its clear, as of the last run (Task 7.6a). */
  #likely = new Map<string, Decision>();
  #atRisk = new Set<string>();
  /** When the deadline forecast last ran. */
  #forecastAt = Number.NEGATIVE_INFINITY;
  /** The newest log entry of each printer. */
  #logged = new Map<string, LoggedDecision>();
  #prunedAt = Number.NEGATIVE_INFINITY;
  /** Printers a person told to skip their next plate, until their next plate clear (M8). */
  #cancelled = new Set<string>();
  /** Printers a person gave a plate to, until their next plate clear (M8). */
  #only = new Map<string, string>();
  /**
   * Printers that were printing when a person gave them a plate: their next clear ends that print,
   * so it keeps the plate for the start after it (M3 plan Task 7.6a).
   */
  #pinned = new Set<string>();
  /** Running dispatch jobs by printer, with the reservation each was given. */
  #jobs = new Map<string, { job: DispatchJob; plan: string }>();
  /** The input the last run decided on; null before one and while off. */
  #input: SchedulerInput | null = null;
  /** Each printer's plates from the last run that no person narrowed (see `candidates`). */
  #candidates = new Map<string, Option[]>();
  #listeners = new Set<DecidedListener>();
  #runListeners = new Set<(run: DecisionRun) => void>();
  /**
   * Printers whose last scheduled start failed, with why: until their next plate clear (`until`
   * null) or until `until`, so a refusal is not tried again at once (M3 plan Task 7.4).
   */
  #failed = new Map<string, { text: string; until: number | null }>();
  /** The open ends of the last run (shift-end spec 3). */
  #shiftEnds: ShiftEndView[] = [];

  constructor(deps: SchedulerLoopDeps) {
    this.#deps = deps;
    this.#timers = deps.timers ?? timerScheduler;
    this.#tickMs = deps.tickMs ?? 5 * MINUTE_MS;
    this.#coalesceMs = deps.coalesceMs ?? 500;
    this.#keepLogMs = deps.keepLogMs ?? 90 * DAY_MS;
    this.#formatTime = deps.formatTime ?? ((at) => at.toISOString());
  }

  /**
   * Starts the loop after a restart (H11): reads the log's last entries, settles reservations whose
   * pre-heat was sent before the restart, and decides at once.
   */
  async start(): Promise<void> {
    if (this.#started) return;
    this.#started = true;
    for (const entry of await this.#deps.log.latest()) this.#logged.set(entry.printerId, entry);
    const mode = this.#deps.mode();
    for (const reservation of await this.#deps.reservations.list()) {
      if (reservation.preheatSentAt === null) continue;
      // The bed may still be warm from before the restart; only a job may switch it off.
      if (mode === 'on' && this.#deps.jobs !== null) {
        await this.#deps.jobs.interrupted(reservation).catch(this.#deps.onError);
      }
      await this.#deps.reservations.remove(reservation.printerId);
    }
    void this.poke({ kind: 'restart' });
  }

  /** Stops the timers and waits for a run under way; jobs keep running. */
  async stop(): Promise<void> {
    this.#started = false;
    this.#cancelTimer?.();
    this.#cancelTimer = null;
    this.#cancelFlush?.();
    this.#cancelFlush = null;
    await this.#running;
    for (const pending of this.#pending.splice(0)) pending.resolve();
  }

  /**
   * Asks for a decision run because of `event`. Events within the coalescing window share one run;
   * the promise resolves once the run that saw the event is done (H22), also when it failed.
   */
  poke(event: SchedulerEvent): Promise<void> {
    return this.#enqueue(event, this.#coalesceMs);
  }

  /** Queues an event for the run that starts `delayMs` from now, unless one is already due. */
  #enqueue(event: SchedulerEvent, delayMs: number): Promise<void> {
    if (!this.#started) return Promise.resolve();
    return new Promise((resolve) => {
      this.#pending.push({ event, resolve });
      if (this.#cancelFlush === null && this.#running === null) this.#armFlush(delayMs);
    });
  }

  /** How many events wait for the next decision run. */
  waiting(): number {
    return this.#pending.length;
  }

  /** Hears every decision run as it ends, failed ones too; returns the way to stop listening. */
  onRun(listener: (run: DecisionRun) => void): () => void {
    this.#runListeners.add(listener);
    return () => this.#runListeners.delete(listener);
  }

  /** The decisions of the last run, by printer. */
  decisions(): ReadonlyMap<string, Decision> {
    return this.#decisions;
  }

  /**
   * What each printing printer would most likely be given once its plate is cleared, as of the
   * last run (`likelyDecisions`): a forecast for people, never reserved or started. Empty while the
   * mode is `off`.
   */
  likely(): ReadonlyMap<string, Decision> {
    return this.#likely;
  }

  /** The mode in force now, which the next decision run takes. */
  mode(): SchedulerMode {
    return this.#deps.mode();
  }

  /**
   * The input the last decision run decided on, each printer reserved as it was when the run
   * began; null before the first run and while the mode is `off`.
   */
  input(): SchedulerInput | null {
    return this.#input;
  }

  /**
   * The open ends of shifts as the last decision run saw them, each with the printers that depend
   * on the answer, the choices and the wait (shift-end spec 3 to 6). Empty without a gate and while
   * the mode is `off`.
   */
  shiftEnds(): readonly ShiftEndView[] {
    return this.#shiftEnds;
  }

  /** The orders whose deadline forecast misses, as the last forecast found them (H16). */
  atRisk(): ReadonlySet<string> {
    return this.#atRisk;
  }

  /**
   * The plates the engine weighed for a printer at its last start decision: the chosen one first,
   * then those it passed over. A printer a person told to skip its next plate or gave a plate to
   * keeps the list from before, so the person can still pick from all of them (M8). Empty for a
   * printer that waits, measures or is not ready.
   */
  candidates(printerId: string): Option[] {
    return this.#candidates.get(printerId) ?? [];
  }

  /**
   * Calls `listener` after every decision run with its decisions and mode, also when the mode
   * turned `off` and the decisions went. Answers a function that stops it.
   */
  onDecided(listener: DecidedListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /**
   * Confirms the start a printer's reservation awaits and freezes its plate (H12). `by` is null for
   * a confirmation given at the printer, where nobody is signed in.
   */
  async confirmStart(printerId: string, by: HoldActor | null): Promise<void> {
    const reservation = (await this.#deps.reservations.list()).find(
      (candidate) => candidate.printerId === printerId,
    );
    if (
      reservation === undefined ||
      !reservation.awaitsConfirmation ||
      reservation.confirmedAt !== null
    ) {
      throw new SchedulerConflictError('Nothing on this printer awaits a start confirmation');
    }
    const at = this.#deps.clock.now();
    await this.#deps.reservations.markConfirmed(printerId, at, by);
    if (by !== null) {
      await this.#deps.log.appendPick({
        printerId,
        pickedAt: at,
        by,
        kind: 'confirm',
        plateId: reservation.plateId,
        schedulerPlateId: reservation.plateId,
        matched: true,
      });
    }
    await this.poke({ kind: 'start_confirmed', printerId });
  }

  /**
   * Skips the printer's next plate: it waits with `cancelled_by_person` until its next plate clear
   * or a change of mode (M8).
   */
  async cancelNext(printerId: string, _by: HoldActor): Promise<void> {
    this.#cancelled.add(printerId);
    this.#only.delete(printerId);
    await this.poke({ kind: 'cancelled_by_person', printerId });
  }

  /**
   * Gives the printer `plateId` as its next plate, until its next plate clear or a change of mode
   * (M8), and logs the person's pick. A printing printer keeps the plate through the clear that
   * ends its print, so it is reserved then (M3 plan Task 7.6a). Throws when the engine cannot
   * start that plate on the printer now, or, for a printing printer, once it is cleared.
   */
  async switchNext(printerId: string, plateId: string, by: HoldActor): Promise<void> {
    const printing = this.#input?.printers.find((p) => p.id === printerId)?.state.kind === 'busy';
    const scheduled = (printing ? this.#likely : this.#decisions).get(printerId);
    const schedulerPlateId = scheduled?.kind === 'start' ? scheduled.chosen.plateId : null;
    const previous = this.#only.get(printerId);
    const wasPinned = this.#pinned.has(printerId);
    this.#only.set(printerId, plateId);
    if (printing) this.#pinned.add(printerId);
    this.#cancelled.delete(printerId);
    this.#failed.delete(printerId);
    await this.poke({ kind: 'switched_by_person', printerId });
    const decision = (printing ? this.#likely : this.#decisions).get(printerId);
    if (decision?.kind === 'start' && decision.chosen.plateId === plateId) {
      await this.#deps.log.appendPick({
        printerId,
        pickedAt: this.#deps.clock.now(),
        by,
        kind: 'switch',
        plateId,
        schedulerPlateId,
        matched: schedulerPlateId === plateId,
      });
      return;
    }
    if (previous === undefined) this.#only.delete(printerId);
    else this.#only.set(printerId, previous);
    if (!wasPinned) this.#pinned.delete(printerId);
    await this.poke({ kind: 'switched_by_person', printerId });
    throw new SchedulerConflictError('The printer cannot take this plate now');
  }

  #armFlush(ms: number): void {
    this.#cancelFlush = this.#timers.after(ms, () => {
      this.#cancelFlush = null;
      this.#running = this.#flush().finally(() => {
        this.#running = null;
        if (this.#pending.length > 0 && this.#started) this.#armFlush(0);
      });
    });
  }

  async #flush(): Promise<void> {
    const batch = this.#pending.splice(0);
    const startedAt = this.#deps.clock.now();
    let failed = false;
    try {
      await this.#decideOnce(batch.map((pending) => pending.event));
    } catch (error) {
      failed = true;
      this.#deps.onError(error);
    } finally {
      const run: DecisionRun = {
        events: [...new Set(batch.map((pending) => pending.event.kind))],
        mode: this.#deps.mode(),
        startedAt,
        endedAt: this.#deps.clock.now(),
        failed,
      };
      for (const listener of this.#runListeners) {
        try {
          listener(run);
        } catch (error) {
          this.#deps.onError(error);
        }
      }
      if (this.#started) this.#armTimer();
      for (const pending of batch) pending.resolve();
    }
  }

  /** The next timer: the tick, or an earlier pre-heat in the mode `on`. */
  #armTimer(): void {
    this.#cancelTimer?.();
    let wait = this.#tickMs;
    let kind: SchedulerEventKind = 'tick';
    const nowMs = this.#deps.clock.now().getTime();
    for (const end of this.#shiftEnds) {
      if (end.waitsUntil === null) continue;
      const until = end.waitsUntil.getTime() - nowMs;
      if (until > 0 && until < wait) {
        wait = until;
        kind = 'shift_end_wait';
      }
    }
    if (this.#mode === 'on') {
      const now = this.#deps.clock.now().getTime();
      for (const decision of this.#decisions.values()) {
        if (decision.kind !== 'start' || this.#jobs.has(decision.printerId)) continue;
        const until = decision.chosen.heatAt.getTime() - now;
        if (until > 0 && until < wait) {
          wait = until;
          kind = 'heat_at';
        }
      }
    }
    this.#cancelTimer = this.#timers.after(wait, () => {
      this.#cancelTimer = null;
      // A timer is its own reason to run; it does not wait for more events.
      void this.#enqueue({ kind }, 0);
    });
  }

  async #decideOnce(events: SchedulerEvent[]): Promise<void> {
    const mode = this.#deps.mode();
    const changed = this.#mode !== undefined && this.#mode !== mode;
    const first = this.#mode === undefined;
    if (changed) {
      this.#cancelled.clear();
      this.#only.clear();
      this.#pinned.clear();
      this.#failed.clear();
      if (mode !== 'on') this.#abortJobs('the scheduler left the mode on');
    }
    this.#mode = mode;
    for (const event of events) {
      if (event.kind === 'plate_cleared' && event.printerId !== undefined) {
        this.#cancelled.delete(event.printerId);
        this.#failed.delete(event.printerId);
        // The clear that ends the print a plate was pinned during keeps the plate for its start.
        if (!this.#pinned.delete(event.printerId)) this.#only.delete(event.printerId);
      }
    }
    if (mode === 'off') {
      this.#shiftEnds = [];
      if (changed || first) {
        await this.#stopDeciding();
        this.#announce(mode);
      }
      return;
    }

    const snapshot = await this.#deps.input.snapshot();
    const now = snapshot.now;
    const stored = new Map(
      (await this.#deps.reservations.list()).map((reservation) => [
        reservation.printerId,
        reservation,
      ]),
    );
    const known = new Set(snapshot.printers.map((printer) => printer.id));
    for (const printerId of stored.keys()) {
      if (!known.has(printerId)) await this.#drop(stored, printerId, 'the printer is gone');
    }
    for (const [printerId, failure] of this.#failed) {
      if (failure.until !== null && failure.until <= now.getTime()) this.#failed.delete(printerId);
    }
    const printers: SchedulerPrinter[] = [];
    for (const printer of snapshot.printers) {
      const reservation = stored.get(printer.id);
      // A held printer loses its reservation, and a job still under way for it stops: the engine
      // leaves a reservation whose pre-heat was sent alone, and it must not go to a new job.
      if (reservation !== undefined && this.#held(printer.id)) {
        await this.#drop(stored, printer.id, 'the printer waits for a person');
        printers.push(printer);
        continue;
      }
      if (reservation !== undefined && printer.state.kind === 'ready') {
        printers.push({ ...printer, state: reservedState(reservation) });
        continue;
      }
      // A printer busy with its job's run keeps the reservation until the job is done.
      if (reservation !== undefined && !this.#jobs.has(printer.id)) {
        await this.#drop(stored, printer.id, 'the printer is no longer ready');
      }
      printers.push(printer);
    }
    const input: SchedulerInput = { ...snapshot, printers };

    // The deadline forecast replays the queue for up to two weeks and blocks while it runs, so it
    // runs on the tick and when the work changes, not on every printer event.
    if (
      now.getTime() - this.#forecastAt >= this.#tickMs ||
      events.some((event) => FORECAST_EVENTS.has(event.kind))
    ) {
      this.#forecastAt = now.getTime();
      this.#atRisk = nextAtRisk(this.#atRisk, forecastDeadlines(input, { atRisk: this.#atRisk }));
    }
    const presenceChange = events.findLast(
      (event) => event.presenceChange !== undefined,
    )?.presenceChange;
    const rank = this.#rank();
    const options = {
      ...rank,
      atRisk: this.#atRisk,
      allowed: (printerId: string, plateId: string) =>
        !this.#cancelled.has(printerId) &&
        !this.#failed.has(printerId) &&
        (this.#only.get(printerId) ?? plateId) === plateId,
      ...(presenceChange === undefined ? {} : { presenceChange }),
    };
    const raw = decide(input, options);
    this.#shiftEnds = this.#viewShiftEnds(input, raw, (other) => decide(other, options));
    const awaiting = new Map<string, { userId: string; until: Date }>();
    for (const end of this.#shiftEnds) {
      if (end.waitsUntil === null) continue;
      for (const printerId of end.dependent) {
        const held = awaiting.get(printerId);
        if (held === undefined || held.until < end.waitsUntil) {
          awaiting.set(printerId, { userId: end.userId, until: end.waitsUntil });
        }
      }
    }
    const decided = raw.map((decision): Decision => {
      const { printerId } = decision;
      const awaits = awaiting.get(printerId);
      if (awaits !== undefined) {
        return { printerId, kind: 'wait', reason: 'awaits_shift_end', awaits };
      }
      if (this.#cancelled.has(printerId)) {
        return { printerId, kind: 'wait', reason: 'cancelled_by_person' };
      }
      const failure = this.#failed.get(printerId);
      if (failure !== undefined) {
        return { printerId, kind: 'wait', reason: 'start_failed', text: failure.text };
      }
      return decision;
    });

    for (const decision of decided) {
      const before = stored.get(decision.printerId);
      if (decision.kind !== 'start') {
        if (before !== undefined) {
          await this.#drop(stored, decision.printerId, 'the engine no longer starts a plate');
        }
        continue;
      }
      const plate = input.plates.find((candidate) => candidate.id === decision.chosen.plateId);
      if (plate === undefined) continue;
      const explanation = explain(decision, input, this.#formatTime);
      const next = reservationOf(decision, plate, before, now, explanation);
      if (before !== undefined && planOf(before) === planOf(next)) continue;
      await this.#deps.reservations.save(next);
      stored.set(next.printerId, next);
      const job = this.#jobs.get(next.printerId);
      if (job !== undefined && job.plan !== jobPlanOf(next)) {
        job.job.abort('the reservation changed');
        this.#jobs.delete(next.printerId);
      }
    }
    this.#decisions = new Map(decided.map((decision) => [decision.printerId, decision]));
    this.#likely = likelyDecisions(input, decided, {
      ...rank,
      atRisk: this.#atRisk,
      allowed: (printerId, plateId) => (this.#only.get(printerId) ?? plateId) === plateId,
    });
    this.#input = input;
    this.#keepCandidates(decided);
    await this.#record(input, mode);
    if (mode === 'on') this.#startDueJobs(input, stored, now);
    if (now.getTime() - this.#prunedAt >= PRUNE_EVERY_MS) {
      this.#prunedAt = now.getTime();
      await this.#deps.log.prune(new Date(now.getTime() - this.#keepLogMs));
    }
    this.#announce(mode);
  }

  /**
   * The open ends of the input (shift-end spec 3), each with the printers whose decision changes
   * with the answer, the choices, and the wait the gate says is running.
   */
  #viewShiftEnds(
    input: SchedulerInput,
    early: Decision[],
    decideFn: (other: SchedulerInput) => Decision[],
  ): ShiftEndView[] {
    const gate = this.#deps.shiftEnd;
    if (gate === undefined) return [];
    const now = input.now;
    return openEnds(input, (userId, locationId) => gate.closed(userId, locationId, now)).map(
      (end) => {
        const until = gate.waitsFor(end.userId, end.locationId, now);
        return {
          ...end,
          dependent: endDependence(input, end, early, decideFn),
          choices: endChoices(input, end, decideFn),
          waitsUntil: until !== null && until > now ? until : null,
        };
      },
    );
  }

  /** Remembers each printer's plates, except where a person narrowed them (see `candidates`). */
  #keepCandidates(decided: Decision[]): void {
    const next = new Map<string, Option[]>();
    for (const decision of decided) {
      const { printerId } = decision;
      if (this.#cancelled.has(printerId) || this.#only.has(printerId)) {
        const kept = this.#candidates.get(printerId);
        if (kept !== undefined) next.set(printerId, kept);
        continue;
      }
      if (decision.kind !== 'start') continue;
      next.set(printerId, [decision.chosen, ...decision.passedOver.map((entry) => entry.option)]);
    }
    this.#candidates = next;
  }

  #announce(mode: SchedulerMode): void {
    for (const listener of this.#listeners) {
      try {
        listener(this.#decisions, mode);
      } catch (error) {
        this.#deps.onError(error);
      }
    }
    const hook = this.#deps.hooks?.schedulerDecided;
    if (hook === undefined || !hook.isUsed()) return;
    // Listeners may take their time; the next run does not wait for them.
    void callSafely(
      hook,
      {
        mode,
        decidedAt: this.#input?.now ?? this.#deps.clock.now(),
        decisions: structuredClone([...this.#decisions.values()]),
      },
      (error, tap) => this.#deps.onError(hookError('schedulerDecided', tap, error)),
    );
  }

  /** The ranking of the `rankCandidates` hook for `decide`, when anything taps it. */
  #rank(): Pick<DecideOptions, 'rank'> {
    const hook = this.#deps.hooks?.rankCandidates;
    if (hook === undefined || !hook.isUsed()) return {};
    return {
      rank: (printerId, options, input) =>
        rankSafely(hook, options, { printerId, input }, (error, tap) =>
          this.#deps.onError(hookError('rankCandidates', tap, error)),
        ),
    };
  }

  /** Drops a printer's reservation and stops its job. */
  async #drop(stored: Map<string, Reservation>, printerId: string, reason: string): Promise<void> {
    await this.#deps.reservations.remove(printerId);
    stored.delete(printerId);
    const job = this.#jobs.get(printerId);
    if (job !== undefined) {
      job.job.abort(reason);
      this.#jobs.delete(printerId);
    }
  }

  /** The mode turned off: no reservation stays, and the log says when the engine stopped. */
  async #stopDeciding(): Promise<void> {
    this.#abortJobs('the scheduler is off');
    for (const reservation of await this.#deps.reservations.list()) {
      await this.#deps.reservations.remove(reservation.printerId);
    }
    this.#decisions = new Map();
    this.#likely = new Map();
    this.#input = null;
    this.#candidates = new Map();
    this.#atRisk = new Set();
    this.#forecastAt = Number.NEGATIVE_INFINITY;
    const now = this.#deps.clock.now();
    const entries: LoggedDecision[] = [];
    for (const previous of this.#logged.values()) {
      if (previous.mode === 'off') continue;
      entries.push({
        printerId: previous.printerId,
        decidedAt: now,
        mode: 'off',
        kind: 'none',
        reason: 'off',
        plateId: null,
        versionId: null,
        orderId: null,
        heatAt: null,
        printAt: null,
        endsAt: null,
        awaitsConfirmation: false,
        explanation: [],
      });
    }
    await this.#append(entries);
  }

  #abortJobs(reason: string): void {
    for (const { job } of this.#jobs.values()) job.abort(reason);
    this.#jobs.clear();
  }

  /** Writes each printer's decision that differs from its last entry. */
  async #record(input: SchedulerInput, mode: SchedulerMode): Promise<void> {
    const entries: LoggedDecision[] = [];
    for (const printer of input.printers) {
      const next = loggedOf(
        printer,
        this.#decisions.get(printer.id),
        input,
        mode,
        this.#formatTime,
      );
      const previous = this.#logged.get(printer.id);
      if (previous === undefined || !sameLoggedDecision(previous, next)) entries.push(next);
    }
    await this.#append(entries);
  }

  async #append(entries: LoggedDecision[]): Promise<void> {
    if (entries.length === 0) return;
    await this.#deps.log.append(entries);
    for (const entry of entries) this.#logged.set(entry.printerId, entry);
  }

  /**
   * What a job's end means for its printer: a person's cancel skips the plate until the next clear
   * (M8); a failure waits for the next clear or the next tick, as the job says.
   */
  #ended(printerId: string, end: DispatchJobEnd): void {
    if (end.kind === 'cancelled_by_person') {
      this.#cancelled.add(printerId);
      return;
    }
    if (end.kind !== 'failed') return;
    this.#failed.set(printerId, {
      text: `its last start failed: ${end.reason}`,
      until: end.retry === 'after_clear' ? null : this.#deps.clock.now().getTime() + this.#tickMs,
    });
  }

  /** Whether a person's cancel or a failed start holds the printer from a new start. */
  #held(printerId: string): boolean {
    return this.#cancelled.has(printerId) || this.#failed.has(printerId);
  }

  /** Hands each reservation whose pre-heat time has come to a dispatch job (mode `on` only). */
  #startDueJobs(input: SchedulerInput, stored: Map<string, Reservation>, now: Date): void {
    const { jobs } = this.#deps;
    if (jobs === null) return;
    for (const reservation of stored.values()) {
      if (this.#jobs.has(reservation.printerId) || this.#held(reservation.printerId)) continue;
      if (reservation.heatAt.getTime() > now.getTime()) continue;
      if (reservation.awaitsConfirmation && reservation.confirmedAt === null) continue;
      const plate = input.plates.find((candidate) => candidate.id === reservation.plateId);
      if (plate === undefined) continue;
      const { printerId } = reservation;
      const entry = {
        plan: jobPlanOf(reservation),
        job: jobs.start(reservation, plate, (end) => {
          // A job the loop aborted or replaced has no say over the printer any more.
          if (this.#jobs.get(printerId) !== entry) return;
          this.#jobs.delete(printerId);
          this.#ended(printerId, end);
          void this.poke({ kind: 'run_changed', printerId });
        }),
      };
      this.#jobs.set(reservation.printerId, entry);
    }
  }
}
