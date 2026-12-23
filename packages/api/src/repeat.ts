import {
  type Clock,
  type FarmRuntime,
  loadedSlots,
  type PlateVersion,
  type PrinterView,
  type SpoolmanDirectory,
  startHurdles,
  viewForSlots,
} from '@plastic-barrel/core';
import type {
  ColourRepository,
  PlateFileRepository,
  PlateRepository,
  PlateUploadRepository,
  PrinterModelRepository,
  PrintRunRepository,
} from '@plastic-barrel/db';
import type { OneOffStarts } from './one-off-start.ts';
import { screenPreparationHeat } from './preparation-heat.ts';
import type { PrintBlocks } from './print-blocks.ts';
import { type PrinterStarts, StartConflict } from './print-start.ts';
import type { RunoutSpool, StartRunout } from './spool-runout.ts';
import {
  filamentReasons,
  type HeadReasons,
  notifiedReasons,
  type StartCheckDeps,
  startChecks,
  startsPerTool,
  type ToolReasons,
  toolReasons,
  withShort,
} from './start-checks.ts';

/** Who asked for a repeat: the web opens the start dialog when it cannot start, the others are told. */
export type RepeatSource = 'web' | 'printer' | 'bot';

/**
 * What a repeat did: it started, or something stood in the way and nothing started. `reasons` are
 * codes: a start refusal (`bed_too_small`, `printing`, ...), `needs_check`, `not_cleared`,
 * `restart_waiting`, `filament_change_open`, `print_blocked`, `spool_unknown` (no spool is known on the printer),
 * `several_tools` (a plate for several tools on a printer that keeps one spool needs a person to pick
 * the spools), a spool warning (`not_linked`, `colour_refused`, `may_run_short`), `no_version` (the
 * run has no plate version), `file_gone` (the run's one-off file was deleted) or `start_failed` (an
 * unexpected error). `tools` says which head each reason about filament is about, on a printer that
 * keeps a spool per tool (untracked filament per head design 10.6).
 * `versionId` is null when no version could be named; `uploadId` names the one-off file of a run
 * that printed one.
 */
export type RepeatResult =
  | { started: true; runId: string }
  | {
      started: false;
      printerId: string;
      reasons: string[];
      versionId: string | null;
      uploadId?: string;
      tools?: NonNullable<ToolReasons['tools']>;
    };

export type RepeatProblem = 'printer_not_found' | 'repeat_no_version' | 'repeat_file_gone';

/** A repeat that cannot be asked for at all, as opposed to one that does not start. */
export class RepeatError extends Error {
  readonly code: RepeatProblem;
  readonly status: 404 | 409;

  constructor(code: RepeatProblem, status: 404 | 409, message: string) {
    super(message);
    this.name = 'RepeatError';
    this.code = code;
    this.status = status;
  }
}

export interface RepeatsDeps {
  farm: FarmRuntime;
  runs: PrintRunRepository;
  plates: PlateRepository;
  plateFiles: PlateFileRepository;
  uploads: PlateUploadRepository;
  models: PrinterModelRepository;
  colours: ColourRepository;
  spoolman: SpoolmanDirectory;
  densities: StartCheckDeps['densities'];
  printStarts: PrinterStarts;
  /** Starts the one-off file of a run that printed one (plain printing 5.4). */
  oneOffStarts: Pick<OneOffStarts, 'start'>;
  blocks: PrintBlocks;
  clock: Clock;
  /** The bed targets the farm holds on a printer, for the heat of a wait (rethink spec 7.3a). */
  bedTargets?: (printerId: string) => ReadonlyMap<string, number> | null;
  /** When each spool of a start runs out and whether to use it up or change it first (4.5.14). */
  startRunouts: (start: {
    view: PrinterView;
    version: PlateVersion;
    spools: ReadonlyMap<number, RunoutSpool>;
    orderId: string | null;
  }) => Promise<StartRunout[]>;
}

