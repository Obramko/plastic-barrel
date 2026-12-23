import {
  type Clock,
  type PrinterDensityOf,
  type RunoutCheck,
  runoutErrorG,
  type SpoolmanFilament,
  type SpoolmanStockSpool,
  type SpoolWeightRecord,
  sawUsed,
  setByHand,
  spoolLeft,
} from '@plastic-barrel/core';
import type { PrinterLogEventEntry } from '@plastic-barrel/db';
import { type SpoolWeights, sameSpool } from './spool-weights.ts';

/** How often the farm looks for spools to settle. */
const LOOK_MS = 20_000;
/** How long after it was due a spool is still tried. */
const GIVE_UP_MS = 24 * 60 * 60_000;
/** A smaller difference is not worth a write. */
const WRITE_MIN_G = 1;
/** Less than this left is nothing left. */
const NOTHING_G = 0.005;
/** Two weights this close are one. */
const SAME_G = 0.05;

export interface SpoolSettlingDeps {
  weights: Pick<SpoolWeights, 'due' | 'update'>;
  history: { isLoaded(spoolId: string): Promise<boolean> };
  /** The farm's Spoolman as it is, without the corrections. */
  spoolman: {
    filaments(): Promise<SpoolmanFilament[] | null>;
    /** The spool as Spoolman has it now; throws when Spoolman cannot be read. */
    spool(spoolId: string): Promise<SpoolmanStockSpool & { archived: boolean }>;
    setSpoolUsed(spoolId: string, usedG: number): Promise<SpoolmanStockSpool>;
    archiveSpool(spoolId: string): Promise<void>;
  };
  densities: { densityOf(): Promise<PrinterDensityOf | null> };
  runoutChecks: () => Promise<RunoutCheck[]>;
  /** The farm settings `spoolAutoArchive` and `spoolWeightWrite` now. */
  settings: () => Promise<{ archive: boolean; write: boolean }>;
  /** Writes an entry in the log of the printer the spool left. */
  record: (printerId: string, event: PrinterLogEventEntry, at: Date) => Promise<void>;
  clock: Clock;
  warn: (message: string, error: unknown) => void;
}

/**
 * Settles in Spoolman each spool that left a printer, a minute later, when Moonraker has reported the
 * last of its use (corrected grams design): an empty one is archived while `spoolAutoArchive` is on
 * (spec 4.5.15), any other one gets the weight really used while `spoolWeightWrite` is on. What is due
 * is stored, so neither a restart nor a Spoolman that is down loses it.
 */
export class SpoolSettling {
  readonly #deps: SpoolSettlingDeps;
  /** The spools whose failure was logged already; the next tries are silent. */
  readonly #failed = new Set<string>();
  #timer: ReturnType<typeof setInterval> | null = null;
  #running: Promise<void> | null = null;

  constructor(deps: SpoolSettlingDeps) {
    this.#deps = deps;
  }

  start(): void {
    this.#timer = setInterval(() => void this.settleDue(), LOOK_MS);
  }

