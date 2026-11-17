import type { Clock } from './clock.ts';
import type { PowerHold, PowerSource } from './scheduler/model.ts';

/** What a bed heats for when the farm claims power for it. */
export type PowerPurpose = 'preheat' | 'bed_measurement';

/**
 * Power the farm claimed for one printer (spec 4.4.1): its start cost against its source from the
 * moment of the claim. `sourceId` is null for a printer without a power source, which has no limit.
 */
export interface PowerClaim {
  printerId: string;
  purpose: PowerPurpose;
  sourceId: string | null;
  cost: number;
  from: Date;
  /** Gives the units back; the heat-up calls it once its bed reached the target (spec 4.4.2). */
  release(): void;
  /** Keeps the units for the pre-heat that follows a bed measurement (H20). */
  handOverToPreheat(): void;
}

/**
 * The bed level runner's way to wait for power before it heats a bed (bed plan A17): resolves with
 * a claim once the printer's cost fits, rejects when `signal` aborts.
 */
export interface PowerGate {
  acquire(printerId: string, purpose: PowerPurpose, signal: AbortSignal): Promise<PowerClaim>;
}

export interface PowerBudgetDeps {
  clock: Clock;
  sources: () => PowerSource[];
  /** What the budget needs of one printer; null for an unknown printer. */
  printer: (printerId: string) => {
    power: { sourceId: string; cost: number } | null;
    /** The conservative pre-heat time; a decision run plans a hold to last this long. */
    preheatS: number;
  } | null;
  /** Called when units of a source become free, so the loop can replan (spec 3.1 `power_freed`). */
  onFreed: (sourceId: string) => void;
}

/** A printer's power source is not among the farm's sources: deleted, or moved away. */
export class PowerSourceMissingError extends Error {
  constructor(printerId: string, sourceId: string) {
    super(`Power source ${sourceId} of printer ${printerId} does not exist`);
    this.name = 'PowerSourceMissingError';
  }
}

/**
 * The power budget (spec 4.4, scheduler spec 7): which units of each source are held now. Only the
 * farm's own heat-ups hold units, from a claim until the heat-up releases it once its bed reached the
 * target; a bed the farm did not heat holds nothing, whatever it draws (spec 4.4.3).
 */
export class PowerBudget implements PowerGate {
  readonly #deps: PowerBudgetDeps;
  readonly #claims = new Map<string, PowerClaim>();
  readonly #waiters = new Set<() => void>();

  constructor(deps: PowerBudgetDeps) {
    this.#deps = deps;
  }

  /** Units of a source held now. */
  held(sourceId: string): number {
    let load = 0;
    for (const claim of this.#claims.values()) if (claim.sourceId === sourceId) load += claim.cost;
    return load;
  }

  /** Whether the printer's cost fits now; claims nothing. */
  fits(printerId: string): boolean {
    return this.#claims.has(printerId) || this.#room(printerId);
  }

  #room(printerId: string): boolean {
    const power = this.#deps.printer(printerId)?.power ?? null;
    if (power === null) return true;
    const source = this.#deps.sources().find((candidate) => candidate.id === power.sourceId);
    return source !== undefined && this.held(power.sourceId) + power.cost <= source.capacity;
  }

  /**
   * Claims the printer's cost now, or null when the claims leave no room. A printer without a
   * source always gets a claim, which holds nothing; a printer that holds a claim gets it back.
   */
  tryClaim(printerId: string, purpose: PowerPurpose, now: Date): PowerClaim | null {
    const held = this.#claims.get(printerId);
    if (held !== undefined) return held;
    const printer = this.#deps.printer(printerId);
    const power = printer?.power ?? null;
    if (!this.#room(printerId)) return null;
    const claim: PowerClaim = {
      printerId,
      purpose,
      sourceId: power?.sourceId ?? null,
      cost: power?.cost ?? 0,
      from: now,
      release: () => {
        if (this.#claims.get(printerId) !== claim) return;
        this.#claims.delete(printerId);
        if (claim.sourceId !== null) this.#freed(claim.sourceId);
      },
      handOverToPreheat: () => {
        claim.purpose = 'preheat';
        claim.from = this.#deps.clock.now();
      },
    };
    this.#claims.set(printerId, claim);
    return claim;
  }

  /**
   * Waits until the printer's cost fits, then claims it; rejects with the signal's reason, or with
   * `PowerSourceMissingError` when the printer's source does not exist, so nothing waits forever.
   */
  acquire(printerId: string, purpose: PowerPurpose, signal: AbortSignal): Promise<PowerClaim> {
    return new Promise((resolve, reject) => {
      const attempt = () => {
        if (signal.aborted) {
          this.#waiters.delete(attempt);
          reject(signal.reason);
          return;
        }
        const power = this.#deps.printer(printerId)?.power ?? null;
        if (
          power !== null &&
          !this.#deps.sources().some((source) => source.id === power.sourceId)
        ) {
          this.#waiters.delete(attempt);
          signal.removeEventListener('abort', attempt);
          reject(new PowerSourceMissingError(printerId, power.sourceId));
          return;
        }
        const claim = this.tryClaim(printerId, purpose, this.#deps.clock.now());
        if (claim === null) return;
        this.#waiters.delete(attempt);
        signal.removeEventListener('abort', attempt);
        resolve(claim);
      };
      signal.addEventListener('abort', attempt, { once: true });
      this.#waiters.add(attempt);
      attempt();
    });
  }

  /**
   * The holds a decision run plans around (scheduler spec 7.2): the claims, each to the end of its
   * pre-heat time, or a minute from now when that has passed. `starting` names printers whose start
   * is under way but has not claimed yet, such as one that still sends its file: each holds its
   * pre-heat from now, so a run in that gap does not see the slot as free and hand it to another
   * printer.
   */
  holds(now: Date, starting: Iterable<string> = []): PowerHold[] {
    const result: PowerHold[] = [];
    for (const claim of this.#claims.values()) {
      if (claim.sourceId === null) continue;
      const preheatS = this.#deps.printer(claim.printerId)?.preheatS ?? 0;
      result.push({
        sourceId: claim.sourceId,
        cost: claim.cost,
        from: claim.from,
        to: new Date(Math.max(claim.from.getTime() + preheatS * 1000, now.getTime() + 60_000)),
      });
    }
    for (const printerId of starting) {
      if (this.#claims.has(printerId)) continue;
      const printer = this.#deps.printer(printerId);
      if (printer?.power == null) continue;
      result.push({
        ...printer.power,
        from: now,
        to: new Date(now.getTime() + Math.max(printer.preheatS * 1000, 60_000)),
      });
    }
    return result;
  }

  /** The sources changed (a capacity grew, a source went): every waiter tries again. */
  sourcesChanged(): void {
    for (const waiter of [...this.#waiters]) waiter();
  }

  #freed(sourceId: string): void {
    this.#deps.onFreed(sourceId);
    for (const waiter of [...this.#waiters]) waiter();
  }
}