/**
 * The reasons a repeat stops for that a person can act on before going to the farm (notifications
 * plan R20): no spool known on the printer, a colour the order refuses, a run with no plate
 * version, a plate for several tools on a printer that keeps one spool. Passing reasons such as heating or a print block are not
 * among them.
 */
export const REPEAT_OBSTACLES = [
  'spool_unknown',
  'not_on_list',
  'colour_refused',
  'no_version',
  'several_tools',
] as const;
export type RepeatObstacle = (typeof REPEAT_OBSTACLES)[number];

/** What a repeat of a printer's last print would meet now, without starting anything. */
export interface RepeatOutlook {
  obstacles: RepeatObstacle[];
  /** The heads the obstacles are about, on a printer that keeps a spool per tool. */
  tools?: Array<{ tool: number; reasons: RepeatObstacle[] }>;
  /**
   * The runouts of a spool that may run short, each with its advice; empty when every spool
   * lasts. Such a spool stops a repeat only when the advice is to change it first.
   */
  runouts: StartRunout[];
}

const isObstacle = (reason: string): reason is RepeatObstacle =>
  (REPEAT_OBSTACLES as readonly string[]).includes(reason);

/**
 * Prints the plate that just printed again (M2c spec 6): an ordinary start of the run's version,
 * with the allocation a manual start would propose now. A repeat starts a real print, so it starts
 * only when nothing stands in the way, and never with an override: a refusal of the start, a
 * warning about the spool, a print block or a check the printer waits for each stop it, and the
 * reasons come back instead. The one exception is a spool that may run short: it stops a repeat
 * only when the runout advice is to change it first (notifications design 5.7), and never where
 * `repeatStopsOnShortSpool` is off. A power source with no free unit now does not stop it: the
 * repeat waits for power like any start. Nor does the heat of the printer's own preparation for a
 * print (`preparationHeat`, F139) on a printer with the quirk "Starting from the printer's screen
 * prepares the print": a Creality printer that runs "Cleared, repeat" from its screen heats and wipes the
 * nozzle first and leaves that heat on, and the repeat is the print it prepared for.
 */
export class Repeats {
  readonly #deps: RepeatsDeps;
  readonly #checks: ReturnType<typeof startChecks>;

  constructor(deps: RepeatsDeps) {
    this.#deps = deps;
    this.#checks = startChecks(deps);
  }

  /**
   * Repeats the printer's newest run that reached printing (a start that failed before it does not
   * count): its version, or the one-off file it printed while the farm keeps it. Throws
   * `RepeatError` for a printer that does not exist, as 409 `repeat_no_version` for a run with
   * neither, such as an external print, and as 409 `repeat_file_gone` for a run whose one-off file
   * was deleted. From the printer or the bot, a repeat that
   * does not start raises `repeat_not_started` with the reasons for `by`, or for everyone when
   * nobody is known; the web gets the reasons and opens the start dialog.
   */
  repeat(printerId: string, by: string | null, source: RepeatSource): Promise<RepeatResult> {
    return this.#repeat(printerId, by, source, true);
  }

  /**
   * The repeat of a plate that was just cleared with the outcome `repeat`. The plate is cleared
   * already, so a run with no version does not throw: it answers not started with the reason
   * `no_version`, or `file_gone` for a one-off file that was deleted, told as `repeat` tells it.
   */
  afterClear(printerId: string, by: string | null, source: RepeatSource): Promise<RepeatResult> {
    return this.#repeat(printerId, by, source, false);
  }

