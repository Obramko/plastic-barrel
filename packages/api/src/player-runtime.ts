import type {
  Clock,
  ConfirmReason,
  DecideInput,
  Decision,
  FarmHooks,
  FarmScheduler,
  SchedulerModeSetting,
  StartDecision,
} from '@plastic-barrel/core';
import type { PlayerDecisionOutcome, PlayerDecisionRepository } from '@plastic-barrel/db';
import type { CheckResult } from './player-check.ts';
import type { PlayerSnapshot, SnapshotOptions } from './player-input.ts';
import type { PrintBlocks } from './print-blocks.ts';
import { StartConflict, type StartRequest } from './print-start.ts';
import { decisionOut } from './scheduler-decisions.ts';
import { type SchedulerInputs, stateOf } from './scheduler-input.ts';
import type { SchedulerModeSwitch } from './scheduler-mode.ts';

/** How often the player looks again: time alone moves plates in and out of the conditions (7.1). */
export const PLAYER_TICK_MS = 60_000;
/** How long the decision log keeps its rows (spec 12.2). */
export const LOG_KEEP_MS = 30 * 86_400_000;
const DAY_MS = 86_400_000;

/** What a person needs to confirm a start that waits (spec 10.4): the spool and the unlinked slots. */
export interface ConfirmDetails {
  loadedSpool: {
    spoolId: string | null;
    filamentId: string | null;
    material: string;
    colour: string;
    colourName: string | null;
  } | null;
  unmappedSlots: Array<{ slot: number; filamentProfileId: string; filamentProfileName: string }>;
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
};

/** The last run of the player. */
export interface PlayerRun {
  at: Date;
  mode: SchedulerModeSetting;
  decisions: ActedDecision[];
  /** The snapshot the run decided on, for the names the answers carry; null when off. */
  input: DecideInput | null;
}

export interface PlayerRuntimeDeps {
  mode(): Promise<SchedulerModeSetting>;
  scheduler: FarmScheduler;
  inputs: { snapshot(options?: SnapshotOptions): Promise<PlayerSnapshot> };
  check(decision: StartDecision): Promise<CheckResult>;
  starts: { start(request: StartRequest): Promise<string> };
  log: Pick<PlayerDecisionRepository, 'add' | 'prune'>;
  /** What a confirmation shows for a start that waits; none without it. */
  details?(decision: StartDecision): Promise<ConfirmDetails>;
  clock: Clock;
  timers: { after(ms: number, fn: () => void): () => void };
  onError(error: unknown): void;
}

