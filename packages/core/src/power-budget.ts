import type { Clock } from './clock.ts';
import type { PrinterSnapshot } from './printer.ts';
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
  /** Gives the units back; the job calls it once the print is confirmed running (spec 4.4.2). */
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
    /** The conservative pre-heat time; a hold outside the scheduler ends after twice this at the latest. */
    preheatS: number;
  } | null;
  /** Called when units of a source become free, so the loop can replan (spec 3.1 `power_freed`). */
  onFreed: (sourceId: string) => void;
}

/** A bed draws "full power" from this share of its maximum. */
const FULL_DRAW = 0.5;
/** How long the draw must stay below `FULL_DRAW` before a hold ends; an `M140 S0` dip is shorter. */
const SUSTAINED_DROP_MS = 60_000;
/** A heater counts as warming up while it is more than this far below its target. */
const HEATING_MARGIN_C = 2;

/** A bed heating outside the scheduler (spec 4.4.3). */
interface OutsideHold {
  sourceId: string;
  cost: number;
  since: number;
  /** When the draw fell below full; null while it is full. */
  lowSince: number | null;
}

/**
 * Whether the printer's beds draw full power: every bed that reports its duty cycle above half,
 * or, without readings, a bed more than two degrees below a target that is set (C1).
 */
export function drawsFullPower(snapshot: PrinterSnapshot): boolean {
  const beds = snapshot.heaters.filter((heater) => heater.kind === 'bed');
  if (snapshot.connection !== 'online' || beds.length === 0) return false;
  if (beds.every((bed) => bed.power !== null)) {
    return beds.some((bed) => (bed.power ?? 0) >= FULL_DRAW && bed.target > 0);
  }
  return beds.some((bed) => bed.target > 0 && bed.temperature < bed.target - HEATING_MARGIN_C);
}

/** A printer's power source is not among the farm's sources: deleted, or moved away. */
export class PowerSourceMissingError extends Error {
  constructor(printerId: string, sourceId: string) {
    super(`Power source ${sourceId} of printer ${printerId} does not exist`);
    this.name = 'PowerSourceMissingError';
  }
}

/**
 * The power budget (spec 4.4, scheduler spec 7): which units of each source are held now. A bed that
 * heats outside the scheduler holds its printer's cost until its draw has stayed below half for a
 * minute, or for twice the pre-heat time at the latest; the farm's own heat-ups hold theirs from a
 * claim until its job releases it. `tryClaim` refuses a claim the live holds leave no room for, so
 * a manual print that took the slot since the plan was made delays the farm's start (C1).
 */
export class PowerBudget implements PowerGate {
  readonly #deps: PowerBudgetDeps;
  readonly #outside = new Map<string, OutsideHold>();
  /** Printers whose hold ran out by the fallback while the bed still heats; none starts again yet. */
  readonly #spent = new Set<string>();
  readonly #claims = new Map<string, PowerClaim>();
  readonly #waiters = new Set<() => void>();

  constructor(deps: PowerBudgetDeps) {
    this.#deps = deps;
  }

  /** Reads a printer's heaters: starts, keeps or ends the hold of a bed heating outside the scheduler. */
  observe(printerId: string, snapshot: PrinterSnapshot): void {
    const now = this.#deps.clock.now().getTime();
    this.#expire(now);
    const printer = this.#deps.printer(printerId);
    if (printer?.power == null || this.#claims.has(printerId)) return;
    const full = drawsFullPower(snapshot);
    if (!full) this.#spent.delete(printerId);
    const hold = this.#outside.get(printerId);
    if (hold === undefined) {
      if (full && !this.#spent.has(printerId)) {
        this.#outside.set(printerId, {
          sourceId: printer.power.sourceId,
          cost: printer.power.cost,
          since: now,
          lowSince: null,
        });
      }
      return;
    }
    if (full) hold.lowSince = null;
    else hold.lowSince ??= now;
    this.#expire(now);
  }

  /** Ends the outside holds whose draw stayed low for a minute or that ran past their fallback. */
  #expire(now: number): void {
    for (const [printerId, hold] of this.#outside) {
      const preheatS = this.#deps.printer(printerId)?.preheatS ?? 0;
      const dropped = hold.lowSince !== null && now - hold.lowSince >= SUSTAINED_DROP_MS;
      const ranOut = now - hold.since >= 2 * preheatS * 1000;
      if (!dropped && !ranOut) continue;
      this.#outside.delete(printerId);
      if (ranOut && !dropped) this.#spent.add(printerId);
      this.#freed(hold.sourceId);
    }
  }

  /** Units held on a source now, by outside holds and claims. */
  #load(sourceId: string): number {
    let load = 0;
    for (const hold of this.#outside.values()) if (hold.sourceId === sourceId) load += hold.cost;
    for (const claim of this.#claims.values()) if (claim.sourceId === sourceId) load += claim.cost;
    return load;
  }

  /** Whether the printer's cost fits now; claims nothing. */
  fits(printerId: string, now: Date): boolean {
    this.#expire(now.getTime());
    return this.#claims.has(printerId) || this.#room(printerId);
  }

  #room(printerId: string): boolean {
    const power = this.#deps.printer(printerId)?.power ?? null;
    if (power === null) return true;
    const source = this.#deps.sources().find((candidate) => candidate.id === power.sourceId);
    // A bed of this printer already heating outside the scheduler holds its units already.
    const own = this.#outside.get(printerId)?.cost ?? 0;
    return source !== undefined && this.#load(power.sourceId) - own + power.cost <= source.capacity;
  }

  /**
   * Claims the printer's cost now, or null when the live holds leave no room. A printer without a
   * source always gets a claim, which holds nothing; a printer that holds a claim gets it back.
   */
  tryClaim(printerId: string, purpose: PowerPurpose, now: Date): PowerClaim | null {
    this.#expire(now.getTime());
    const held = this.#claims.get(printerId);
    if (held !== undefined) return held;
    const printer = this.#deps.printer(printerId);
    const power = printer?.power ?? null;
    if (!this.#room(printerId)) return null;
    if (power !== null) this.#outside.delete(printerId);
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
   * The holds a decision run plans around (scheduler spec 7.2): outside holds and claims, each to
   * the end of its pre-heat time, or a minute from now when that has passed.
   */
  holds(now: Date): PowerHold[] {
    this.#expire(now.getTime());
    const result: PowerHold[] = [];
    const until = (printerId: string, from: number) =>
      new Date(
        Math.max(
          from + (this.#deps.printer(printerId)?.preheatS ?? 0) * 1000,
          now.getTime() + 60_000,
        ),
      );
    for (const [printerId, hold] of this.#outside) {
      result.push({
        sourceId: hold.sourceId,
        cost: hold.cost,
        from: new Date(hold.since),
        to: until(printerId, hold.since),
      });
    }
    for (const claim of this.#claims.values()) {
      if (claim.sourceId === null) continue;
      result.push({
        sourceId: claim.sourceId,
        cost: claim.cost,
        from: claim.from,
        to: until(claim.printerId, claim.from.getTime()),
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
