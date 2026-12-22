import {
  type AllocationLine,
  type Clock,
  callSafely,
  type FarmHooks,
  type FarmRuntime,
  filamentKey,
  madeLines,
  type PlateVersion,
  type PrintRun,
  partCounts,
  RecountError,
  rejectsWithSkipped,
  runFilaments,
  spreadRejects,
  yieldLines,
} from '@plastic-barrel/core';
import type {
  PartRepository,
  PlateRepository,
  PrinterFileRepository,
  PrintRunRepository,
  RejectReasonRepository,
} from '@plastic-barrel/db';
import { nameSimilarity } from './plate-names.ts';

export type RunOutcomeProblem =
  | 'not_found'
  | 'run_not_settled'
  | 'run_delivered_nothing'
  | 'reject_above_yield'
  | 'reject_below_skipped'
  | 'reject_reason_not_found'
  | 'run_has_no_rejects'
  | 'no_details_mark'
  | 'run_has_no_details'
  | 'recount_row_invalid'
  | 'run_has_version'
  | 'run_not_external'
  | 'run_not_ended'
  | 'run_not_same_file'
  | 'version_not_found'
  | 'plate_profile_mismatch';

/** A change of a run's outcome that was refused before anything changed. */
export class RunOutcomeError extends Error {
  readonly code: RunOutcomeProblem;
  readonly status: 400 | 404 | 409;

  constructor(code: RunOutcomeProblem, status: 400 | 404 | 409, message: string) {
    super(message);
    this.name = 'RunOutcomeError';
    this.code = code;
    this.status = status;
  }
}

export interface RunOutcomesDeps {
  farm: FarmRuntime;
  hooks: FarmHooks;
  runs: PrintRunRepository;
  plates: PlateRepository;
  parts: PartRepository;
  rejectReasons: Pick<RejectReasonRepository, 'offers'>;
  printerFiles: PrinterFileRepository;
  clock: Clock;
  onHookError: (error: unknown, tap: string) => void;
}

/** An allocation line with the names a screen shows beside its ids. */
export interface NamedLine extends AllocationLine {
  orderName: string | null;
  partName: string;
}

/** A plate a run can be bound to, with its versions newest first. */
export interface BindPlate {
  id: string;
  name: string;
  /** How near the plate's name is to the run's file name, 0 to 1. */
  similarity: number;
  latestVersionId: string;
  versions: Array<{
    id: string;
    number: number;
    durationS: number | null;
    /** The print time from the version's finished prints; null without one (scheduler spec 17.7). */
    historyS: number | null;
    parts: Array<{ partId: string; partName: string; count: number }>;
  }>;
}

/** What a person needs to bind an external run: the plates, a proposal and the runs of the same file. */
export interface BindOptions {
  run: PrintRun;
  plates: BindPlate[];
  proposal: { versionId: string; allocation: NamedLine[] } | null;
  sameFile: PrintRun[];
}

/** What binding asks for: the version, rejects for the first run, and the runs of the same file bound with it. */
export interface BindRequest {
  versionId: string;
  rejects?: Record<string, number>;
  alsoRunIds?: string[];
}

/** What a person counted for one part and filament of a pile: the rejected parts or the good ones. */
export interface RecountRow {
  partId: string;
  filamentKey: string;
  rejected?: number;
  good?: number;
}

/** What a recount asks for: the ticked runs, the counted rows, and whether to only look. */
export interface RecountRequest {
  runIds: string[];
  rows: RecountRow[];
  preview: boolean;
}

/** What the ticked runs yield and what each run gets of the rejects. */
export interface RecountResult {
  rows: Array<{ partId: string; filamentKey: string; printed: number }>;
  spread: Record<string, Record<string, number>>;
}

/** The transaction a change of one or more runs is written in. */
type Trx = NonNullable<Parameters<PrintRunRepository['setRejects']>[2]>;

/** How many of each part the printer skipped on a run, by part id. */
type Skipped = Record<string, number>;

