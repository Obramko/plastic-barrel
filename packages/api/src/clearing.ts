import {
  type ClearOutcome,
  type ClearSaid,
  type FarmRuntime,
  madeLines,
  type PrinterView,
  partCounts,
  type RepairRecord,
} from '@plastic-barrel/core';
import type { PrintRunRepository, RejectReasonRepository } from '@plastic-barrel/db';
import type { RepeatResult, RepeatSource, Repeats } from './repeat.ts';

/** One plate to clear: the printer, the run waiting on it (the token, M2c R3) and what of its parts. */
export interface ClearRequest {
  printerId: string;
  /** The run the person saw waiting; left out, the plate clears whatever waits on it. */
  runId?: string;
  /** `good` when left out. */
  outcome?: ClearOutcome;
  /** Why the parts were rejected, one of the reasons on the farm's list. */
  rejectReasonId?: string;
  /** With `repair_all_rejected`: who sends the printer to repair, by name, and why. */
  repair?: Pick<RepairRecord, 'name' | 'reasons' | 'note'> & Partial<Pick<RepairRecord, 'via'>>;
}

export interface ClearResult {
  views: PrinterView[];
  /** What each plate cleared with the outcome `repeat` did next (M2c spec 6), in request order. */
  repeats: RepeatResult[];
}

export type ClearProblem =
  | 'printer_not_found'
  | 'stale_clear'
  | 'reject_above_yield'
  | 'reject_reason_not_found';

/** A clear that was refused before anything was cleared. */
export class ClearError extends Error {
  readonly code: ClearProblem;
  readonly status: 400 | 404 | 409;

  constructor(code: ClearProblem, status: 400 | 404 | 409, message: string) {
    super(message);
    this.name = 'ClearError';
    this.code = code;
    this.status = status;
  }
}

export interface PlateClearingDeps {
  farm: FarmRuntime;
  runs: PrintRunRepository;
  rejectReasons: Pick<RejectReasonRepository, 'offers'>;
  repeats: Pick<Repeats, 'afterClear' | 'notStarted'>;
  onHookError: (error: unknown, tap: string) => void;
}

/**
 * Clears plates with an outcome, from any source (M2c spec 4): it checks every request first and
 * refuses them all when one is wrong, then clears the plates; the run tracker settles their runs,
 * giving the outcome to the run the request named. The run waiting on a plate is the printer's
 * newest ended run while it is unsettled, a cancelled or failed one too, which lands nothing.
 * A plate cleared with the outcome `repeat` is printed again once it is cleared and its run settled,
 * so the repeat starts against the farm as it stands then.
 */
export class PlateClearing {
  readonly #deps: PlateClearingDeps;

  constructor(deps: PlateClearingDeps) {
    this.#deps = deps;
  }

  /**
   * Clears the plates of these printers. Refuses, clearing nothing, a printer that does not exist
   * (404 `printer_not_found`), a run that is not the one waiting on its printer (409 `stale_clear`)
   * and more rejects of a part than the waiting run made (400 `reject_above_yield`), and a reason
   * for rejects that is not on the farm's list (400 `reject_reason_not_found`). A printer that
   * is printing or paused refuses with `PlateInUseError`, as the farm does. Once the plates are
   * cleared a repeat that cannot start never undoes it: the result says why (a run with no plate
   * version is `no_version`, an unexpected error `start_failed`). `source` says who asked, which
   * decides whether a repeat that does not start tells a person (see `Repeats`).
   */
  async clear(
    requests: ClearRequest[],
    by: string | null,
    source: RepeatSource = 'web',
  ): Promise<ClearResult> {
    const { farm, runs } = this.#deps;
    const unknown = requests.filter(({ printerId }) => farm.view(printerId) === null);
    if (unknown.length > 0) {
      const ids = unknown.map(({ printerId }) => printerId).join(', ');
      throw new ClearError('printer_not_found', 404, `No such printers: ${ids}`);
    }
    const stale: string[] = [];
    const above: string[] = [];
    for (const request of requests) {
      const name = farm.view(request.printerId)?.name ?? request.printerId;
      const waiting = await runs.waitingRun(request.printerId);
      if (request.runId !== undefined && request.runId !== waiting?.id) stale.push(name);
      const outcome = request.outcome;
      if (typeof outcome !== 'object') continue;
      const made = partCounts(waiting === null ? [] : madeLines(waiting));
      const over = Object.entries(outcome.rejects).some(
        ([partId, count]) => count > (made[partId] ?? 0),
      );
      if (over) above.push(name);
    }
    if (stale.length > 0) {
      throw new ClearError(
        'stale_clear',
        409,
        `The plate changed since it was shown; nothing was cleared: ${stale.join(', ')}.`,
      );
    }
    if (above.length > 0) {
      throw new ClearError(
        'reject_above_yield',
        400,
        `More parts rejected than the plate made; nothing was cleared: ${above.join(', ')}.`,
      );
    }
    for (const { rejectReasonId } of requests) {
      if (rejectReasonId === undefined) continue;
      if (await this.#deps.rejectReasons.offers(rejectReasonId)) continue;
      throw new ClearError(
        'reject_reason_not_found',
        400,
        'That reason is not on the list of reasons; nothing was cleared.',
      );
    }
    const said = new Map<string, ClearSaid>(
      requests.map(({ printerId, runId, outcome = 'good', rejectReasonId, repair }) => [
        printerId,
        {
          outcome,
          ...(runId === undefined ? {} : { runId }),
          ...(rejectReasonId === undefined ? {} : { rejectReasonId }),
          // "Repair, all rejected" always sends the printer to repair, reasons or not.
          ...(outcome === 'repair_all_rejected'
            ? { repair: repair ?? { name: null, reasons: [], note: null } }
            : {}),
        },
      ]),
    );
    const { views, cleared } = await farm.clearPlatesCounted(
      requests.map(({ printerId }) => printerId),
      { userId: by, via: source },
      said,
    );
    // A plate somebody else cleared first (the tile and a service file in one second) is theirs:
    // this request repeats only the plates it cleared itself.
    const mine = new Set(cleared);
    const repeating = requests.filter(
      ({ printerId, outcome }) => outcome === 'repeat' && mine.has(printerId),
    );
    const repeats: RepeatResult[] = [];
    // One at a time: each repeat is allocated after the one before it took its share.
    for (const { printerId } of repeating) {
      try {
        repeats.push(await this.#deps.repeats.afterClear(printerId, by, source));
      } catch (error) {
        // The plate is cleared whatever happens; one printer's trouble must not lose the others.
        this.#deps.onHookError(error, 'repeat');
        repeats.push(
          await this.#deps.repeats.notStarted(printerId, null, ['start_failed'], by, source),
        );
      }
    }
    const again = new Set(repeating.map(({ printerId }) => printerId));
    return {
      views: views.map((view) => (again.has(view.id) ? (farm.view(view.id) ?? view) : view)),
      repeats,
    };
  }
}
