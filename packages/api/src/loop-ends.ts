import type { DecideInput, FarmRuntime, Forecast } from '@plastic-barrel/core';
import type { PlayerRun } from './player-runtime.ts';
import type { LoopUnderWay } from './run-loops.ts';
import type { RunTracker } from './run-tracker.ts';

export interface LoopEndsDeps {
  farm: Pick<FarmRuntime, 'views'>;
  loops: Pick<RunTracker, 'loopUnderWay' | 'notePassesPlanned'>;
  /** The forecast of a location, the one its time bars draw; null for a location that is gone. */
  forecast(
    snapshot: NonNullable<PlayerRun['snapshot']>,
    locationId: string,
  ): Promise<Forecast | null>;
  onError(error: unknown): void;
}

/**
 * Tells the farm how many passes each file that repeats its plate will print (repeated G-code design
 * 5.6), after every decision run: for a file the scheduler started, as many as the forecast plays;
 * for one a person started for a queue row, as many as the row still needs. The forecast is asked for
 * only at a location with a file of the first kind.
 */
export class LoopEnds {
  readonly #deps: LoopEndsDeps;
  #running: Promise<void> | null = null;
  #next: Pick<PlayerRun, 'snapshot'> | null = null;

  constructor(deps: LoopEndsDeps) {
    this.#deps = deps;
  }

  /** Looks at the loops after a decision run; runs that come meanwhile are looked at once, after. */
  after(run: Pick<PlayerRun, 'snapshot'>): void {
    this.#next = run;
    this.#running ??= this.#drain().finally(() => {
      this.#running = null;
    });
  }

  /** Waits for the look under way, if any. */
  async idle(): Promise<void> {
    while (this.#running !== null) await this.#running;
  }

  async #drain(): Promise<void> {
    while (this.#next !== null) {
      const run = this.#next;
      this.#next = null;
      try {
        await this.#look(run);
      } catch (error) {
        this.#deps.onError(error);
      }
    }
  }

  async #look({ snapshot }: Pick<PlayerRun, 'snapshot'>): Promise<void> {
    const { farm, loops, forecast } = this.#deps;
    const played = new Map<string, Forecast | null>();
    for (const view of farm.views()) {
      const loop = loops.loopUnderWay(view.id);
      if (loop === null || loop.passesLeft === 0) continue;
      if (!loop.auto) {
        if (loop.rowId === null || snapshot === null) continue;
        loops.notePassesPlanned(view.id, loop.id, passesForRow(loop, loop.rowId, snapshot.input));
        continue;
      }
      // With auto starts off the file ends with this pass.
      let after = 0;
      if (snapshot !== null) {
        const locationId = view.location.id;
        if (!played.has(locationId)) played.set(locationId, await forecast(snapshot, locationId));
        // The run may have seen an earlier pass, whose followers count from the one under way.
        after = (played.get(locationId)?.starts ?? []).filter(
          (start) => start.loop?.id === loop.id && start.loop.pass > loop.pass,
        ).length;
      }
      loops.notePassesPlanned(view.id, loop.id, loop.pass + after);
    }
  }
}

/** The passes a file takes in all to give its row what it still needs; null when nothing says. */
function passesForRow(loop: LoopUnderWay, rowId: string, input: DecideInput): number | null {
  const whole = loop.passesLeft === null ? null : loop.pass + loop.passesLeft;
  const row = [...input.queues.values()]
    .flatMap((queue) => queue.rows)
    .find((one) => one.id === rowId);
  const yields = input.plates.get(loop.plateId)?.yields ?? {};
  if (row === undefined) return whole;
  const needs = Object.entries(row.progress).map(([partId, { left }]) =>
    Math.ceil(Math.max(0, left) / (yields[partId] ?? Number.POSITIVE_INFINITY)),
  );
  return Math.min(whole ?? Number.POSITIVE_INFINITY, loop.pass + Math.max(0, ...needs));
}