type Decide = (
  run: PrintRun,
  lines: AllocationLine[],
  skipped: Skipped,
  write: (rejects: Record<string, number>) => Promise<void>,
) => Promise<void>;

/** The parts of one filament set the ticked runs yield, and the runs that yield them. */
interface PileRow {
  partId: string;
  filamentKey: string;
  printed: number;
  runs: Array<{ id: string; createdAt: Date; count: number }>;
}

function invalidRow(row: { partId: string; filamentKey: string }, why: string): RunOutcomeError {
  return new RunOutcomeError(
    'recount_row_invalid',
    400,
    `Row for part ${row.partId} (filament ${row.filamentKey}): ${why}; nothing was changed.`,
  );
}

/**
 * Changes what a settled run delivered (M2c spec 4): its rejects after the clear, and the details a
 * run waits for. Every change locks the run row, reads the rejects it changes from under the lock
 * and writes them in one transaction, so two changes of one run take turns.
 */
export class RunOutcomes {
  readonly #deps: RunOutcomesDeps;

  constructor(deps: RunOutcomesDeps) {
    this.#deps = deps;
  }

  /**
   * Gives the run these rejects, the full count of each part (the skipped objects of the clear
   * among them), and clears its mark. Refuses a run not settled yet (`run_not_settled`), a cancelled or failed one
   * (`run_delivered_nothing`) and more rejects of a part than it made (`reject_above_yield`).
   * With `marked`, only a run that still carries a mark takes them (`no_details_mark` otherwise),
   * so numbers given elsewhere meanwhile are not overwritten. `reasonId` is why they were rejected:
   * null for no reason, left out for the one the run has; a run with no rejects has none.
   */
  async changeRejects(
    runId: string,
    rejects: Record<string, number>,
    { marked = false, reasonId }: { marked?: boolean; reasonId?: string | null } = {},
  ): Promise<PrintRun> {
    return this.#change(runId, this.#giveRejects(rejects), marked, reasonId);
  }

  /**
   * Says why the run's parts were rejected; null takes the reason off. Refuses an unknown run (404), a
   * reason not on the list (`reject_reason_not_found`) and a run with no rejects that waits for no
   * numbers either (`run_has_no_rejects`).
   */
  async setReason(runId: string, reasonId: string | null): Promise<PrintRun> {
    const { runs, hooks, onHookError } = this.#deps;
    const changed = await runs.locked(runId, async (run, trx) => {
      if (Object.keys(run.rejects).length === 0 && run.details !== 'needs_details') {
        throw new RunOutcomeError('run_has_no_rejects', 409, 'No part of the run was rejected');
      }
      await this.#checkReason(run, reasonId);
      await runs.setRejectReason(run.id, reasonId, trx);
      return run;
    });
    const after = changed === null ? null : await runs.get(runId);
    if (after === null) throw new RunOutcomeError('not_found', 404, 'No such run');
    await callSafely(hooks.runChanged, { runId, printerId: after.printerId }, onHookError);
    return after;
  }

  /** A run takes a reason on the list, and may keep the one it has after that left the list. */
  async #checkReason(run: PrintRun, reasonId: string | null): Promise<void> {
    if (reasonId === null || reasonId === run.rejectReasonId) return;
    if (await this.#deps.rejectReasons.offers(reasonId)) return;
    throw new RunOutcomeError(
      'reject_reason_not_found',
      400,
      'That reason is not on the list of reasons; nothing was changed.',
    );
  }

