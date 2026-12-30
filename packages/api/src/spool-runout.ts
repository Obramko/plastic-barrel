import {
  type Clock,
  type Consumption,
  type CurvePoint,
  consumptionOf,
  type FarmHooks,
  type FarmRuntime,
  headsForSlots,
  likelyRunout,
  medianConsumption,
  nextCurvePoint,
  type PlateVersion,
  type PrinterView,
  RUNOUT_MIN_WIDTH_G,
  type RunoutCheck,
  runoutAdviceAt,
  runoutBias,
  runoutWidth,
  runoutWindow,
  type SchedulerInput,
  type SpoolmanDirectory,
  type SpoolRunoutNote,
  slicerConsumption,
  spoolLengthMm,
  stockWeightOf,
  usedByTool,
  type VersionSlot,
  versionPrintS,
} from '@plastic-barrel/core';
import type {
  FilamentCurveRepository,
  PlateRepository,
  PrintRunRepository,
  StoredRunoutCheck,
} from '@plastic-barrel/db';
import type { PrinterDensities } from './printer-densities.ts';

const TAP = 'spool-runout';

/** The diameter of a filament Spoolman gives none for: nearly every FDM printer of a farm takes it. */
const DEFAULT_DIAMETER_MM = 1.75;

export interface SpoolRunoutDeps {
  farm: Pick<FarmRuntime, 'view' | 'noteSpoolRunout'>;
  hooks: Pick<FarmHooks, 'printerUpdated' | 'runChanged'>;
  runs: Pick<PrintRunRepository, 'open'>;
  plates: Pick<PlateRepository, 'version'>;
  curves: Pick<
    FilamentCurveRepository,
    'curve' | 'addPoint' | 'versionCurves' | 'uploadCurves' | 'check' | 'setCheck' | 'runoutChecks'
  >;
  /**
   * A one-off file's reading as a version (plain printing 5.2), so its run is followed as a
   * version's is; null when the upload is gone. Without it a run of a one-off file is not followed.
   */
  oneOffVersion?: (uploadId: string) => Promise<PlateVersion | null>;
  spoolman: Pick<SpoolmanDirectory, 'filaments' | 'spools'>;
  /**
   * The density a gram of each filament is counted at on each printer (density per printer, F162
   * step 2); without it Spoolman's density counts everywhere.
   */
  densities?: Pick<PrinterDensities, 'on'>;
  clock: Clock;
  onHookError: (error: unknown, tap: string) => void;
}

/** The spool of one slot as far as a runout needs it. */
export interface RunoutSpool {
  id: string | null;
  filamentId: string | null;
  material: string;
  remainingG: number | null;
  source: string;
}

/** What one printer's open run needs to record its use and place a runout. */
interface Followed {
  runId: string | null;
  /** The filament the job had used when the run began: more than 0 from a file's second pass on. */
  markMm: number;
  path: string | null;
  version: PlateVersion | null;
  points: CurvePoint[];
  /** The records of the version's last complete runs. */
  curves: CurvePoint[][];
  check: StoredRunoutCheck | null;
  checks: RunoutCheck[];
  /** What the last estimate saw: the job state, spools, tool and the point count. */
  seen: string | null;
  noted: boolean;
}

/**
 * The tool a slot's runout is counted for: null for a plate of one slot, whatever tool prints it,
 * the tool itself for a plate whose slots are all tools; undefined when the plate changes filament
 * at pauses or through a unit, where one spool does not follow one curve.
 */
export function runoutTool(
  version: Pick<PlateVersion, 'slots'>,
  activeTool: number | null,
): number | null | undefined {
  if (version.slots.length === 1) return null;
  if (version.slots.every((slot) => slot.feed === 'tool')) return activeTool ?? 0;
  return undefined;
}

/** The printer with the filament its job has used for this run alone. */
function ofRun(view: PrinterView, { markMm }: Followed): PrinterView {
  const { job } = view.snapshot;
  const used = job.filamentUsedMm;
  if (markMm === 0 || used == null) return view;
  const filamentUsedMm = Math.max(0, used - markMm);
  return { ...view, snapshot: { ...view.snapshot, job: { ...job, filamentUsedMm } } };
}

/**
 * Records each run's filament use over its print and tells the farm when the spool of a print runs
 * out (main design 4.5.14); also places the runout of a start for the start dialog.
 */
