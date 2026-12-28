import { createHash } from 'node:crypto';
import {
  answerOf,
  type Clock,
  type ConfirmReason,
  type DecideInput,
  type DecidePrinter,
  type Decision,
  type FarmHooks,
  type FarmScheduler,
  farmDecide,
  type LinkSuggestion,
  listOrderFor,
  type NothingDecision,
  type OutsideAnswer,
  plateRefusal,
  queueCandidates,
  type SchedulerModeSetting,
  type Situation,
  type StartDecision,
  situationKey,
  takeFromRow,
  waitsTogether,
} from '@plastic-barrel/core';
import type { PlayerDecisionOutcome, PlayerDecisionRepository } from '@plastic-barrel/db';
import { BedMeasurementRefused } from './bed-measure.ts';
import type { AskedPrinter, OutsideRequests } from './outside-requests.ts';
import type { CheckResult } from './player-check.ts';
import type { PlayerSnapshot, SnapshotOptions } from './player-input.ts';
import { type PreparationHeatDeps, screenPreparationHeat, waitHeat } from './preparation-heat.ts';
import type { PrintBlocks } from './print-blocks.ts';
import { StartConflict, type StartRequest } from './print-start.ts';
import type { EndingPass } from './run-loops.ts';
import type { RunTracker } from './run-tracker.ts';
import { decisionOut } from './scheduler-decisions.ts';
import { choosesOnceCleared, type SchedulerInputs, stateOf } from './scheduler-input.ts';
import type { SchedulerModeSwitch } from './scheduler-mode.ts';
import type { WaitHeat } from './wait-heat.ts';

/** How often the player looks again: time alone moves plates in and out of the conditions (7.1). */
export const PLAYER_TICK_MS = 60_000;
/** How long the decision log keeps its rows (spec 12.2). */
export const LOG_KEEP_MS = 30 * 86_400_000;
const DAY_MS = 86_400_000;

/** A loaded spool as a confirmation shows it. */
export type ConfirmSpool = {
  spoolId: string | null;
  filamentId: string | null;
  material: string;
  colour: string;
  colourName: string | null;
  /** The spool's label on one line, as the farm's settings say (spool label design). */
  label: string;
};

/** What a person needs to confirm a start that waits (spec 10.4): the spool and the unlinked slots. */
export interface ConfirmDetails {
  /** The spool of the head that prints the plate; null for a plate that several heads print. */
  loadedSpool: ConfirmSpool | null;
  /**
   * What each head of a plate that several heads print holds (untracked filament per head design
   * 10.7): its spool, or the list of a head without tracking in words. Empty for any other plate.
   */
  loadedTools: Array<{ tool: number; spool: ConfirmSpool | null; untracked: string | null }>;
  unmappedSlots: Array<{
    slot: number;
    /** The head that prints the slot; null on a printer of one filament. */
    tool: number | null;
    filamentProfileId: string;
    filamentProfileName: string;
    /** The links of the closest earlier profile, for a person to confirm; null without one. */
    suggestion: (LinkSuggestion & { filaments: Array<{ id: string; name: string }> }) | null;
  }>;
  /** The slots whose profile is linked to other filaments than the one loaded (spec 6.5a). */
  notLinkedSlots: Array<{
    slot: number;
    tool: number | null;
    filamentProfileId: string;
    filamentProfileName: string;
    /** The loaded filament, to link; null for a head without tracking, whose filament is not known. */
    filamentId: string | null;
    filamentName: string | null;
  }>;
}

/** A decision with what the farm did with it. */
export type ActedDecision = Decision & {
  /** For a start that waits for a person: what the confirmation shows; null otherwise. */
  details: ConfirmDetails | null;
  outcome: PlayerDecisionOutcome;
  /** Why a start was dropped; null otherwise. */
  outcomeReason: string | null;
  /** For a start that waits for a person: who confirmed it and when; null while nobody has. */
  confirmation: { at: Date; by: string | null } | null;
  /** For a start that waits for a person: names it with its plate and spool (`PlayerRuntime.confirm`). */
  waitId?: string;
};

/** The last run of the player. */
export interface PlayerRun {
  at: Date;
  mode: SchedulerModeSetting;
  decisions: ActedDecision[];
  /** The snapshot the run decided on, for the names the answers carry; null when off. */
  input: DecideInput | null;
  /** The whole snapshot of the run, which the visit forecast plays forward; null when off. */
  snapshot: PlayerSnapshot | null;
}

