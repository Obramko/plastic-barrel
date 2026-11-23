import type { Clock } from '../clock.ts';
import {
  blockAllowsMeasurement,
  blockedStretches,
  blocksOn,
  boundaries,
  type PrinterChain,
  preheatAllowedAt,
  stretchAt,
} from './blocks.ts';
import type { BlockedStretch, PrintBlock } from './model.ts';

/** How far ahead the schedule looks for stretches and boundaries. */
const HORIZON_MS = 8 * 86_400_000;
/** The timer never waits longer than the slow tick, so a jump of the server clock only shifts it (H14). */
const MAX_TIMER_MS = 5 * 60_000;

export interface BlockScheduleDeps {
  clock: Clock;
  /** The blocks as stored; lifted ones are ignored. */
  blocks: () => PrintBlock[];
  /** Where each printer stands. */
  chains: () => PrinterChain[];
  /** Each location's time zone by id, and the farm's. */
  zones: () => { byLocation: Record<string, string>; farm: string };
  /** How far before a block a timed piece of work must end: `share` of its duration, at least `minS`. */
  blockMargin: () => { share: number; minS: number };
}

/** What blocks allow a printer at one moment. */
export interface BlocksAt {
  measurementsAllowed: boolean;
  preheatAllowed: boolean;
  /** The blocks in force on the printer, with when their stretch ends (null: until lifted). */
  blocking: Array<{ id: string; note: string; endsAt: Date | null }>;
}

/**
 * The print blocks as the running farm sees them (scheduler spec 5): what each printer may do now,
 * and a signal when that changes. Listeners hear a printer's id when one of its stretches begins
 * or ends or its pre-heat opens, and null after `refresh` (a block set, changed or lifted), when
 * every printer may be affected. The scheduler loop and the bed level runner cancel work on it;
 * the bed plan calls it `PrintBlocks`.
 */
export class BlockSchedule {
  readonly #deps: BlockScheduleDeps;
  readonly #listeners = new Set<(printerId: string | null) => void>();
  /** The last time `tick` looked for boundaries. */
  #checkedAt: number;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #running = false;

  constructor(deps: BlockScheduleDeps) {
    this.#deps = deps;
    this.#checkedAt = deps.clock.now().getTime();
  }