export class SpoolRunouts {
  readonly #deps: SpoolRunoutDeps;
  readonly #followed = new Map<string, Followed>();
  readonly #chains = new Map<string, Promise<void>>();
  #stopped = false;

  constructor(deps: SpoolRunoutDeps) {
    this.#deps = deps;
  }

  start(): void {
    const { hooks } = this.#deps;
    hooks.printerUpdated.tapPromise(TAP, async (view) => {
      void this.#enqueue(view.id, () => this.#seen(view));
    });
    hooks.runChanged.tapPromise(TAP, async ({ printerId }) => {
      if (printerId === null) return;
      void this.#enqueue(printerId, async () => {
        const followed = this.#followed.get(printerId);
        // A run that ended keeps its record for the final point; a new one is read afresh.
        if (followed !== undefined) followed.seen = null;
        const open = await this.#deps.runs.open(printerId);
        if (open !== null && open.id !== followed?.runId) this.#followed.delete(printerId);
        const view = this.#deps.farm.view(printerId);
        if (view !== null) await this.#seen(view);
      });
    });
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    await Promise.all(this.#chains.values());
  }

  #enqueue(printerId: string, work: () => Promise<void>): Promise<void> {
    if (this.#stopped) return Promise.resolve();
    const tail = this.#chains.get(printerId) ?? Promise.resolve();
    const next = tail.then(work).catch((error: unknown) => this.#deps.onHookError(error, TAP));
    this.#chains.set(printerId, next);
    return next;
  }

  async #note(printerId: string, followed: Followed | null, note: SpoolRunoutNote | null) {
    if (note === null && followed?.noted !== true) return;
    if (followed !== null) followed.noted = note !== null;
    await this.#deps.farm.noteSpoolRunout(printerId, note);
  }

  async #seen(shown: PrinterView): Promise<void> {
    const printerId = shown.id;
    const { job } = shown.snapshot;
    let followed = this.#followed.get(printerId) ?? null;
    if (job.state === 'complete' && followed !== null) {
      await this.#finalPoint(followed, ofRun(shown, followed).snapshot.job);
      this.#followed.delete(printerId);
      await this.#note(printerId, followed, null);
      return;
    }
    if (job.state !== 'printing' && job.state !== 'paused') {
      this.#followed.delete(printerId);
      await this.#note(printerId, followed, null);
      return;
    }
    if (followed === null || followed.path !== job.filename) {
      followed = await this.#load(printerId, job.filename);
      this.#followed.set(printerId, followed);
    }
    if (followed.runId === null || followed.version === null) {
      await this.#note(printerId, followed, null);
      return;
    }
    const view = ofRun(shown, followed);
    const added = await this.#record(followed, view);
    await this.#checkRunout(followed, view);
    const seen = JSON.stringify([
      job.state,
      view.spool?.id,
      (view.tools ?? []).map((head) => head.spool?.id),
      view.snapshot.activeTool,
      followed.points.length,
    ]);
    if (!added && followed.seen === seen) return;
    followed.seen = seen;
    await this.#note(printerId, followed, await this.#estimate(followed, view));
  }

  /** Reads the printer's open run when it prints the job the printer shows. */
  async #load(printerId: string, path: string | null): Promise<Followed> {
    const { runs, plates, curves } = this.#deps;
    const run = await runs.open(printerId);
    const empty: Followed = {
      runId: null,
      markMm: 0,
      path,
      version: null,
      points: [],
      curves: [],
      check: null,
      checks: [],
      seen: null,
      noted: this.#followed.get(printerId)?.noted ?? false,
    };
    if (run === null || run.path !== path) return empty;
    const { versionId, uploadId } = run;
    const read =
      versionId !== null
        ? Promise.all([plates.version(versionId), curves.versionCurves(versionId)])
        : uploadId !== undefined && this.#deps.oneOffVersion !== undefined
          ? Promise.all([this.#deps.oneOffVersion(uploadId), curves.uploadCurves(uploadId)])
          : null;
    if (read === null) return empty;
    const [[version, versionCurves], points, check, checks] = await Promise.all([
      read,
      curves.curve(run.id),
      curves.check(run.id),
      curves.runoutChecks(),
    ]);
    return {
      ...empty,
      runId: run.id,
      markMm: run.loop?.markMm ?? 0,
      version,
      points,
      curves: versionCurves,
      check,
      checks,
    };
  }

  /** Adds the point due now to the run's record; true when it did. */
  async #record(followed: Followed, view: PrinterView): Promise<boolean> {
    const due = nextCurvePoint(followed.points, view.snapshot.job, view.snapshot.activeTool);
    if (due === null || followed.runId === null) return false;
    const point = { s: round1(due.s), mm: round1(due.mm), tool: due.tool };
    followed.points.push(point);
    await this.#deps.curves.addPoint(followed.runId, point);
    return true;
  }

  /** The last point of a run that ended complete, so its record reaches the end of the plate. */
  async #finalPoint(followed: Followed, job: PrinterView['snapshot']['job']): Promise<void> {
    const last = followed.points.at(-1);
    const { printDurationS: s, filamentUsedMm: mm } = job;
    if (
      followed.runId === null ||
      last === undefined ||
      s === null ||
      mm === null ||
      mm === undefined
    )
      return;
    if (job.filename !== followed.path || s <= last.s) return;
    await this.#deps.curves.addPoint(followed.runId, {
      s: round1(s),
      mm: round1(mm),
      tool: last.tool,
    });
  }

  /**
   * Keeps where a runout paused the print against what the run predicted, when the spool is the one
   * it predicted for: later periods take their width from such misses.
   */
  async #checkRunout(followed: Followed, view: PrinterView): Promise<void> {
    const { check, runId } = followed;
    const { job } = view.snapshot;
    const cause = view.pauseCause ?? job.pauseCause;
    if (check === null || runId === null || check.runoutMm !== null) return;
    if (job.state !== 'paused' || cause !== 'runout') return;
    if (view.spool?.id !== check.spoolId || job.filamentUsedMm == null) return;
    check.runoutMm = round1(usedByTool(followed.points, check.tool, job.filamentUsedMm));
    await this.#deps.curves.setCheck(runId, check);
  }

  /**
   * When the spool of the print runs out, as a note for the farm; null when it lasts or is unknown.
   * Of the heads a plate prints with, the one whose spool runs out first, whichever prints now
   * (untracked filament per head design 10.5). The likely moment is the soonest of any head.
   */
  async #estimate(followed: Followed, view: PrinterView): Promise<SpoolRunoutNote | null> {
    const { version } = followed;
    if (version === null || followed.runId === null) return null;
    const active = runoutTool(version, view.snapshot.activeTool);
    if (active === undefined) return null;
    const heads =
      (view.tools ?? []).length > 0
        ? headsForSlots(view, version.slots).map(({ tool, holds, slots }) => ({
            tool: active === null ? null : tool,
            spool: holds.spool,
            slot: slots[0],
          }))
        : [
            {
              tool: active,
              spool: view.spool,
              slot:
                active === null ? version.slots[0] : version.slots.find((s) => s.slot === active),
            },
          ];
    const notes: SpoolRunoutNote[] = [];
    for (const { tool, spool, slot } of heads) {
      if (spool === null || slot === undefined) continue;
      const note = await this.#estimateHead(followed, view, version, {
        tool,
        spool,
        slot,
        measured: tool === active,
      });
      if (note !== null) notes.push(note);
    }
    const first = notes.sort((a, b) => a.fromS - b.fromS)[0];
    if (first === undefined) return null;
    const likely = notes.flatMap((note) => note.likely ?? []).sort((a, b) => a.atS - b.atS)[0];
    return { ...first, likely: likely ?? null };
  }

  /**
   * When the spool of one head runs out. The head that prints now is `measured`: the run keeps its
   * first estimate, to compare with the runout when it comes.
   */
  async #estimateHead(
    followed: Followed,
    view: PrinterView,
    version: PlateVersion,
    head: { tool: number | null; spool: RunoutSpool; slot: VersionSlot; measured: boolean },
  ): Promise<SpoolRunoutNote | null> {
    const { runId } = followed;
    const { job } = view.snapshot;
    const { tool } = head;
    const spool = await this.#spoolLength(view.id, head.spool);
    if (spool === null || runId === null) return null;
    const consumption = consumptionFor(followed.curves, tool, version, head.slot, spool);
    if (consumption === null) return null;
    const usedMm = usedByTool(followed.points, tool, job.filamentUsedMm ?? 0);
    const first = followed.points[0];
    const elapsedS =
      first === undefined ? 0 : Math.max(0, (job.printDurationS ?? first.s) - first.s);
    const factor = job.extrudeFactor ?? 1;
    if (head.measured && followed.check === null && first !== undefined && head.spool.id !== null) {
      followed.check = {
        spoolId: head.spool.id,
        filamentId: head.spool.filamentId,
        material: head.spool.material,
        tool,
        fromMm: round1(usedMm),
        leftMm: round1(spool.mm / (factor > 0 ? factor : 1)),
        fullMm: round1(spool.fullMm / (factor > 0 ? factor : 1)),
        runoutMm: null,
      };
      await this.#deps.curves.setCheck(runId, followed.check);
    }
    const stands = {
      consumption,
      usedMm,
      elapsedS,
      spoolMm: spool.mm,
      extrudeFactor: job.extrudeFactor ?? null,
    };
    const window = runoutWindow({
      ...stands,
      width: {
        share: runoutWidth(followed.checks, head.spool).share,
        minMm: spool.minWidthMm,
        fullMm: spool.fullMm,
      },
    });
    if (window === null) return null;
    const atS = likelyRunout({
      ...stands,
      fullMm: spool.fullMm,
      bias: runoutBias(followed.checks, head.spool),
    });
    return {
      atPrintS: job.printDurationS ?? 0,
      ...window,
      tool,
      likely: atS === null ? null : { atS, tool },
    };
  }

  /**
   * A spool's length left in millimetres, from the farm's Spoolman: its remaining weight now (the
   * printer's reading follows Spoolman only about once a minute), corrected for the printers it was
   * on, over the density its filament has on this one and its cross-section. Null for a filament
   * entered by hand, or when Spoolman lacks the spool's weight or the filament's density.
   */
  async #spoolLength(printerId: string, spool: RunoutSpool): Promise<SpoolLength | null> {
    if (spool.source !== 'spoolman' || spool.id === null || spool.filamentId === null) return null;
    const { spoolman, densities } = this.#deps;
    const [filaments, spools] = await Promise.all([spoolman.filaments(), spoolman.spools()]);
    const filament = filaments?.find((candidate) => candidate.id === spool.filamentId);
    const density = filament?.density ?? null;
    if (density === null || density <= 0) return null;
    const diameter = filament?.diameterMm ?? DEFAULT_DIAMETER_MM;
    const stock = spools?.find((candidate) => candidate.id === spool.id);
    const { remainingG, initialG } =
      stock === undefined ? { ...spool, initialG: null } : stockWeightOf(stock);
    if (remainingG === null) return null;
    const here = (await densities?.on())?.(printerId, spool.filamentId) ?? density;
    return {
      mm: spoolLengthMm(remainingG, here, diameter),
      fullMm: spoolLengthMm(initialG ?? remainingG, here, diameter),
      minWidthMm: spoolLengthMm(RUNOUT_MIN_WIDTH_G, density, diameter),
      slicerMm: ({ grams, slicerDensity }) =>
        spoolLengthMm(grams, slicerDensity ?? density, diameter),
    };
  }

  /**
   * When each slot's spool runs out if the version starts now and prints from `printAt` (main
   * design 4.5.14): the period for every slot whose spool may run out, by slot. A slot whose spool
   * lasts, or is unknown, is left out. With `uploadId`, `version` is that one-off file's reading and
   * the file's own recorded runs count.
   */
  async forStart(input: {
    printerId: string;
    version: PlateVersion;
    uploadId?: string;
    spools: ReadonlyMap<number, RunoutSpool>;
    printAt: Date;
    extrudeFactor: number | null;
  }): Promise<Array<{ slot: number; from: Date; to: Date; untilEnd: boolean }>> {
    const { version, spools, printAt } = input;
    const tools = version.slots.map((slot) => ({
      slot,
      tool: runoutTool(version, slot.slot),
    }));
    if (tools.some(({ tool }) => tool === undefined)) return [];
    const curves =
      input.uploadId === undefined
        ? await this.#deps.curves.versionCurves(version.id)
        : await this.#deps.curves.uploadCurves(input.uploadId);
    const checks = await this.#deps.curves.runoutChecks();
    const out: Array<{ slot: number; from: Date; to: Date; untilEnd: boolean }> = [];
    for (const { slot, tool } of tools) {
      const spool = spools.get(slot.slot);
      if (spool === undefined) continue;
      const length = await this.#spoolLength(input.printerId, spool);
      if (length === null) continue;
      const consumption = consumptionFor(curves, tool ?? null, version, slot, length);
      if (consumption === null) continue;
      const window = runoutWindow({
        consumption,
        usedMm: 0,
        elapsedS: 0,
        spoolMm: length.mm,
        width: {
          share: runoutWidth(checks, spool).share,
          minMm: length.minWidthMm,
          fullMm: length.fullMm,
        },
        extrudeFactor: input.extrudeFactor,
      });
      if (window === null) continue;
      out.push({
        slot: slot.slot,
        from: new Date(printAt.getTime() + window.fromS * 1000),
        to: new Date(printAt.getTime() + window.toS * 1000),
        untilEnd: window.untilEnd,
      });
    }
    return out;
  }
}