export interface PlayerRuntimeDeps {
  mode(): Promise<SchedulerModeSetting>;
  scheduler: FarmScheduler;
  inputs: { snapshot(options?: SnapshotOptions): Promise<PlayerSnapshot> };
  check(decision: StartDecision): Promise<CheckResult>;
  starts: { start(request: StartRequest): Promise<string> };
  /** The heat of a printer that waits for the rest of its visit (spec 7.3a); none when left out. */
  waitHeat?: Pick<WaitHeat, 'warming' | 'start' | 'handOver' | 'stop'>;
  /**
   * The printers in auto that only heat with nothing behind it keeps from being ready
   * (`heldByHeat`): each run logs that. None are named when left out.
   */
  heldByHeat?(): Promise<NothingDecision[]>;
  /**
   * Runs a controlled bed measurement the player placed (spec 10.6, bed level 6.2): in front of the
   * chosen plate, or on a printer with nothing to print. None run when left out.
   */
  measure?: {
    startAutomatic(
      printerId: string,
      request: { forced: boolean; plateBedC: number | null },
    ): Promise<void>;
  };
  log: Pick<PlayerDecisionRepository, 'add' | 'prune'>;
  /** What a confirmation shows for a start that waits; none without it. */
  details?(decision: StartDecision): Promise<ConfirmDetails>;
  clock: Clock;
  timers: { after(ms: number, fn: () => void): () => void };
  onError(error: unknown): void;
  /**
   * The open requests of outside schedulers (spec 11.6d). Without them, a printer that reaches a
   * queue of an outside scheduler waits with nobody asked.
   */
  outside?: OutsideRequests;
  /**
   * The files under way that print their plate several times (repeated G-code design 5.4): the
   * passes about to end, and what is decided about the next ones. None when left out.
   */
  loops?: Pick<RunTracker, 'endings' | 'nextRow' | 'endLoop'>;
  /** Notes that an outside scheduler read a request or answered. */
  seen?(schedulerId: string): void;
  /**
   * Asks outside schedulers what they would pick for a printer as if it were ready (spec 11.6i);
   * without it, their queues are taken in list order.
   */
  imagine?: {
    ask(
      schedulerId: string,
      situations: Situation[],
      snapshot: PlayerSnapshot,
      timeoutMs: number,
    ): Promise<Map<string, OutsideAnswer>>;
    imagining(): Promise<ReadonlySet<string>>;
  };
}

/** How long a suggestion waits for an outside scheduler's answer (spec 11.6i). */
export const SUGGEST_WAIT_MS = 10_000;

/** What the farm did with one answer of an outside scheduler (spec 11.6f). */
export interface AnswerOutcome {
  printerId: string;
  /** `walked_on`: it answered nothing, and the printer walks on to its next queue. */
  outcome: 'started' | 'waiting' | 'dropped' | 'walked_on';
  reason: string | null;
}

/** A start that waits for a person (spec 10.4), until the next run picks something else. */
interface Wait {
  rowId: string;
  plateId: string;
  /** What the printer held when the wait began (`DecidePrinter.filament`). */
  filament: string | undefined;
  reasons: ConfirmReason[];
  confirmation: { at: Date; by: string | null } | null;
  details: ConfirmDetails | null;
  /**
   * Kept while the printer measures its bed in front of this plate: the runs in between decide
   * nothing for it, and the confirmation given holds for the start that follows.
   */
  held?: boolean;
}

/**
 * Names what a person confirms: the plate, and what the printer holds. The same after a restart, so
 * a button in a chat keeps working, and short enough for one.
 */
function waitIdOf(wait: Pick<Wait, 'plateId' | 'filament'>): string {
  return createHash('sha256')
    .update(JSON.stringify([wait.plateId, wait.filament ?? null]))
    .digest('hex')
    .slice(0, 8);
}

/**
 * The scheduler at work (scheduler rethink spec 7.1, 10, 11.3, 12.2): while the switch names a
 * scheduler, every run asks it for the printers ready now, checks each start, starts what passes
 * with its row, holds starts that wait for a person until someone confirms, and writes the log.
 * One run at a time; a trigger during a run asks for one more after it.
 */
export class PlayerRuntime {
  readonly #deps: PlayerRuntimeDeps;
  readonly #waits = new Map<string, Wait>();
  readonly #listeners = new Set<(run: PlayerRun) => void>();
  /** The sentence each printer last logged with nothing to start, so an idle printer logs once. */
  readonly #idle = new Map<string, string>();
  #last: PlayerRun | null = null;
  #running: Promise<void> | null = null;
  #again = false;
  #stopTimer: (() => void) | null = null;
  #prunedAt = 0;
  #stopped = false;
  /** The queues an outside scheduler gave a printer nothing for, and when, until the next tick. */
  readonly #declined = new Map<string, Map<string, number>>();
  /** What an outside scheduler answered for a pass about to end, by printer: it holds for that pass. */
  readonly #kept = new Map<string, { runId: string; answer: OutsideAnswer }>();
  /** What was last logged about the pass after the one under way, by printer. */
  readonly #passes = new Map<string, string>();

  constructor(deps: PlayerRuntimeDeps) {
    this.#deps = deps;
  }

  /** Hears every run, after its starts; returns a function that stops it. */
  onRun(listener: (run: PlayerRun) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #told(run: PlayerRun): void {
    for (const listener of this.#listeners) {
      try {
        listener(run);
      } catch (error) {
        this.#deps.onError(error);
      }
    }
  }

  /** The last run; null before the first. */
  last(): PlayerRun | null {
    return this.#last;
  }

  /** Starts the minute timer and runs once. */
  start(): void {
    this.#stopped = false;
    this.#schedule();
    void this.run();
  }

  stop(): void {
    this.#stopped = true;
    this.#stopTimer?.();
    this.#stopTimer = null;
  }

  /** Waits for the run under way, if any. */
  async idle(): Promise<void> {
    while (this.#running !== null) await this.#running;
  }

  /** Runs the player now, or once more after the run under way. */
  run(): Promise<void> {
    if (this.#running !== null) {
      this.#again = true;
      return this.#running;
    }
    this.#running = (async () => {
      try {
        do {
          this.#again = false;
          await this.#once();
        } while (this.#again && !this.#stopped);
      } catch (error) {
        this.#deps.onError(error);
      } finally {
        this.#running = null;
      }
    })();
    return this.#running;
  }

