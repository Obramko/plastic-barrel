import type { Clock, FarmHooks, FarmRuntime, JobState, PrinterView } from '@plastic-barrel/core';
import type {
  HeaterAction,
  HeaterActionRepository,
  HeaterEndReason,
  HeaterPurpose,
  HeaterVia,
  PrintRunRepository,
} from '@plastic-barrel/db';

const TAP = 'heat-watch';

/** A bed counts as hot this close to its target, the margin of "warming up" (M2b plan R8). */
export const BED_TOLERANCE_C = 2;
/** A nozzle, or any heater but a bed, counts as hot this close to its target (R24). */
export const NOZZLE_TOLERANCE_C = 3;
/** A rise not reached within this many times the printer's `preheatMin` is given up (R24). */
export const GIVE_UP_PREHEATS = 3;

/** Who gave a command to a heater; the farm's own commands have nobody. */
export interface HeaterActor {
  userId: string | null;
  via: HeaterVia;
}

/** Where a command to heaters is recorded: the dispatcher reports each one it sent. */
export interface HeaterWrites {
  /**
   * Records commands just sent to the printer's heaters, one row per heater. `before` is the
   * printer as the farm saw it before the command, for the target found and the temperature.
   */
  wrote(
    before: PrinterView,
    writes: ReadonlyArray<{ heater: string; targetC: number }>,
    purpose: HeaterPurpose,
    by: HeaterActor | null,
  ): Promise<void>;
  /**
   * Stops following the farm's visit heat of one heater, for `reason`: the farm took it back, or the
   * person replaced the spool and the heat is theirs. A row that already ended stays as it ended.
   */
  settle(printerId: string, heater: string, reason: 'taken_back' | 'spool_replaced'): Promise<void>;
}

export interface HeatWatchDeps {
  farm: FarmRuntime;
  hooks: FarmHooks;
  runs: PrintRunRepository;
  heaterActions: HeaterActionRepository;
  clock: Clock;
  onHookError: (error: unknown, tap: string) => void;
}

interface Followed {
  row: HeaterAction;
  /** Whether a reading has shown the target the command set; an older one may still show the last. */
  seen: boolean;
  /** The job's state at the last reading, so a print that starts or goes on is told; null at first. */
  job: JobState | null;
}

const KINDS = { bed: 'bed', extruder: 'nozzle', other: 'other' } as const;

function away(view: PrinterView): boolean {
  // A printer the farm is still connecting to, as after a restart, has not gone away.
  return view.state === 'offline' && view.snapshot.connection !== 'connecting';
}

/**
 * Records every command to a heater and follows the ones that heat until they end (notifications
 * plan R24): the heater reaches its target, the target changes, a print starts or goes on, the
 * printer goes away, or it takes three times the printer's pre-heat time. A command that does not
 * heat ends as it is sent. After a restart it follows the rows still open.
 */
export class HeatWatch implements HeaterWrites {
  readonly #deps: HeatWatchDeps;
  /** The rows followed, by printer. */
  readonly #followed = new Map<string, Followed[]>();
  #stopped = false;

  constructor(deps: HeatWatchDeps) {
    this.#deps = deps;
  }