interface SpoolLength {
  mm: number;
  /** The whole spool's length: what it had when new, as far as Spoolman knows. */
  fullMm: number;
  /** The narrowest half-width of the period, `RUNOUT_MIN_WIDTH_G` of this filament. */
  minWidthMm: number;
  /** The slicer's grams as length: at the density it counted them with, else Spoolman's. */
  slicerMm: (slot: Pick<VersionSlot, 'grams' | 'slicerDensity'>) => number;
}

/**
 * The consumption a runout is placed on: the median of the version's recorded runs for the tool,
 * else the slicer's filament of the slot spread over the print time (from history, else the
 * slicer's), turned into length with the slicer's density.
 */
function consumptionFor(
  curves: readonly CurvePoint[][],
  tool: number | null,
  version: PlateVersion,
  slot: VersionSlot,
  spool: SpoolLength,
): Consumption | null {
  const recorded = medianConsumption(curves.flatMap((points) => consumptionOf(points, tool) ?? []));
  if (recorded !== null && recorded.totalMm > 0) return recorded;
  const printS = versionPrintS(version);
  if (printS === null || printS <= 0 || slot.grams <= 0) return null;
  return slicerConsumption(spool.slicerMm(slot), printS);
}

const round1 = (value: number) => Math.round(value * 10) / 10;