  /**
   * A person confirms the start that waits on a printer (spec 10.4). The next run starts it if it
   * still picks the same plate. `changed` when the start that waits is not the one they saw, by its
   * `waitId`, or when the run finds another spool or plate and waits again.
   */
  async confirm(
    printerId: string,
    by: string | null,
    waitId?: string,
  ): Promise<'confirmed' | 'changed' | 'nothing'> {
    const wait = this.#waits.get(printerId);
    if (wait === undefined) return 'nothing';
    if (waitId !== undefined && waitId !== waitIdOf(wait)) return 'changed';
    wait.confirmation = { at: this.#deps.clock.now(), by };
    await this.run();
    const after = this.#waits.get(printerId);
    return after !== undefined && after !== wait && after.confirmation === null
      ? 'changed'
      : 'confirmed';
  }

  /**
   * Whether the start that waits on a printer is another one than `waitId` names, or its spool was
   * changed since the last run. Read it before saving links a person confirms with the start.
   */
  async changedSince(printerId: string, waitId?: string): Promise<boolean> {
    const wait = this.#waits.get(printerId);
    if (wait === undefined) return false;
    if (waitId !== undefined && waitId !== waitIdOf(wait)) return true;
    const { input } = await this.#deps.inputs.snapshot();
    const printer = input.printers.find((one) => one.id === printerId);
    return printer !== undefined && printer.filament !== wait.filament;
  }

  /** What waits for a confirmation on a printer, or null. */
  waiting(printerId: string): { reasons: ConfirmReason[] } | null {
    const wait = this.#waits.get(printerId);
    return wait === undefined || wait.confirmation !== null ? null : { reasons: wait.reasons };
  }

  /**
   * What the schedulers would start on one printer now, as if it were ready (spec 10.2): the farm
   * walks its queues, the player answers at once, an outside scheduler is asked about the imagined
   * situation and waited for up to ten seconds, and its queue is taken in list order without an
   * answer (11.6i). Nothing starts, whatever the switch says.
   */
  async suggest(printerId: string): Promise<{ decision: Decision | null; input: DecideInput }> {
    const snapshot = await this.#deps.inputs.snapshot({ asIfReady: [printerId] });
    const input = snapshot.input;
    const printer = input.printers.find((one) => one.id === printerId);
    if (printer === undefined) return { decision: null, input };
    const decisions = await this.#suggested(
      { ...input, printers: [{ ...printer, block: null }] },
      snapshot,
    );
    return { decision: decisions.find((one) => one.printerId === printerId) ?? null, input };
  }

  /**
   * What the schedulers would start on each of these printers now, each as if it alone were ready
   * (spec 14.4, "Next" of a free printer): one snapshot, one decision per printer, nothing started.
   */
  async suggestEach(
    printerIds: readonly string[],
  ): Promise<{ decisions: Decision[]; input: DecideInput }> {
    const snapshot = await this.#deps.inputs.snapshot({ asIfReady: printerIds });
    const { input } = snapshot;
    const each = await Promise.all(
      input.printers.map(async (printer) =>
        (
          await this.#suggested({ ...input, printers: [{ ...printer, block: null }] }, snapshot)
        ).filter((one) => one.printerId === printer.id),
      ),
    );
    return { decisions: each.flat(), input };
  }