  #chain(printerId: string): PrinterChain | null {
    return this.#deps.chains().find((chain) => chain.printerId === printerId) ?? null;
  }

  /** The printer's blocked stretches that reach into `from`..`to`; none for an unknown printer. */
  stretches(printerId: string, from: Date, to: Date): BlockedStretch[] {
    const blocks = this.#deps.blocks();
    if (blocks.length === 0) return [];
    const chain = this.#chain(printerId);
    if (chain === null) return [];
    return this.#stretchesOf(chain, blocks, this.#deps.zones(), from, to);
  }

  /** The blocked stretches that reach into `from`..`to` by printer; those without one are left out. */
  stretchesByPrinter(from: Date, to: Date): Map<string, BlockedStretch[]> {
    const byPrinter = new Map<string, BlockedStretch[]>();
    const blocks = this.#deps.blocks();
    if (blocks.length === 0) return byPrinter;
    const zones = this.#deps.zones();
    // Printers under the same blocks in the same zone share their stretches, and expanding a weekly
    // block is the costly part.
    const shared = new Map<string, BlockedStretch[]>();
    for (const chain of this.#deps.chains()) {
      const zone = zones.byLocation[chain.locationId] ?? zones.farm;
      const key = `${zone} ${blocksOn(chain, blocks)
        .map((block) => block.id)
        .join()}`;
      const stretches = shared.get(key) ?? this.#stretchesOf(chain, blocks, zones, from, to);
      shared.set(key, stretches);
      if (stretches.length > 0) byPrinter.set(chain.printerId, stretches);
    }
    return byPrinter;
  }

  #stretchesOf(
    chain: PrinterChain,
    blocks: PrintBlock[],
    zones: ReturnType<BlockScheduleDeps['zones']>,
    from: Date,
    to: Date,
  ): BlockedStretch[] {
    return blockedStretches(
      chain,
      blocks,
      { location: zones.byLocation[chain.locationId] ?? zones.farm, farm: zones.farm },
      from,
      to,
    );
  }

  /** What the blocks allow the printer at `at`. */
  at(printerId: string, at: Date): BlocksAt {
    const stretches = this.stretches(printerId, at, new Date(at.getTime() + HORIZON_MS));
    const stretch = stretchAt(stretches, at);
    return {
      measurementsAllowed: blockAllowsMeasurement(stretches, at),
      preheatAllowed: preheatAllowedAt(stretches, at),
      blocking:
        stretch === null
          ? []
          : stretch.blockIds.map((id, index) => ({
              id,
              note: stretch.notes[index] ?? '',
              endsAt: stretch.to,
            })),
    };
  }

  /**
   * Whether a bed measurement from `from` to `to` fits (bed level 13.6): no stretch that forbids
   * measurements reaches into it, nor into the block margin after it, the larger of `share` of the
   * measurement's length and `minS`.
   */
  measurementFits(printerId: string, from: Date, to: Date): boolean {
    const { share, minS } = this.#deps.blockMargin();
    const lengthMs = to.getTime() - from.getTime();
    const end = to.getTime() + Math.max(share * lengthMs, minS * 1000);
    return this.stretches(printerId, from, new Date(end)).every(
      (stretch) =>
        stretch.policy.measurementsAllowed ||
        stretch.from.getTime() >= end ||
        (stretch.to !== null && stretch.to.getTime() <= from.getTime()),
    );
  }

  /**
   * Whether a print from `from` to `to` respects the printer's blocks (scheduler spec 5.5), as the
   * engine plans it: no stretch is in force at `from`, and a stretch that begins during the print
   * leaves it its overrun less the margin, the larger of `share` of the print's length and `minS`.
   * A dispatch job asks this right before it sends the print (C2).
   */
  printFits(printerId: string, from: Date, to: Date): boolean {
    const { share, minS } = this.#deps.blockMargin();
    const lengthMs = to.getTime() - from.getTime();
    const marginMs = Math.max(share * lengthMs, minS * 1000);
    const stretches = this.stretches(printerId, from, to);
    if (stretchAt(stretches, from) !== null) return false;
    return stretches.every(
      (stretch) =>
        stretch.from.getTime() < from.getTime() ||
        stretch.from.getTime() >= to.getTime() ||
        to.getTime() + marginMs <= stretch.from.getTime() + stretch.policy.overrunMin * 60_000,
    );
  }

  /** The first boundary of any printer after `after`, for the loop's timer (C2); null for none. */
  nextBoundary(after: Date): Date | null {
    const to = new Date(after.getTime() + HORIZON_MS);
    let next: number | null = null;
    for (const chain of this.#deps.chains()) {
      for (const boundary of boundaries(this.stretches(chain.printerId, after, to), after, to)) {
        const time = boundary.getTime();
        if (time > after.getTime() && (next === null || time < next)) next = time;
      }
    }
    return next === null ? null : new Date(next);
  }

  /** Calls `listener` on every change; returns a function that stops it. */
  onChange(listener: (printerId: string | null) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Tells every listener that the blocks changed: one was set, changed or lifted. */
  refresh(): void {
    this.#emit(null);
    this.#schedule();
  }

  /**
   * Tells the listeners about every printer with a boundary between the last check and now. The
   * timer calls it; a test calls it after moving a fake clock.
   */
  tick(): void {
    const from = this.#checkedAt;
    const now = this.#deps.clock.now().getTime();
    this.#checkedAt = now;
    if (now <= from) return;
    for (const chain of this.#deps.chains()) {
      // A stretch that began before the last check can still end or open pre-heat after it, and one
      // that begins exactly now must be in the range.
      const stretches = this.stretches(
        chain.printerId,
        new Date(from - HORIZON_MS),
        new Date(now + HORIZON_MS),
      );
      const crossed = boundaries(stretches, new Date(from), new Date(now)).some(
        (boundary) => boundary.getTime() > from,
      );
      if (crossed) this.#emit(chain.printerId);
    }
  }

  /** Starts the timer that calls `tick` at each boundary, and at least every five minutes. */
  start(): void {
    this.#checkedAt = this.#deps.clock.now().getTime();
    this.#running = true;
    this.#schedule();
  }

  stop(): void {
    this.#running = false;
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
  }

  /** Sets the timer for the next boundary, at most five minutes ahead, while started. */
  #schedule(): void {
    if (!this.#running) return;
    if (this.#timer !== null) clearTimeout(this.#timer);
    const now = this.#deps.clock.now();
    const next = this.nextBoundary(now);
    const wait =
      next === null ? MAX_TIMER_MS : Math.min(next.getTime() - now.getTime(), MAX_TIMER_MS);
    this.#timer = setTimeout(
      () => {
        this.tick();
        this.#schedule();
      },
      Math.max(wait, 0),
    );
  }

  #emit(printerId: string | null): void {
    for (const listener of this.#listeners) listener(printerId);
  }
}