  /**
   * Spreads the rejects a person counted in a pile over the ticked runs (M2c spec 4.3). A row is a
   * part in one filament set: the person enters the rejected count or the good one (`good` makes
   * `rejected` the printed count less it), no row means no rejects of that part, and each run gets a
   * share in proportion to what it yielded (`spreadRejects`). Every ticked run must wait for details
   * (`run_has_no_details` otherwise); a row naming a part or filament no ticked run yields, a count
   * above what was printed and a row twice are refused (`recount_row_invalid`). The runs are locked
   * in id order, then each is written the way a change of its rejects is, all in one transaction, and
   * every ticked run loses its mark. A preview does the same sums and writes nothing.
   */
  async recount(request: RecountRequest): Promise<RecountResult> {
    const { runs, plates } = this.#deps;
    const ids = [...new Set(request.runIds)];
    const done: PrintRun[] = [];
    const result = await runs.lockedMany(ids, async (found, trx) => {
      if (found.length !== ids.length) throw new RunOutcomeError('not_found', 404, 'No such run');
      for (const run of found) {
        this.#check(run, false);
        if (run.details === null) {
          throw new RunOutcomeError(
            'run_has_no_details',
            409,
            'A ticked run waits for no details, so it cannot take part in a recount',
          );
        }
      }
      const skippedOf = await runs.excludedParts(found, trx);
      const pile = await this.#pile(found, plates, skippedOf, trx);
      const asked = this.#asked(pile, request.rows);
      const shares = new Map<string, Record<string, number>>(found.map((run) => [run.id, {}]));
      for (const row of pile) {
        const rejected = asked.get(rowKey(row)) ?? 0;
        let spread: Record<string, number>;
        try {
          spread = spreadRejects(row.runs, rejected);
        } catch (error) {
          if (error instanceof RecountError) throw invalidRow(row, error.message);
          throw error;
        }
        for (const [runId, count] of Object.entries(spread)) {
          const share = shares.get(runId);
          if (share !== undefined) share[row.partId] = count;
        }
      }
      const answer: RecountResult = {
        rows: pile.map(({ partId, filamentKey: key, printed }) => ({
          partId,
          filamentKey: key,
          printed,
        })),
        spread: Object.fromEntries(shares),
      };
      if (request.preview) return answer;
      for (const run of found) {
        // A recount replaces the number of the parts the run yields and leaves its other parts alone.
        // What the printer skipped stays rejected: the share is on top of it.
        const skipped = skippedOf.get(run.id) ?? {};
        const rejects = { ...run.rejects };
        for (const [partId, count] of Object.entries(shares.get(run.id) ?? {})) {
          const total = (skipped[partId] ?? 0) + count;
          if (total > 0) rejects[partId] = total;
          else delete rejects[partId];
        }
        await this.#apply(run, trx, this.#giveRejects(rejects));
        done.push(run);
      }
      return answer;
    });
    await this.#finish(done);
    return result;
  }