  /** The farm's decision on `input` with outside schedulers asked about it as imagined (11.6i). */
  async #suggested(input: DecideInput, snapshot: PlayerSnapshot): Promise<Decision[]> {
    const player = this.#deps.scheduler;
    const askers = (await this.#deps.imagine?.imagining()) ?? new Set<string>();
    const answers = new Map<string, OutsideAnswer>();
    for (let round = 0; ; round += 1) {
      const asks: Situation[] = [];
      const { decisions } = farmDecide(input, (schedulerId, narrowed) => {
        if (schedulerId === player.id) return { kind: 'now', decisions: player.decide(narrowed) };
        const left = new Map<string, Record<string, number>>();
        const out: Decision[] = [];
        for (const printer of narrowed.printers) {
          const key = situationKey(printer, narrowed, left);
          const answer = answers.get(key);
          const result = answer === undefined ? null : answerOf(narrowed, printer, answer, left);
          let decision: Decision;
          if (result?.ok === true) {
            decision = result.decision;
          } else if (answer === undefined && round === 0 && askers.has(schedulerId)) {
            asks.push({
              key,
              schedulerId,
              at: narrowed.now,
              printerId: printer.id,
              queueIds: printer.queueIds,
              input: { ...narrowed, printers: [printer] },
            });
            continue;
          } else {
            decision = listOrderFor(printer, narrowed, left);
          }
          if (decision.kind === 'start') takeFromRow(left, decision, narrowed);
          out.push(decision);
        }
        return asks.length > 0 ? { kind: 'later' } : { kind: 'now', decisions: out };
      });
      if (asks.length === 0 || this.#deps.imagine === undefined) return decisions;
      const bySchedulers = new Map<string, Situation[]>();
      for (const one of asks) {
        bySchedulers.set(one.schedulerId, [...(bySchedulers.get(one.schedulerId) ?? []), one]);
      }
      const imagine = this.#deps.imagine;
      for (const map of await Promise.all(
        [...bySchedulers].map(([id, situations]) =>
          imagine.ask(id, situations, snapshot, SUGGEST_WAIT_MS),
        ),
      )) {
        for (const [key, answer] of map) answers.set(key, answer);
      }
    }
  }

  #schedule(): void {
    if (this.#stopped) return;
    this.#stopTimer = this.#deps.timers.after(PLAYER_TICK_MS, () => {
      this.#schedule();
      void this.run();
    });
  }

  /**
   * The snapshot with the plates whose filament a person confirmed for the start that waits: such a
   * plate is chosen as any other (spec 6.5b), unless another filament is on the printer by now.
   */
  #withConfirmed(snapshot: PlayerSnapshot): PlayerSnapshot {
    const printers = snapshot.input.printers.map((printer) => {
      const wait = this.#waits.get(printer.id);
      return wait === undefined || wait.confirmation === null || wait.filament !== printer.filament
        ? printer
        : { ...printer, confirmedPlateId: wait.plateId };
    });
    return { ...snapshot, input: { ...snapshot.input, printers } };
  }

  /** The queues each printer's outside schedulers gave it nothing for within the last tick. */
  #declinedAt(at: Date): Map<string, Set<string>> {
    const fresh = new Map<string, Set<string>>();
    for (const [printerId, queues] of this.#declined) {
      for (const [queueId, when] of queues) {
        if (at.getTime() - when >= PLAYER_TICK_MS) queues.delete(queueId);
      }
      if (queues.size === 0) this.#declined.delete(printerId);
      else fresh.set(printerId, new Set(queues.keys()));
    }
    return fresh;
  }

  async #once(): Promise<void> {
    const { clock, log } = this.#deps;
    const mode = await this.#deps.mode();
    const at = clock.now();
    if (mode === 'off') {
      for (const printerId of this.#deps.waitHeat?.warming() ?? []) {
        await this.#deps.waitHeat?.stop(printerId);
      }
      this.#waits.clear();
      this.#idle.clear();
      this.#deps.outside?.closeAll();
      await this.#endOthers(null);
      this.#last = { at, mode, decisions: [], input: null, snapshot: null };
      this.#told(this.#last);
      return;
    }
    const snapshot = this.#withConfirmed(await this.#deps.inputs.snapshot());
    const player = this.#deps.scheduler;
    // A cleared printer waits for the rest of its visit, so the printers of one visit choose
    // together (spec 7.3a); the others are decided now.
    const together = waitsTogether(snapshot.input);
    const waitingIds = new Set(together.map((decision) => decision.printerId));
    const deciding: DecideInput =
      waitingIds.size === 0
        ? snapshot.input
        : {
            ...snapshot.input,
            printers: snapshot.input.printers.filter((printer) => !waitingIds.has(printer.id)),
          };
    // Printers handed to outside schedulers, by scheduler, with the input they were handed.
    const handed = new Map<string, { printers: AskedPrinter[]; input: DecideInput }>();
    const { decisions } = farmDecide(
      deciding,
      (schedulerId, narrowed) => {
        if (schedulerId === player.id) return { kind: 'now', decisions: player.decide(narrowed) };
        const known = handed.get(schedulerId);
        const { settled, open } = this.#settled(narrowed, snapshot);
        if (open.length === 0) return { kind: 'later', settled };
        const asked = open.map((printer) => ({
          printerId: printer.id,
          queueIds: printer.queueIds,
          walked: printer.walked ?? [],
        }));
        handed.set(schedulerId, {
          printers: [...(known?.printers ?? []), ...asked],
          input: {
            ...narrowed,
            printers: [...(known?.input.printers ?? []), ...open],
          },
        });
        return { kind: 'later', settled };
      },
      this.#declinedAt(at),
    );
    const outside = this.#deps.outside;
    if (outside !== undefined) {
      for (const schedulerId of outside.schedulers()) {
        if (!handed.has(schedulerId)) outside.close(schedulerId);
      }
      for (const [schedulerId, { printers, input }] of handed) {
        outside.open(schedulerId, printers, input, snapshot, requestKey(printers, input), at);
      }
    }
    const acted: ActedDecision[] = [];
    for (const decision of decisions) {
      acted.push(await this.#act(decision, snapshot, at, player.id));
    }
    // A printer whose file could go on and that nobody decides for starts nothing: its file ends.
    for (const pass of [...(snapshot.given ?? []), ...(snapshot.ending?.values() ?? [])]) {
      const { printerId, runId } = pass;
      const asked = [...handed.values()].some(({ printers }) =>
        printers.some((one) => one.printerId === printerId),
      );
      if (asked || decisions.some((one) => one.printerId === printerId)) continue;
      this.#deps.loops?.endLoop(printerId, runId);
    }
    await this.#endOthers(snapshot);
    for (const decision of together) {
      acted.push(await this.#wait(decision, snapshot.input, at, player.id));
    }
    const ready = new Set(snapshot.input.printers.map((printer) => printer.id));
    for (const decision of (await this.#deps.heldByHeat?.()) ?? []) {
      if (ready.has(decision.printerId)) continue;
      acted.push(await this.#wait(decision, snapshot.input, at, player.id));
    }
    await this.#heatWaits(together, acted);
    // A start may have taken the last plate of a printer the others wait for, or left one that
    // waits a single plate to choose from: look again now, not at the next tick. A file that goes on
    // takes nothing it had not been decided for, and would say so again each time.
    const starts = acted.some(
      (one) => one.outcome === 'started' && !snapshot.ending?.has(one.printerId),
    );
    if (together.length > 0 && starts) this.#again = true;
    // A wait the run no longer picks is dropped (Readings: confirmation); one an outside scheduler
    // is asked about again stays until it answers.
    const asked = new Set(
      [...handed.values()].flatMap(({ printers }) => printers.map((p) => p.printerId)),
    );
    for (const [printerId, wait] of [...this.#waits.entries()]) {
      if (asked.has(printerId) || wait.held === true) continue;
      if (!acted.some((one) => one.printerId === printerId && one.outcome === 'waiting')) {
        this.#waits.delete(printerId);
      }
    }
    this.#last = { at, mode, decisions: acted, input: snapshot.input, snapshot };
    this.#told(this.#last);
    if (at.getTime() - this.#prunedAt >= DAY_MS) {
      this.#prunedAt = at.getTime();
      await log.prune(new Date(at.getTime() - LOG_KEEP_MS));
    }
  }

  /**
   * An outside scheduler answers for printers it was asked about (spec 11.6f): each answer is
   * turned into a decision on the farm as it is now and checked, logged and acted on as a player's
   * decision is. An answer for a printer that waits for it no more is dropped as `not_waiting`, and
   * every answer while auto starts are off as `off`. Nothing sends the printer on to its next
   * queue.
   */
  async answer(
    schedulerId: string,
    answers: Array<{ printerId: string } & OutsideAnswer>,
  ): Promise<AnswerOutcome[]> {
    const at = this.#deps.clock.now();
    this.#deps.seen?.(schedulerId);
    const mode = await this.#deps.mode();
    const outcomes: AnswerOutcome[] = [];
    const snapshot = mode === 'off' ? null : await this.#deps.inputs.snapshot();
    let walkOn = false;
    // What the answers before took, so two printers cannot both take a row's last plate (7.4).
    const left = new Map<string, Record<string, number>>();
    for (const answer of answers) {
      const asked = this.#deps.outside?.asked(schedulerId, answer.printerId) ?? null;
      const printer = snapshot?.input.printers.find((one) => one.id === answer.printerId);
      if (snapshot === null || asked === null || printer === undefined) {
        const reason = snapshot === null ? 'off' : 'not_waiting';
        await this.#writeAnswer(schedulerId, answer, reason, snapshot?.input ?? null, at);
        outcomes.push({ printerId: answer.printerId, outcome: 'dropped', reason });
        continue;
      }
      this.#deps.outside?.answered(schedulerId, printer.id);
      const handed = { ...printer, queueIds: asked.queueIds, walked: asked.walked };
      const result = answerOf(snapshot.input, handed, answer, left);
      if (!result.ok) {
        await this.#writeAnswer(schedulerId, answer, result.reason, snapshot.input, at);
        outcomes.push({ printerId: printer.id, outcome: 'dropped', reason: result.reason });
        // The printer still waits: the scheduler is asked again at once, not in a minute.
        walkOn = true;
        continue;
      }
      const decision = result.decision;
      if (decision.kind === 'nothing') {
        const queues = this.#declined.get(printer.id) ?? new Map<string, number>();
        for (const queueId of asked.queueIds) queues.set(queueId, at.getTime());
        this.#declined.set(printer.id, queues);
        await this.#write(
          { ...decision, outcome: 'none', outcomeReason: null, confirmation: null, details: null },
          snapshot.input,
          at,
          schedulerId,
        );
        outcomes.push({ printerId: printer.id, outcome: 'walked_on', reason: null });
        walkOn = true;
        continue;
      }
      takeFromRow(left, decision, snapshot.input);
      const pass = snapshot.ending?.get(printer.id);
      if (pass !== undefined) this.#kept.set(printer.id, { runId: pass.runId, answer });
      const acted = await this.#act(decision, snapshot, at, schedulerId);
      if (this.#last !== null) {
        this.#last = {
          ...this.#last,
          decisions: [...this.#last.decisions.filter((one) => one.printerId !== printer.id), acted],
        };
        this.#told(this.#last);
      }
      outcomes.push({
        printerId: printer.id,
        outcome: acted.outcome === 'none' ? 'dropped' : acted.outcome,
        reason: acted.outcomeReason,
      });
    }
    if (walkOn) void this.run();
    return outcomes;
  }

  /** Logs an answer the farm dropped before it became a decision. */
  async #writeAnswer(
    schedulerId: string,
    answer: { printerId: string } & OutsideAnswer,
    reason: string,
    input: DecideInput | null,
    at: Date,
  ): Promise<void> {
    try {
      await this.#deps.log.add({
        at,
        scheduler: schedulerId,
        acted: true,
        printerId: input?.printerNames.has(answer.printerId) === true ? answer.printerId : null,
        printerName: input?.printerNames.get(answer.printerId) ?? answer.printerId,
        kind: answer.kind,
        queueId: null,
        rowId: answer.kind === 'start' ? answer.rowId : null,
        plateId: answer.kind === 'start' ? answer.plateId : null,
        versionId: null,
        sentence: answer.sentence,
        reasons: { answer },
        input: { now: input?.now ?? at },
        outcome: 'dropped',
        outcomeReason: reason,
      });
    } catch (error) {
      this.#deps.onError(error);
    }
  }

  /**
   * The heat of the printers that wait for their visit (spec 7.3a): each heats its bed to the lowest
   * temperature its plates could need. A printer whose wait ended hands the heat to what it started,
   * or switches it off when it started nothing.
   */
  async #heatWaits(together: NothingDecision[], acted: ActedDecision[]): Promise<void> {
    const heat = this.#deps.waitHeat;
    if (heat === undefined) return;
    const waiting = new Set(together.map((decision) => decision.printerId));
    for (const decision of together) {
      const bedTempC = decision.together?.bedTempC ?? null;
      if (bedTempC !== null) await heat.start(decision.printerId, bedTempC);
    }
    for (const printerId of heat.warming()) {
      if (waiting.has(printerId)) continue;
      const started = acted.some(
        (one) => one.printerId === printerId && one.kind === 'start' && one.outcome === 'started',
      );
      if (started) heat.handOver(printerId);
      else await heat.stop(printerId);
    }
  }

  /**
   * A printer that waits, for the rest of its visit (spec 7.3a) or for its heaters to go off: it
   * starts nothing and measures nothing meanwhile, and logs its wait once, as an idle printer does.
   */
  async #wait(
    decision: NothingDecision,
    input: DecideInput,
    at: Date,
    schedulerId: string,
  ): Promise<ActedDecision> {
    const acted: ActedDecision = {
      ...decision,
      outcome: 'none',
      outcomeReason: null,
      confirmation: null,
      details: null,
    };
    if (this.#idle.get(decision.printerId) !== decision.sentence) {
      this.#idle.set(decision.printerId, decision.sentence);
      await this.#write(acted, input, at, schedulerId);
    }
    return acted;
  }

  /**
   * The starts an outside scheduler has settled for passes about to end, still good now, and the
   * printers to ask it about. Until it answers, the loop of one goes on for the first row in list
   * order that takes the plate (repeated G-code design 5.4).
   */
  #settled(
    input: DecideInput,
    snapshot: PlayerSnapshot,
  ): { settled: StartDecision[]; open: DecidePrinter[] } {
    const left = new Map<string, Record<string, number>>();
    const settled: StartDecision[] = [];
    const open: DecidePrinter[] = [];
    for (const printer of input.printers) {
      const pass = snapshot.ending?.get(printer.id);
      const kept = this.#kept.get(printer.id);
      if (pass !== undefined && kept?.runId === pass.runId) {
        const result = answerOf(input, printer, kept.answer, left);
        if (result.ok && result.decision.kind === 'start') {
          takeFromRow(left, result.decision, input);
          settled.push(result.decision);
          continue;
        }
      }
      open.push(printer);
      if (pass === undefined) continue;
      const whole = snapshot.input.printers.find((one) => one.id === printer.id) ?? printer;
      const next = whole.queueIds
        .flatMap((id) => snapshot.input.queues.get(id) ?? [])
        .flatMap((queue) => queueCandidates(queue, whole, snapshot.input, new Map()))
        .find((one) => one.versionId === pass.versionId);
      if (next === undefined) this.#deps.loops?.endLoop(printer.id, pass.runId);
      else {
        const row = { rowId: next.rowId, orderId: next.row.orderId };
        this.#deps.loops?.nextRow(printer.id, pass.runId, row);
      }
    }
    return { settled, open };
  }

  /**
   * Ends the loops a person started for a queue row that takes no more, and with auto starts off
   * (`snapshot` null) every one the scheduler started.
   */
  async #endOthers(snapshot: PlayerSnapshot | null): Promise<void> {
    const { loops, inputs } = this.#deps;
    const end = ({ printerId, runId }: EndingPass) => loops?.endLoop(printerId, runId);
    let farm = snapshot;
    for (const pass of loops?.endings() ?? []) {
      if (pass.auto && snapshot === null) end(pass);
      if (!pass.forRow) continue;
      farm ??= await inputs.snapshot();
      if (!rowTakes(farm, pass)) end(pass);
    }
  }

  /**
   * What is decided about the pass after the one that ends now (repeated G-code design 5.4): the
   * same plate lets the file go on, for the row decided; anything else ends it, and the printer is
   * decided for again once it is free. Logged once for each answer.
   */
  async #passAfter(
    decision: Decision,
    pass: EndingPass,
    input: DecideInput,
    at: Date,
    schedulerId: string,
  ): Promise<ActedDecision> {
    const { printerId } = decision;
    // The filament was confirmed for the first pass, and nobody changed it since.
    const goesOn =
      decision.kind === 'start' &&
      decision.versionId === pass.versionId &&
      decision.measurementFirst === null &&
      (decision.awaitsConfirmation.length === 0 || !pass.refilled);
    if (goesOn) {
      const row = { rowId: decision.rowId, orderId: decision.orderId };
      this.#deps.loops?.nextRow(printerId, pass.runId, row);
    } else this.#deps.loops?.endLoop(printerId, pass.runId);
    const acted: ActedDecision = {
      ...decision,
      outcome: decision.kind === 'start' ? 'started' : 'none',
      outcomeReason: decision.kind === 'start' && !goesOn ? 'repeats_end_first' : null,
      confirmation: null,
      details: null,
    };
    const start = decision.kind === 'start' ? [decision.rowId, decision.plateId] : [];
    const key = JSON.stringify([pass.runId, goesOn, ...start]);
    if (this.#passes.get(printerId) !== key) {
      this.#passes.set(printerId, key);
      await this.#write(acted, input, at, schedulerId);
    }
    return acted;
  }

  async #act(
    decision: Decision,
    snapshot: PlayerSnapshot,
    at: Date,
    schedulerId: string,
  ): Promise<ActedDecision> {
    const { input } = snapshot;
    const pass = snapshot.ending?.get(decision.printerId);
    if (pass !== undefined) return this.#passAfter(decision, pass, input, at, schedulerId);
    // The printer is decided for again: a wait held through its measurement goes back to normal.
    const held = this.#waits.get(decision.printerId);
    if (held !== undefined) held.held = false;
    if (decision.kind === 'nothing') {
      await this.#measureIdle(decision.printerId, input);
      const acted: ActedDecision = {
        ...decision,
        outcome: 'none',
        outcomeReason: null,
        confirmation: null,
        details: null,
      };
      if (this.#idle.get(decision.printerId) !== decision.sentence) {
        this.#idle.set(decision.printerId, decision.sentence);
        await this.#write(acted, input, at, schedulerId);
      }
      return acted;
    }
    this.#idle.delete(decision.printerId);
    let confirmation: Wait['confirmation'] = null;
    if (decision.awaitsConfirmation.length > 0) {
      const wait = this.#waits.get(decision.printerId);
      const { filament } = input.printers.find((one) => one.id === decision.printerId) ?? {};
      // Nobody's confirmation counts for a spool they did not see (spec 10.4).
      const same =
        wait !== undefined &&
        wait.rowId === decision.rowId &&
        wait.plateId === decision.plateId &&
        wait.filament === filament;
      // Links that changed meanwhile change what there is to confirm, not whose start it is.
      if (same && wait.reasons.join() !== decision.awaitsConfirmation.join()) {
        wait.reasons = decision.awaitsConfirmation;
        wait.details = (await this.#deps.details?.(decision)) ?? null;
      }
      if (!same || wait.confirmation === null) {
        if (!same) {
          this.#waits.set(decision.printerId, {
            rowId: decision.rowId,
            plateId: decision.plateId,
            filament,
            reasons: decision.awaitsConfirmation,
            confirmation: null,
            details: (await this.#deps.details?.(decision)) ?? null,
          });
        }
        const acted: ActedDecision = {
          ...decision,
          outcome: 'waiting',
          outcomeReason: null,
          confirmation: null,
          details: this.#waits.get(decision.printerId)?.details ?? null,
          waitId: waitIdOf({ plateId: decision.plateId, filament }),
        };
        if (!same) await this.#write(acted, input, at, schedulerId);
        return acted;
      }
      confirmation = wait.confirmation;
    }
    const checked = await this.#deps.check(decision);
    if (!checked.ok) {
      const acted: ActedDecision = {
        ...decision,
        outcome: 'dropped',
        outcomeReason: checked.reason,
        confirmation,
        details: null,
      };
      await this.#write(acted, input, at, schedulerId);
      return acted;
    }
    // The measurement goes first; the plate starts at the next decision, once it has finished. A
    // confirmation given stays for the plate.
    if (decision.measurementFirst !== null && (await this.#measure(decision, input))) {
      const kept = this.#waits.get(decision.printerId);
      if (kept !== undefined) kept.held = true;
      const acted: ActedDecision = {
        ...decision,
        outcome: 'started',
        outcomeReason: 'bed_measurement_first',
        confirmation,
        details: null,
      };
      await this.#write(acted, input, at, schedulerId);
      return acted;
    }
    try {
      await this.#deps.starts.start({
        printerId: decision.printerId,
        target: { kind: 'version', versionId: decision.versionId },
        slots: checked.slots,
        by: null,
        overrideBlock: false,
        power: 'wait',
        row: { rowId: decision.rowId, orderId: decision.orderId },
        ...(checked.overPreparationHeat === true ? { overPreparationHeat: true } : {}),
        // Only a print block holds the print back; otherwise it goes as soon as the bed is hot.
        ...(decision.blockEndsAt !== null && decision.blockEndsAt.getTime() > at.getTime()
          ? { printAt: decision.blockEndsAt }
          : {}),
      });
    } catch (error) {
      if (!(error instanceof StartConflict)) throw error;
      const acted: ActedDecision = {
        ...decision,
        outcome: 'dropped',
        outcomeReason: error.code,
        confirmation,
        details: null,
      };
      await this.#write(acted, input, at, schedulerId);
      return acted;
    }
    this.#waits.delete(decision.printerId);
    const acted: ActedDecision = {
      ...decision,
      outcome: 'started',
      outcomeReason: null,
      confirmation,
      details: null,
    };
    await this.#write(acted, input, at, schedulerId);
    return acted;
  }

  /**
   * Starts the bed measurement placed in front of a start; false when it could not start, and the
   * plate then goes as decided.
   */
  async #measure(decision: StartDecision, input: DecideInput): Promise<boolean> {
    const measure = this.#deps.measure;
    const first = decision.measurementFirst;
    if (measure === undefined || first === null) return false;
    const plate = input.plates.get(decision.plateId);
    try {
      await measure.startAutomatic(decision.printerId, {
        forced: first.forced,
        plateBedC: plate?.bedTempC ?? null,
      });
      return true;
    } catch (error) {
      // A printer that cannot measure now prints; the measurement stays due for the next time.
      if (!(error instanceof BedMeasurementRefused)) this.#deps.onError(error);
      return false;
    }
  }

  /**
   * A printer with nothing to print has time for a due measurement whenever it is ready (bed level
   * 6.2), unless a block forbids measurements; it measures at the temperature without a plate.
   */
  async #measureIdle(printerId: string, input: DecideInput): Promise<void> {
    const measure = this.#deps.measure;
    const printer = input.printers.find((one) => one.id === printerId);
    const need = printer?.measurement ?? null;
    if (measure === undefined || printer === undefined || need === null) return;
    if (!need.due && !need.forced) return;
    if (printer.block !== null && !printer.block.measurementsAllowed) return;
    try {
      await measure.startAutomatic(printerId, { forced: need.forced, plateBedC: null });
    } catch (error) {
      if (!(error instanceof BedMeasurementRefused)) this.#deps.onError(error);
    }
  }

  async #write(
    decision: ActedDecision,
    input: DecideInput,
    at: Date,
    schedulerId: string,
  ): Promise<void> {
    const printer = input.printers.find((one) => one.id === decision.printerId);
    const location = printer === undefined ? undefined : input.locations.get(printer.locationId);
    const { sentence, outcome, outcomeReason } = decision;
    // The decision as the API answers it, names included, so a screen can say it in its language.
    const reasons = decisionOut(decision, input);
    const start = decision.kind === 'start' ? decision : null;
    try {
      await this.#deps.log.add({
        at,
        scheduler: schedulerId,
        acted: true,
        printerId: decision.printerId,
        printerName: input.printerNames.get(decision.printerId) ?? decision.printerId,
        kind: decision.kind,
        queueId: start?.queueId ?? null,
        rowId: start?.rowId ?? null,
        plateId: start?.plateId ?? null,
        versionId: start?.versionId ?? null,
        sentence,
        reasons,
        input: {
          now: input.now,
          printer:
            printer === undefined
              ? null
              : {
                  profileId: printer.profileId,
                  tags: printer.tags,
                  spool: printer.spool,
                  startS: printer.startS,
                  coolingS: printer.coolingS,
                  queueIds: printer.queueIds,
                  block: printer.block,
                },
          location:
            location === undefined
              ? null
              : {
                  presenceEnd: location.presenceEnd,
                  toleranceS: location.toleranceS,
                  visits: location.visits,
                },
        },
        outcome,
        outcomeReason,
      });
    } catch (error) {
      this.#deps.onError(error);
    }
  }
}