  async #repeat(
    printerId: string,
    by: string | null,
    source: RepeatSource,
    refuseNoVersion: boolean,
  ): Promise<RepeatResult> {
    const view = this.#deps.farm.view(printerId);
    if (view === null) throw new RepeatError('printer_not_found', 404, 'No such printer');
    const last = await this.#lastPrint(printerId);
    const versionId = last?.versionId ?? null;
    const preparing = await this.#preparationHeat(view);
    if (versionId === null && last?.uploadId !== undefined) {
      return this.#repeatOneOff(printerId, last.uploadId, by, source, refuseNoVersion, preparing);
    }
    if (versionId === null) {
      if (refuseNoVersion) {
        throw new RepeatError('repeat_no_version', 409, 'The last print has no plate version');
      }
      return this.notStarted(printerId, null, ['no_version'], by, source);
    }
    const version = await this.#deps.plates.version(versionId);
    const found = version === null ? null : await this.#plan(view, version, { preparing });
    if (version === null || found === null || found.reasons.length > 0) {
      const reasons = found?.reasons ?? ['no_file'];
      return this.notStarted(
        printerId,
        versionId,
        reasons,
        by,
        source,
        toolReasons(found?.heads ?? []),
      );
    }
    try {
      const slots = startsPerTool(view, version)
        ? (await this.#checks.toolSlots(view, version)).slots
        : loadedSlots(viewForSlots(view, version.slots).spool, version.slots.length);
      const runId = await this.#deps.printStarts.start({
        printerId,
        target: { kind: 'version', versionId },
        slots,
        by,
        via: source,
        overrideBlock: false,
        power: 'wait',
        ...(preparing ? { overPreparationHeat: true } : {}),
      });
      return { started: true, runId };
    } catch (error) {
      if (!(error instanceof StartConflict)) throw error;
      return this.notStarted(printerId, versionId, [error.code], by, source);
    }
  }

  /**
   * Starts the one-off file a run printed again, on the same printer, as a repeat starts a version:
   * the spool as loaded, no override, and every reason the spools give stops it (plain printing 5.4).
   */
  async #repeatOneOff(
    printerId: string,
    uploadId: string,
    by: string | null,
    source: RepeatSource,
    refuseGone: boolean,
    preparing: boolean,
  ): Promise<RepeatResult> {
    const upload = await this.#deps.uploads.get(uploadId);
    if (upload?.state !== 'one_off') {
      if (refuseGone) {
        throw new RepeatError(
          'repeat_file_gone',
          409,
          'The one-off file of the last print is gone',
        );
      }
      return this.notStarted(printerId, null, ['file_gone'], by, source, { uploadId });
    }
    const started = await this.#deps.oneOffStarts.start({
      printerId,
      uploadId,
      by,
      via: source,
      spoolChecks: true,
      ...(preparing ? { overPreparationHeat: true } : {}),
    });
    if (started.started) return started;
    const reasons = started.reasons.map((reason) =>
      reason === 'upload_not_one_off' ? 'file_gone' : reason,
    );
    const { tools } = started;
    return this.notStarted(printerId, null, reasons, by, source, {
      uploadId,
      ...(tools === undefined ? {} : { tools }),
    });
  }

  /**
   * Whether the heat on the printer now is its own preparation for a print (F139). Only on a printer
   * with the quirk "Starting from the printer's screen prepares the print" ticked (F213 design 7.10): elsewhere the
   * same console line proves nothing, and the heat stops a repeat as any stray heat does.
   */
  async #preparationHeat(view: PrinterView): Promise<boolean> {
    return screenPreparationHeat(this.#deps, view, (await this.#deps.runs.open(view.id)) !== null);
  }

  /** The printer's newest run that reached printing: the print a repeat prints again. */
  async #lastPrint(printerId: string) {
    const recent = await this.#deps.runs.list({ printerId, limit: 20 });
    return recent.find((run) => run.reachedAt.printing !== undefined);
  }

  /**
   * What a repeat of the printer's last print would meet now, without starting anything: the
   * obstacles a person can act on before going (R20) and the advice for a spool that may run short.
   * Read while the plate still waits, so a plate not yet cleared is no obstacle. A one-off file
   * says nothing; a printer that does not exist meets nothing.
   */
  async outlook(printerId: string): Promise<RepeatOutlook> {
    const view = this.#deps.farm.view(printerId);
    const none: RepeatOutlook = { obstacles: [], runouts: [] };
    if (view === null) return none;
    const last = await this.#lastPrint(printerId);
    if (last === undefined) return none;
    if (last.versionId === null) {
      return last.uploadId === undefined ? { obstacles: ['no_version'], runouts: [] } : none;
    }
    const version = await this.#deps.plates.version(last.versionId);
    if (version === null) return none;
    const planned = await this.#plan(view, version, { runoutsAlways: true });
    const tools = (toolReasons(planned.heads).tools ?? []).flatMap(({ tool, reasons }) => {
      const obstacles = reasons.filter(isObstacle);
      return obstacles.length === 0 ? [] : [{ tool, reasons: obstacles }];
    });
    return {
      obstacles: planned.reasons.filter(isObstacle),
      ...(tools.length === 0 ? {} : { tools }),
      runouts: planned.runouts,
    };
  }

  /**
   * What would start now and what stands in the way, read in the order a person reads the dialog.
   * With `runoutsAlways` the advice for a spool that may run short is worked out even where the
   * spool switch is off, for a person to read. With `preparing` the heat of the printer's own
   * preparation stands in the way no more than an idle printer does.
   */
  async #plan(
    printer: PrinterView,
    version: PlateVersion,
    options: { runoutsAlways?: boolean; preparing?: boolean } = {},
  ): Promise<{ reasons: string[]; heads: HeadReasons[]; runouts: StartRunout[] }> {
    const { colours, blocks, clock } = this.#deps;
    const view = viewForSlots(printer, version.slots);
    const printerId = view.id;
    const reasons: string[] = [...startHurdles(view)];
    const preparing = options.preparing === true;
    reasons.push(...(await this.#checks.versionRefusals(view, version.id, preparing)).refusals);
    const now = clock.now();
    if (blocks.schedule.at(printerId, now).blocking.length > 0) reasons.push('print_blocked');

    const profiles = await Promise.all(
      version.slots.map((slot) => colours.getProfile(slot.filamentProfileId)),
    );
    const { heads, short, spools } = filamentReasons(
      printer,
      version,
      profiles.filter((profile) => profile !== null),
      await this.#checks.densityOn(printerId),
    );
    // A person who watches the spools may let a repeat go ahead on a spool that may run short.
    const stopsOnShort =
      this.#deps.farm.printerSettings(printerId)?.repeatStopsOnShortSpool.value !== 'off';
    let runouts: StartRunout[] = [];
    if (short.length > 0 && (stopsOnShort || options.runoutsAlways === true)) {
      runouts = await this.#deps.startRunouts({ view, version, spools, orderId: null });
    }
    // A spool is used up when the advice says so for its slot; a runout the farm cannot place keeps
    // the old rule and stops the repeat (notifications design 5.7).
    const stopping = short.filter(
      ({ slot }) => !runouts.some((runout) => runout.slot === slot && runout.advice === 'leave_it'),
    );
    const stopped = stopsOnShort ? withShort(heads, stopping) : heads;
    reasons.push(...stopped.flatMap((head) => head.reasons));
    return { reasons: [...new Set(reasons)], heads: stopped, runouts };
  }

  /** The answer of a repeat that did not start; raises `repeat_not_started` unless the web asked. */
  async notStarted(
    printerId: string,
    versionId: string | null,
    reasons: string[],
    by: string | null,
    source: RepeatSource,
    about: { uploadId?: string } & ToolReasons = {},
  ): Promise<RepeatResult> {
    if (source !== 'web') {
      const { farm } = this.#deps;
      const name = farm.view(printerId)?.name ?? '';
      await farm.announce(
        'repeat_not_started',
        notifiedReasons(reasons, about.tools).join(','),
        by === null
          ? { recipientIds: null, toGroupChats: true }
          : { recipientIds: [by], toGroupChats: false },
        { printer: { id: printerId, name }, actorId: by },
      );
    }
    return {
      started: false,
      printerId,
      reasons,
      versionId,
      ...about,
    };
  }
}