  /**
   * The parts and filament sets the runs printed, with who printed how many, in a stable order. A
   * run printed what it yielded less the parts its printer skipped, so those are not in the pile.
   */
  async #pile(
    found: PrintRun[],
    plates: PlateRepository,
    skippedOf: Map<string, Skipped>,
    trx: Trx,
  ): Promise<PileRow[]> {
    const rows = new Map<string, PileRow>();
    for (const run of found) {
      const version = run.versionId === null ? null : await plates.version(run.versionId, trx);
      const filaments = runFilaments(run, version?.roles ?? []);
      const skipped = skippedOf.get(run.id) ?? {};
      for (const [partId, yielded] of Object.entries(partCounts(madeLines(run)))) {
        const count = yielded - (skipped[partId] ?? 0);
        if (count <= 0) continue;
        const key = filamentKey(filaments[partId]);
        const row = rows.get(rowKey({ partId, filamentKey: key })) ?? {
          partId,
          filamentKey: key,
          printed: 0,
          runs: [],
        };
        row.printed += count;
        row.runs.push({ id: run.id, createdAt: run.createdAt, count });
        rows.set(rowKey(row), row);
      }
    }
    return [...rows.values()].sort(
      (a, b) => a.partId.localeCompare(b.partId) || a.filamentKey.localeCompare(b.filamentKey),
    );
  }

  /** The rejected count of each row the person sent, checked against what the pile printed. */
  #asked(pile: PileRow[], rows: RecountRow[]): Map<string, number> {
    const printed = new Map(pile.map((row) => [rowKey(row), row.printed]));
    const asked = new Map<string, number>();
    for (const row of rows) {
      const key = rowKey(row);
      const total = printed.get(key);
      if (total === undefined)
        throw invalidRow(row, 'no ticked run yields this part in this filament');
      if (asked.has(key)) throw invalidRow(row, 'the row is given twice');
      const fromGood = row.good === undefined ? undefined : total - row.good;
      if (row.good !== undefined && row.good > total) {
        throw invalidRow(row, `${row.good} good parts counted but only ${total} were printed`);
      }
      if (fromGood !== undefined && row.rejected !== undefined && row.rejected !== fromGood) {
        throw invalidRow(row, 'the rejected and good counts do not agree');
      }
      const rejected = row.rejected ?? fromGood ?? 0;
      if (!Number.isInteger(rejected) || rejected < 0 || rejected > total) {
        throw invalidRow(row, `${rejected} rejected parts of ${total} printed is not possible`);
      }
      asked.set(key, rejected);
    }
    return asked;
  }

  /** Gives the run these full reject counts; see `changeRejects`. */
  #giveRejects(rejects: Record<string, number>): Decide {
    return async (_run, lines, skipped, write) => {
      const made = partCounts(lines);
      const over = Object.entries(rejects).some(([partId, count]) => count > (made[partId] ?? 0));
      if (over) {
        throw new RunOutcomeError(
          'reject_above_yield',
          400,
          'More parts rejected than the run made; nothing was changed.',
        );
      }
      const floored = rejectsWithSkipped(rejects, skipped);
      for (const [partId, count] of Object.entries(floored)) {
        if (count > (rejects[partId] ?? 0)) {
          throw new RunOutcomeError(
            'reject_below_skipped',
            400,
            `Part ${partId}: ${rejects[partId] ?? 0} rejected but the printer skipped ${count}; nothing was changed.`,
          );
        }
      }
      await write(Object.fromEntries(Object.entries(rejects).filter(([, count]) => count > 0)));
    };
  }

  /**
   * Says the rejects are right as they are: the run keeps the rejects it has (usually none, for a
   * run that waited for details) and loses its mark. Refuses a run with no mark (`no_details_mark`).
   */
  async allGood(runId: string): Promise<PrintRun> {
    return this.#change(runId, (run, _lines, _skipped, write) => write(run.rejects), true);
  }

  /**
   * What a person needs to bind an external run to a plate (M2c spec 9.1): the plates of the
   * printer's profile with the nearest name to the run's file first, each with its versions newest
   * first and the parts they print; the lines a bind gives for `versionId` (the nearest plate's
   * latest version when it is null), its yields for no order; and the other external runs of the same file on the printer that have ended and have no
   * version. Refuses an unknown run (404), a run that is not external (`run_not_external`) or has a
   * version (`run_has_version`), and an unknown version (404 `version_not_found`).
   */
  async bindOptions(runId: string, versionId: string | null): Promise<BindOptions> {
    const { runs, plates, parts, farm } = this.#deps;
    const run = await runs.get(runId);
    if (run === null) throw new RunOutcomeError('not_found', 404, 'No such run');
    this.#checkBindable(run);
    const profileId = run.printerId === null ? null : (farm.view(run.printerId)?.profileId ?? null);
    const partNames = new Map((await parts.list()).map((part) => [part.id, part.name]));
    const file = run.path ?? '';
    const ranked = (await plates.list({ archived: false }))
      .filter((plate) => plate.printerProfileId === profileId && plate.versions.length > 0)
      .map((plate) => ({ plate, similarity: nameSimilarity(file, plate.name) }))
      .sort((a, b) => b.similarity - a.similarity || a.plate.name.localeCompare(b.plate.name));
    const options: BindPlate[] = ranked.flatMap(({ plate, similarity }) => {
      const versions = [...plate.versions].sort((a, b) => b.number - a.number);
      const latest = versions[0];
      if (latest === undefined) return [];
      return [
        {
          id: plate.id,
          name: plate.name,
          similarity,
          latestVersionId: latest.id,
          versions: versions.map((version) => ({
            id: version.id,
            number: version.number,
            durationS: version.durationS,
            historyS: version.historyS ?? null,
            parts: Object.entries(version.yields).map(([partId, count]) => ({
              partId,
              partName: partNames.get(partId) ?? '',
              count,
            })),
          })),
        },
      ];
    });
    const chosen = versionId ?? options[0]?.latestVersionId ?? null;
    const version = chosen === null ? null : await plates.version(chosen);
    if (version === null && versionId !== null) {
      throw new RunOutcomeError('version_not_found', 404, 'No such plate version');
    }
    const proposal =
      version === null
        ? null
        : { versionId: version.id, allocation: named(partNames, yieldLines(version.yields)) };
    return { run, plates: options, proposal, sameFile: await runs.sameFile(runId) };
  }

  /**
   * Binds an external run to a plate version (M2c spec 9.1): the run gets the version, its yields
   * and their lines for no order. A run whose plate was cleared already keeps `rejects` now (the
   * parts the printer skipped count as rejects); one that still waits for a clear, or still prints,
   * keeps them until the clear like any run. The runs of `alsoRunIds`, which must be ended external
   * runs of the same file on the same printer, are bound to the same version too, with the mark
   * `check_rejects`, since nobody counted their rejects (spec 8.1). All of it is one transaction. The binding is remembered as a
   * `printer_files` row with the origin `bound`, so the next print of the file, while it keeps its
   * size and time, is a `printer` run of this version.
   *
   * Refuses a version of a plate for another printer profile than the run's printer
   * (`plate_profile_mismatch`), a run that is not external (`run_not_external`) or has a version (`run_has_version`),
   * a run of another file or printer in `alsoRunIds` (`run_not_same_file`), one that is still
   * running (`run_not_ended`), more rejects of a part than it yields (`reject_above_yield`) and
   * rejects for a run that delivered nothing (`run_delivered_nothing`). Nothing changes on a refusal.
   */
  async bind(runId: string, request: BindRequest): Promise<PrintRun> {
    const { runs, plates } = this.#deps;
    const version = await plates.version(request.versionId);
    if (version === null)
      throw new RunOutcomeError('version_not_found', 404, 'No such plate version');
    const ids = [...new Set([runId, ...(request.alsoRunIds ?? [])])];
    const first = await runs.get(runId);
    if (first === null) throw new RunOutcomeError('not_found', 404, 'No such run');
    this.#checkBindable(first);
    await this.#checkProfile(first, version.plateId);
    const rest: PrintRun[] = [];
    for (const other of await Promise.all(ids.slice(1).map((id) => runs.get(id)))) {
      if (other === null) throw new RunOutcomeError('not_found', 404, 'No such run');
      this.#checkBindable(other);
      if (other.printerId !== first.printerId || other.path !== first.path) {
        throw new RunOutcomeError(
          'run_not_same_file',
          400,
          'A run bound along with this one must be of the same file on the same printer',
        );
      }
      if (other.state !== 'ended') {
        throw new RunOutcomeError(
          'run_not_ended',
          409,
          'A run that still prints cannot be bound along with another',
        );
      }
      rest.push(other);
    }
    rest.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
    const lines = yieldLines(version.yields);
    const done: PrintRun[] = [];
    await runs.lockedMany(ids, async (found, trx) => {
      if (found.length !== ids.length) throw new RunOutcomeError('not_found', 404, 'No such run');
      for (const run of found) this.#checkBindable(run);
      for (const id of ids) {
        const run = found.find((candidate) => candidate.id === id);
        if (run === undefined) continue;
        await this.#bindOne(
          run,
          version,
          lines,
          id === runId ? (request.rejects ?? {}) : null,
          trx,
        );
        done.push(run);
      }
    });
    await this.#remember(first, version);
    await this.#finish(done);
    const after = await runs.get(runId);
    if (after === null) throw new RunOutcomeError('not_found', 404, 'No such run');
    return after;
  }

  /**
   * A plate for another printer profile is not offered for the run (`bindOptions`), so a bind to
   * one is refused too: its parts and filaments are not what this printer made.
   */
  async #checkProfile(run: PrintRun, plateId: string): Promise<void> {
    const { farm, plates } = this.#deps;
    const view = run.printerId === null ? null : farm.view(run.printerId);
    if (view === null) return;
    const plate = await plates.get(plateId);
    if (plate !== null && plate.printerProfileId !== view.profileId) {
      throw new RunOutcomeError(
        'plate_profile_mismatch',
        409,
        'That plate is for another printer profile than the printer of this run',
      );
    }
  }

  /** Gives one locked run its version and lines, and the rejects its state asks for. */
  async #bindOne(
    run: PrintRun,
    version: PlateVersion,
    allocation: AllocationLine[],
    rejects: Record<string, number> | null,
    trx: Trx,
  ): Promise<void> {
    const { runs } = this.#deps;
    const made = partCounts(allocation);
    const asked = rejects ?? {};
    for (const [partId, count] of Object.entries(asked)) {
      if (count > (made[partId] ?? 0)) {
        throw new RunOutcomeError(
          'reject_above_yield',
          400,
          'More parts rejected than the run made; nothing was changed.',
        );
      }
    }
    const delivered = run.outcome === 'complete';
    if (!delivered && Object.values(asked).some((count) => count > 0)) {
      throw new RunOutcomeError(
        'run_delivered_nothing',
        409,
        'The run was cancelled or failed and delivered no parts',
      );
    }
    if (!(await runs.bind(run.id, version, allocation, trx))) {
      throw new RunOutcomeError('run_has_version', 409, 'The run has a plate version already');
    }
    const bound = await runs.get(run.id, trx);
    if (bound === null) throw new RunOutcomeError('not_found', 404, 'No such run');
    const skipped = (await runs.excludedParts([bound], trx)).get(run.id) ?? {};
    const settled = run.state === 'ended' && run.settledAt !== null;
    if (settled && delivered) {
      // Its plate was cleared while it knew no parts: its rejects are kept now.
      const full = rejectsWithSkipped(asked, skipped);
      const kept = Object.fromEntries(Object.entries(full).filter(([, count]) => count > 0));
      await runs.setRejects(run.id, kept, trx);
      if (rejects === null) await runs.setDetails(run.id, 'check_rejects', trx);
      return;
    }
    if (!delivered) return;
    // The settle at the clear adds what the printer skipped to the rejects kept here.
    const own = Object.fromEntries(
      Object.entries(asked).flatMap(([partId, count]) => {
        const left = count - (skipped[partId] ?? 0);
        return left > 0 ? [[partId, left]] : [];
      }),
    );
    if (Object.keys(own).length > 0) await runs.setRejects(run.id, own, trx);
    if (rejects === null) await runs.setDetails(run.id, 'check_rejects', trx);
  }

  /** Remembers the run's file as this version while the printer lists it, so its next print is known. */
  async #remember(run: PrintRun, version: PlateVersion & { plateId: string }): Promise<void> {
    const { farm, printerFiles, clock } = this.#deps;
    if (run.printerId === null || run.path === null) return;
    const slash = run.path.lastIndexOf('/');
    const entries = await farm
      .adapter(run.printerId)
      ?.gcodeDirectory?.(slash === -1 ? '' : run.path.slice(0, slash))
      .catch(() => undefined);
    const entry = entries?.find((candidate) => candidate.path === run.path);
    if (entry === undefined) return;
    await printerFiles.record(
      run.printerId,
      {
        path: run.path,
        versionId: version.id,
        plateId: version.plateId,
        sha256: '',
        sizeBytes: entry.sizeBytes,
        modifiedAt: entry.modifiedAt,
        origin: 'bound',
      },
      clock.now(),
    );
  }

  /** Only a run that began as a file unknown can be bound, and only once. */
  #checkBindable(run: PrintRun): void {
    if (run.versionId !== null) {
      throw new RunOutcomeError('run_has_version', 409, 'The run has a plate version already');
    }
    if (run.source !== 'external') {
      throw new RunOutcomeError(
        'run_not_external',
        409,
        'Only a print the manager did not start can be bound',
      );
    }
  }

  async #change(
    runId: string,
    decide: Decide,
    needsMark = false,
    reasonId?: string | null,
  ): Promise<PrintRun> {
    const { runs } = this.#deps;
    const changed = await runs.locked(runId, async (run, trx) => {
      this.#check(run, needsMark);
      await this.#apply(run, trx, decide, reasonId);
      return run;
    });
    if (changed === null) throw new RunOutcomeError('not_found', 404, 'No such run');
    await this.#finish([changed]);
    const after = await runs.get(changed.id);
    if (after === null) throw new RunOutcomeError('not_found', 404, 'No such run');
    return after;
  }

  /** Writes one locked run's rejects inside the caller's transaction and clears its mark. */
  async #apply(run: PrintRun, trx: Trx, decide: Decide, reasonId?: string | null): Promise<void> {
    const { runs } = this.#deps;
    const skipped = (await runs.excludedParts([run], trx)).get(run.id) ?? {};
    await decide(run, madeLines(run), skipped, async (rejects) => {
      const reason = Object.keys(rejects).length === 0 ? null : reasonId;
      if (reason !== undefined) await this.#checkReason(run, reason);
      await runs.setRejects(run.id, rejects, trx);
      await runs.setDetails(run.id, null, trx);
      if (reason !== undefined) await runs.setRejectReason(run.id, reason, trx);
    });
  }

  /**
   * After the commit: closes the notice of each run that has its numbers now, and the older notice
   * of a printer kept before notices named their run once none of its runs waits; says the runs
   * changed.
   */
  async #finish(done: PrintRun[]): Promise<void> {
    const { runs, hooks, farm, onHookError } = this.#deps;
    const printers = new Map<string, Set<string>>();
    for (const run of done) {
      if (run.details !== 'needs_details' || run.printerId === null) continue;
      printers.set(run.printerId, (printers.get(run.printerId) ?? new Set()).add(run.id));
    }
    for (const [printerId, runIds] of printers) {
      const none = (await runs.countWithDetails({ printerId, details: 'needs_details' })) === 0;
      await farm.closeAbout('run_needs_details', printerId, 'details_entered', (notification) =>
        notification.runId == null ? none : runIds.has(notification.runId),
      );
    }
    for (const run of done) {
      await callSafely(hooks.runChanged, { runId: run.id, printerId: run.printerId }, onHookError);
    }
  }

  #check(run: PrintRun, needsMark: boolean): void {
    if (needsMark) {
      if (run.details === null) {
        throw new RunOutcomeError('no_details_mark', 409, 'The run waits for no details');
      }
      return;
    }
    if (run.state !== 'ended' || run.settledAt === null) {
      throw new RunOutcomeError(
        'run_not_settled',
        409,
        'The run has not been settled yet: clear its plate first',
      );
    }
    if (run.outcome !== 'complete') {
      throw new RunOutcomeError(
        'run_delivered_nothing',
        409,
        'The run was cancelled or failed and delivered no parts',
      );
    }
  }
}

/** A row of the pile as one map key. */
function rowKey(row: { partId: string; filamentKey: string }): string {
  return JSON.stringify([row.partId, row.filamentKey]);
}

/** Lines with the names a screen shows beside their ids; these lines name no order. */
function named(partNames: Map<string, string>, lines: AllocationLine[]): NamedLine[] {
  return lines.map((line) => ({
    ...line,
    orderName: null,
    partName: partNames.get(line.partId) ?? '',
  }));
}