  /** Follows the rows left open before a restart, then every snapshot. */
  async start(): Promise<void> {
    const { heaterActions, clock, hooks } = this.#deps;
    for (const row of await heaterActions.open()) {
      // A printer deleted since cannot be followed.
      if (row.printerId === null) await heaterActions.end(row.id, clock.now(), 'offline');
      // The restart took longer than an older reading lasts.
      else this.#follow(row.printerId, { row, seen: true, job: null });
    }
    hooks.printerUpdated.tapPromise(TAP, async (view) => {
      if (this.#stopped) return;
      try {
        await this.#look(view);
      } catch (error) {
        this.#deps.onHookError(error, TAP);
      }
    });
  }

  /** Stops following; the open rows stay open for the next start. */
  stop(): void {
    this.#stopped = true;
    this.#followed.clear();
  }

  async wrote(
    before: PrinterView,
    writes: ReadonlyArray<{ heater: string; targetC: number }>,
    purpose: HeaterPurpose,
    by: HeaterActor | null,
  ): Promise<void> {
    const { heaterActions, runs, clock } = this.#deps;
    const runId = (await runs.open(before.id))?.id ?? null;
    const now = clock.now();
    for (const { heater: id, targetC } of writes) {
      const heater = before.snapshot.heaters.find((reading) => reading.id === id);
      if (heater === undefined) continue;
      // Only a heater that must warm up to the target is followed.
      const rises = targetC > 0 && targetC > heater.temperature;
      const row = await heaterActions.record({
        printerId: before.id,
        printerName: before.name,
        runId,
        heater: id,
        heaterKind: KINDS[heater.kind],
        purpose,
        userId: by?.userId ?? null,
        via: by?.via ?? null,
        foundC: heater.target,
        setC: targetC,
        actualC: heater.temperature,
        setAt: now,
        ...(rises ? {} : { endedAt: now }),
      });
      if (rises && !this.#stopped) {
        // A reading of the new target may have come while the row was written.
        const reading = this.#deps.farm
          .view(before.id)
          ?.snapshot.heaters.find((candidate) => candidate.id === id);
        const seen = reading?.target === targetC;
        this.#follow(before.id, { row, seen, job: before.snapshot.job.state });
      }
    }
  }

  async settle(
    printerId: string,
    heater: string,
    reason: 'taken_back' | 'spool_replaced',
  ): Promise<void> {
    const list = this.#followed.get(printerId) ?? [];
    for (const followed of [...list]) {
      if (followed.row.heater !== heater || followed.row.purpose !== 'visit_prep') continue;
      list.splice(list.indexOf(followed), 1);
      await this.#deps.heaterActions.end(followed.row.id, this.#deps.clock.now(), reason);
    }
    if (list.length === 0) this.#followed.delete(printerId);
  }

  #follow(printerId: string, followed: Followed): void {
    const list = this.#followed.get(printerId) ?? [];
    list.push(followed);
    this.#followed.set(printerId, list);
  }

  async #look(view: PrinterView): Promise<void> {
    const list = this.#followed.get(view.id);
    if (list === undefined) return;
    const { heaterActions, clock, farm } = this.#deps;
    const now = clock.now();
    const preheatMin = farm.printerSettings(view.id)?.preheatMin.value ?? 10;
    for (const followed of [...list]) {
      // Another reading may have ended it meanwhile.
      if (!list.includes(followed)) continue;
      const reached = this.#reached(view, followed);
      const reason = reached ? 'reached' : this.#endOf(view, followed, now, preheatMin);
      followed.job = view.snapshot.job.state;
      if (reason === null) continue;
      list.splice(list.indexOf(followed), 1);
      if (reached) await heaterActions.reached(followed.row.id, now);
      await heaterActions.end(followed.row.id, now, reason);
    }
    if (list.length === 0) this.#followed.delete(view.id);
  }

  /** Whether this reading shows the heater at the command's target, within its tolerance. */
  #reached(view: PrinterView, followed: Followed): boolean {
    const { row } = followed;
    if (away(view)) return false;
    const heater = view.snapshot.heaters.find((reading) => reading.id === row.heater);
    if (heater === undefined) return false;
    if (heater.target === row.setC) followed.seen = true;
    if (!followed.seen || heater.target !== row.setC) return false;
    const tolerance = row.heaterKind === 'bed' ? BED_TOLERANCE_C : NOZZLE_TOLERANCE_C;
    return Math.abs(heater.temperature - row.setC) <= tolerance;
  }

  /** Why the farm stops following the row at this reading, if it does. */
  #endOf(
    view: PrinterView,
    followed: Followed,
    now: Date,
    preheatMin: number,
  ): HeaterEndReason | null {
    const { row } = followed;
    if (away(view)) return 'offline';
    const heater = view.snapshot.heaters.find((reading) => reading.id === row.heater);
    if (followed.seen && heater !== undefined && heater.target !== row.setC) return 'changed';
    const job = view.snapshot.job.state;
    if (job === 'printing' && followed.job !== null && followed.job !== 'printing') {
      return followed.job === 'paused' ? 'resumed' : 'print_started';
    }
    const waitedMs = now.getTime() - row.setAt.getTime();
    if (waitedMs >= GIVE_UP_PREHEATS * preheatMin * 60_000) return 'gave_up';
    return null;
  }
}