/**
 * Whether the queue row a person started a file for still takes the plate the printer prints
 * (repeated G-code design 5.4). The printer, its filament and the plate were that person's choice.
 */
function rowTakes({ input, auto }: PlayerSnapshot, pass: EndingPass): boolean {
  if (pass.rowId === null) return false;
  const printer = auto.find((one) => one.id === pass.printerId);
  const plate = [...input.plates.values()].find((one) => one.versionId === pass.versionId);
  for (const queue of input.queues.values()) {
    const row = queue.rows.find((one) => one.id === pass.rowId);
    if (row === undefined || printer === undefined || plate === undefined) continue;
    const refusal = plateRefusal(queue, row, plate.id, printer, input);
    return refusal === null || ['no_fit', 'colour', 'filament'].includes(refusal);
  }
  // A row of a queue the printer does not walk: the tracker counts the passes until it has enough.
  return true;
}

/**
 * What makes the player look again (spec 7.1): a printer in auto turning ready, a change of presence,
 * settings or queues, a print block, the switch, and a pass about to end of a file that repeats its
 * plate (repeated G-code design 5.4). A printer that others may wait for (7.3a) and
 * that will not choose at its location any more, such as one put in repair, ends their wait. The
 * minute timer of `start` covers time alone.
 * A printer that heats for its own preparation of a print counts as ready here without a look at its
 * runs: the player reads them when it runs.
 */