  async stop(): Promise<void> {
    if (this.#timer !== null) clearInterval(this.#timer);
    this.#timer = null;
    await this.#running;
  }

  /** Settles every spool that is due; a round under way is not started twice. It never throws. */
  settleDue(): Promise<void> {
    this.#running ??= this.#round().finally(() => {
      this.#running = null;
    });
    return this.#running;
  }

  async #round(): Promise<void> {
    const { weights, clock, warn } = this.#deps;
    let due: SpoolWeightRecord[];
    try {
      due = await weights.due(clock.now());
    } catch (error) {
      warn('Could not read the spools to settle in Spoolman', error);
      return;
    }
    for (const record of due) {
      const { spoolId } = record;
      try {
        if (await this.#settle(record)) {
          this.#failed.delete(spoolId);
          continue;
        }
      } catch (error) {
        if (!this.#failed.has(spoolId))
          warn(`Could not settle spool ${spoolId} in Spoolman`, error);
        this.#failed.add(spoolId);
      }
      await this.#giveUpLate(record);
    }
  }

  /** Settles one spool; false when it has to wait for the next round. */
  async #settle(due: SpoolWeightRecord): Promise<boolean> {
    const { weights, history, spoolman, densities, clock } = this.#deps;
    const { spoolId } = due;
    // On a printer again: a write under way is found, or not, when the use after it is seen.
    if (await history.isLoaded(spoolId)) return this.#done(due, { keepWrite: true });
    const spool = await spoolman.spool(spoolId);
    if (spool.archived || !sameSpool(due, spool)) return this.#done(due);
    const { archive, write } = await this.#deps.settings();
    const densityOf = await densities.densityOf();

    // A write was under way: Spoolman has heard of the last use before it, so a rise is a person's.
    const record = await weights.update(spoolId, (r) =>
      sawUsed(r, spool.usedG, { mayUse: r.write === null ? 'any' : 'none', at: clock.now() }),
    );
    if (record === null) return true;
    if (due.write !== null && Math.abs(spool.usedG - due.write.toG) < SAME_G) {
      await this.#done(due);
      await this.#logCorrected(record, spool, due.write);
      return true;
    }

    const { realG } = spoolLeft(record, spoolFor(spool), densityOf);
    if (realG === null) return false;
    const wholeG = spool.wholeG ?? null;
    const restG = wholeG === null ? spool.remainingG : wholeG - realG;
    if (archive && restG !== null && (await this.#isEmpty(record, spool, restG, wholeG))) {
      await spoolman.archiveSpool(spoolId);
      await this.#done(due);
      await this.#log(record, { condition: 'spool_archived', subject: spoolId });
      return true;
    }

    // Without the whole weight the farm shows Spoolman's number, so it has nothing better to write.
    const toG = record.write?.toG ?? Math.round(realG * 100) / 100;
    if (!write || wholeG === null || Math.abs(toG - spool.usedG) < WRITE_MIN_G) {
      return this.#done(due);
    }
    const change = { fromG: spool.usedG, toG };
    await weights.update(spoolId, (r) => ({ ...r, write: change }));
    const written = await spoolman.setSpoolUsed(spoolId, toG);
    await weights.update(spoolId, (r) =>
      // A read of the list may have found the write first, or the spool may be on a printer again.
      r.write === null || r.write.toG !== toG ? r : setByHand(r, written.usedG, clock.now()),
    );
    await this.#done(due);
    await this.#logCorrected(record, written, change);
    return true;
  }

  /**
   * Whether the spool may as well be empty: nothing is left, or a runout paused a print on it and what
   * is left is within the measuring error. With more left the farm does not know which spool ran out.
   */
  async #isEmpty(
    record: SpoolWeightRecord,
    spool: SpoolmanStockSpool,
    restG: number,
    wholeG: number | null,
  ): Promise<boolean> {
    if (restG < NOTHING_G) return true;
    if (record.runoutAt === null || wholeG === null) return false;
    const { runoutChecks, spoolman } = this.#deps;
    const { filamentId } = spool;
    const filament = (await spoolman.filaments())?.find(({ id }) => id === filamentId);
    const kind = { filamentId, material: filament?.material ?? '' };
    return restG <= runoutErrorG(await runoutChecks(), kind, wholeG);
  }

  /** The spool is settled, unless it was loaded and taken off again meanwhile. */
  async #done(due: SpoolWeightRecord, { keepWrite = false } = {}): Promise<true> {
    await this.#deps.weights.update(due.spoolId, (r) =>
      r.dueAt === null || r.dueAt.getTime() !== due.dueAt?.getTime()
        ? r
        : { ...r, dueAt: null, write: keepWrite ? r.write : null },
    );
    return true;
  }

  /** Stops trying a spool a day after it was due, such as one that Spoolman no longer has. */
  async #giveUpLate(due: SpoolWeightRecord): Promise<void> {
    const { clock, weights, warn } = this.#deps;
    if (due.dueAt === null || clock.now().getTime() - due.dueAt.getTime() < GIVE_UP_MS) return;
    try {
      // The write stays: should Spoolman have it after all, the farm still knows it for its own.
      await weights.update(due.spoolId, (r) => ({ ...r, dueAt: null }));
      this.#failed.delete(due.spoolId);
    } catch (error) {
      warn(`Could not give up settling spool ${due.spoolId}`, error);
    }
  }

  #logCorrected(
    record: SpoolWeightRecord,
    spool: SpoolmanStockSpool,
    change: { fromG: number; toG: number },
  ): Promise<void> {
    const left = (usedG: number) => Math.max(0, Math.round((spool.wholeG ?? 0) - usedG));
    return this.#log(record, {
      condition: 'spool_corrected',
      subject: record.spoolId,
      message: String(left(change.fromG)),
      value: left(change.toG),
    });
  }

  /** What was done in Spoolman stays done when the log cannot be written. */
  async #log(record: SpoolWeightRecord, event: PrinterLogEventEntry): Promise<void> {
    if (record.printerId === null) return;
    try {
      await this.#deps.record(record.printerId, event, this.#deps.clock.now());
    } catch (error) {
      this.#deps.warn(`Could not log what was done with spool ${record.spoolId}`, error);
    }
  }
}

const spoolFor = ({ filamentId, remainingG, wholeG = null }: SpoolmanStockSpool) => ({
  filamentId,
  remainingG,
  wholeG,
});