/** A start that waits for a person (spec 10.4), until the next run picks something else. */
interface Wait {
  rowId: string;
  plateId: string;
  reasons: ConfirmReason[];
  confirmation: { at: Date; by: string | null } | null;
  details: ConfirmDetails | null;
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
   * A person confirms the start that waits on a printer (spec 10.4); false when nothing waits
   * there. The next run starts it if it still picks the same plate.
   */
  async confirm(printerId: string, by: string | null): Promise<boolean> {
    const wait = this.#waits.get(printerId);
    if (wait === undefined) return false;
    wait.confirmation = { at: this.#deps.clock.now(), by };
    await this.run();
    return true;
  }

  /** What waits for a confirmation on a printer, or null. */
  waiting(printerId: string): { reasons: ConfirmReason[] } | null {
    const wait = this.#waits.get(printerId);
    return wait === undefined || wait.confirmation !== null ? null : { reasons: wait.reasons };
  }

  /**
   * What the scheduler would start on one printer now, as if it were ready (spec 10.2): it asks
   * the same `decide` and starts nothing, whatever the switch says.
   */
  async suggest(printerId: string): Promise<{ decision: Decision | null; input: DecideInput }> {
    const { input } = await this.#deps.inputs.snapshot({ asIfReady: [printerId] });
    const now = {
      ...input,
      printers: input.printers.map((printer) => ({ ...printer, block: null })),
    };
    const decision = this.#deps.scheduler.decide(now).find((one) => one.printerId === printerId);
    return { decision: decision ?? null, input };
  }

  /**
   * What the scheduler would start on each of these printers now, each as if it alone were ready
   * (spec 14.4, "Next" of a free printer): one snapshot, one decision per printer, nothing started.
   */
  async suggestEach(
    printerIds: readonly string[],
  ): Promise<{ decisions: Decision[]; input: DecideInput }> {
    const { input } = await this.#deps.inputs.snapshot({ asIfReady: printerIds });
    const decisions = input.printers.flatMap((printer) =>
      this.#deps.scheduler
        .decide({ ...input, printers: [{ ...printer, block: null }] })
        .filter((one) => one.printerId === printer.id),
    );
    return { decisions, input };
  }

  #schedule(): void {
    if (this.#stopped) return;
    this.#stopTimer = this.#deps.timers.after(PLAYER_TICK_MS, () => {
      this.#schedule();
      void this.run();
    });
  }

  async #once(): Promise<void> {
    const { clock, log } = this.#deps;
    const mode = await this.#deps.mode();
    const at = clock.now();
    if (mode === 'off') {
      this.#waits.clear();
      this.#idle.clear();
      this.#last = { at, mode, decisions: [], input: null };
      this.#told(this.#last);
      return;
    }
    const snapshot = await this.#deps.inputs.snapshot();
    const decisions = this.#deps.scheduler.decide(snapshot.input);
    const acted: ActedDecision[] = [];
    for (const decision of decisions) {
      acted.push(await this.#act(decision, snapshot.input, at));
    }
    // A wait the run no longer picks is dropped (Readings: confirmation).
    for (const printerId of [...this.#waits.keys()]) {
      if (!acted.some((one) => one.printerId === printerId && one.outcome === 'waiting')) {
        this.#waits.delete(printerId);
      }
    }
    this.#last = { at, mode, decisions: acted, input: snapshot.input };
    this.#told(this.#last);
    if (at.getTime() - this.#prunedAt >= DAY_MS) {
      this.#prunedAt = at.getTime();
      await log.prune(new Date(at.getTime() - LOG_KEEP_MS));
    }
  }

  async #act(decision: Decision, input: DecideInput, at: Date): Promise<ActedDecision> {
    if (decision.kind === 'nothing') {
      const acted: ActedDecision = {
        ...decision,
        outcome: 'none',
        outcomeReason: null,
        confirmation: null,
        details: null,
      };
      if (this.#idle.get(decision.printerId) !== decision.sentence) {
        this.#idle.set(decision.printerId, decision.sentence);
        await this.#write(acted, input, at);
      }
      return acted;
    }
    this.#idle.delete(decision.printerId);
    let confirmation: Wait['confirmation'] = null;
    if (decision.awaitsConfirmation.length > 0) {
      const wait = this.#waits.get(decision.printerId);
      const same =
        wait !== undefined && wait.rowId === decision.rowId && wait.plateId === decision.plateId;
      if (!same || wait.confirmation === null) {
        if (!same) {
          this.#waits.set(decision.printerId, {
            rowId: decision.rowId,
            plateId: decision.plateId,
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
        };
        if (!same) await this.#write(acted, input, at);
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
      await this.#write(acted, input, at);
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
      await this.#write(acted, input, at);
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
    await this.#write(acted, input, at);
    return acted;
  }

  async #write(decision: ActedDecision, input: DecideInput, at: Date): Promise<void> {
    const printer = input.printers.find((one) => one.id === decision.printerId);
    const location = printer === undefined ? undefined : input.locations.get(printer.locationId);
    const { sentence, outcome, outcomeReason } = decision;
    // The decision as the API answers it, names included, so a screen can say it in its language.
    const reasons = decisionOut(decision, input);
    const start = decision.kind === 'start' ? decision : null;
    try {
      await this.#deps.log.add({
        at,
        scheduler: this.#deps.scheduler.id,
        acted: true,
        printerId: decision.printerId,
        printerName: printer?.name ?? decision.printerId,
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
 * What makes the player look again (spec 7.1): a printer in auto turning ready, a change of presence,
 * settings or queues, a print block, and the switch. The minute timer of `start` covers time alone.
 */
export function followPlayerTriggers(
  runtime: Pick<PlayerRuntime, 'run'>,
  deps: {
    hooks: Pick<FarmHooks, 'printerUpdated'>;
    clock: Clock;
    schedulerInputs: Pick<SchedulerInputs, 'onChange'>;
    blocks: Pick<PrintBlocks, 'schedule'>;
    schedulerMode: Pick<SchedulerModeSwitch, 'onChange'>;
  },
): void {
  const ready = new Set<string>();
  deps.hooks.printerUpdated.tapPromise('player', async (view) => {
    const now = view.mode === 'auto' && stateOf(view, deps.clock.now()).kind === 'ready';
    if (now && !ready.has(view.id)) {
      ready.add(view.id);
      void runtime.run();
    } else if (!now) {
      ready.delete(view.id);
    }
  });
  deps.schedulerInputs.onChange(() => void runtime.run());
  deps.blocks.schedule.onChange(() => void runtime.run());
  deps.schedulerMode.onChange(() => void runtime.run());
}