export function followPlayerTriggers(
  runtime: Pick<PlayerRuntime, 'run'>,
  deps: PreparationHeatDeps & {
    hooks: Pick<FarmHooks, 'printerUpdated' | 'printerRemoved'>;
    schedulerInputs: Pick<SchedulerInputs, 'onChange'>;
    blocks: Pick<PrintBlocks, 'schedule'>;
    schedulerMode: Pick<SchedulerModeSwitch, 'onChange'>;
    loops?: Pick<RunTracker, 'ending'>;
  },
): void {
  const ready = new Set<string>();
  /** The run of the pass each printer was last looked at for, as it was about to end. */
  const ending = new Map<string, string>();
  /** The location of each printer whose clear the others there may wait for. */
  const awaited = new Map<string, string>();
  deps.hooks.printerUpdated.tapPromise('player', async (view) => {
    const preparing = screenPreparationHeat(deps, view, false) || waitHeat(deps, view, false);
    const state = stateOf(view, deps.clock.now(), null, preparing);
    const now = view.mode === 'auto' && state.kind === 'ready';
    const before = awaited.get(view.id);
    if (choosesOnceCleared(view, state)) awaited.set(view.id, view.location.id);
    else awaited.delete(view.id);
    const left = before !== undefined && before !== awaited.get(view.id);
    const pass = deps.loops?.ending(view.id) ?? null;
    if (pass !== null && ending.get(view.id) !== pass.runId) {
      ending.set(view.id, pass.runId);
      if (pass.auto || pass.forRow) void runtime.run();
    }
    if (now && !ready.has(view.id)) {
      ready.add(view.id);
      void runtime.run();
    } else {
      if (!now) ready.delete(view.id);
      if (left) void runtime.run();
    }
  });
  deps.hooks.printerRemoved.tapPromise('player', async ({ id }) => {
    ready.delete(id);
    ending.delete(id);
    if (awaited.delete(id)) void runtime.run();
  });
  deps.schedulerInputs.onChange(() => void runtime.run());
  deps.blocks.schedule.onChange(() => void runtime.run());
  deps.schedulerMode.onChange(() => void runtime.run());
}

/**
 * What a request hands a scheduler, for keeping the open request while nothing it asks changed:
 * the printers with their queues, and what those queues' rows still need.
 */
function requestKey(printers: AskedPrinter[], input: DecideInput): string {
  const queueIds = [...new Set(printers.flatMap((printer) => printer.queueIds))];
  return JSON.stringify([
    printers,
    queueIds.map((id) =>
      (input.queues.get(id)?.rows ?? []).map((row) => [row.id, row.done, row.progress]),
    ),
  ]);
}