/** The runout of one slot of a start, with whether to use the spool up or change it first. */
export interface StartRunout {
  slot: number;
  from: Date;
  to: Date;
  untilEnd: boolean;
  advice: 'change_now' | 'leave_it' | 'none';
  /** The pause from the start of the period to the visit that would swap the spool, in seconds. */
  idleS: number;
  /** When that visit is done with the spool; null when none comes within the forecast. */
  swapAt: Date | null;
}

/**
 * When each spool of a start runs out and what to do about it (scheduler spec 17.6, main design
 * 4.5.14): the print begins after the printer's pre-heat and start mesh, and the advice weighs the
 * earliest runout against the visit that would swap the spool and the pause limit, the order's
 * before the printer's.
 */
export async function startRunouts(
  deps: {
    runouts: Pick<SpoolRunouts, 'forStart'>;
    input: () => Promise<SchedulerInput>;
    visitOptions: () => Promise<Parameters<typeof runoutAdviceAt>[3]>;
    clock: Clock;
  },
  start: {
    view: Pick<PrinterView, 'id' | 'snapshot'>;
    version: PlateVersion;
    /** The one-off file `version` reads, whose own runs count. */
    uploadId?: string;
    spools: ReadonlyMap<number, RunoutSpool>;
    orderId: string | null;
  },
): Promise<StartRunout[]> {
  const input = await deps.input();
  const printer = input.printers.find((candidate) => candidate.id === start.view.id);
  const leadS = (printer?.preheatS ?? 0) + (printer?.startMeshS ?? 0);
  const windows = await deps.runouts.forStart({
    printerId: start.view.id,
    version: start.version,
    ...(start.uploadId === undefined ? {} : { uploadId: start.uploadId }),
    spools: start.spools,
    printAt: new Date(deps.clock.now().getTime() + leadS * 1000),
    extrudeFactor: start.view.snapshot.job.extrudeFactor ?? null,
  });
  if (windows.length === 0) return [];
  const order = input.orders.find((candidate) => candidate.id === start.orderId);
  const limitS = order?.runoutIdleMaxS ?? printer?.settings.runoutIdleMaxS;
  const options = {
    ...(await deps.visitOptions()),
    ...(limitS === undefined ? {} : { runoutIdleMaxS: limitS }),
  };
  return windows.map((window) => {
    const advice = runoutAdviceAt(input, start.view.id, window.from, options);
    return {
      ...window,
      advice: advice?.advice ?? 'none',
      idleS: advice?.idleS ?? 0,
      swapAt: advice?.swapAt ?? null,
    };
  });
}
