import {
  type ActionVia,
  type Clock,
  type FarmRuntime,
  fileStartRefusals,
  loadedSlots,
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
import type { PrintBlocks } from './print-blocks.ts';
import { type PrinterStarts, StartConflict } from './print-start.ts';
import {
  filamentReasons,
  oneOffReading,
  type StartCheckDeps,
  startChecks,
  startsPerTool,
  type ToolReasons,
  toolReasons,
  withShort,
} from './start-checks.ts';

export interface OneOffStartsDeps {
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
  blocks: PrintBlocks;
  clock: Clock;
}

/** A start of a one-off file with nobody at the start dialog, and the person or channel it names. */
export interface OneOffStartRequest {
  printerId: string;
  uploadId: string;
  /** Who the run names as the one who started it; null for nobody by name. */
  by: string | null;
  /** Where the start came from: an action channel, or `slicer` for a file sent with a printer chosen. */
  via: ActionVia | 'slicer';
  /**
   * Whether what the farm knows of the spools stops the start, as it stops a repeat (M2c spec 6): a
   * file for several tools on a printer that keeps one spool (`several_tools`), no known spool
   * (`spool_unknown`), a filament not linked (`not_linked`) and a spool that may run short (`may_run_short`, unless the printer's
   * `repeatStopsOnShortSpool` is off). Left out, the spools are a person's to watch, as in the slicer
   * window (plain printing 3.2).
   */
  spoolChecks?: boolean;
  /**
   * The heat on the printer is its own preparation for a print (`preparationHeat`, F139), which
   * stops the start no more than an idle printer would.
   */
  overPreparationHeat?: boolean;
}

/**
 * What became of the start: the new run, or why nothing started, as codes: `printer_not_found`,
 * `upload_not_one_off`, a hurdle (`needs_check`, `not_cleared`, `restart_waiting`, `filament_change_open`), a start
 * refusal (`other_profile`, `one_off_pause_change`, `printing`, `heating`, ...), `print_blocked`, a
 * spool reason of `spoolChecks` or a start conflict such as `start_in_progress`. `tools` says which
 * head each spool reason is about, on a printer that keeps a spool per tool.
 */
export type OneOffStartResult =
  | { started: true; runId: string }
  | ({ started: false; reasons: string[] } & ToolReasons);

/**
 * Starts a one-off file the farm keeps on a printer with no person at the start dialog (plain
 * printing 3.5, 5.4): the spools as loaded, no allocation and no override. A print block in force
 * refuses it, stray heat refuses it unless it is the printer's own preparation
 * (`overPreparationHeat`), and a full power budget makes the run wait for power. A slicer
 * that sent the file with a printer chosen and a repeat of a one-off run start this way.
 */
export class OneOffStarts {
  readonly #deps: OneOffStartsDeps;
  readonly #checks: ReturnType<typeof startChecks>;

  constructor(deps: OneOffStartsDeps) {
    this.#deps = deps;
    this.#checks = startChecks(deps);
  }

  async start(request: OneOffStartRequest): Promise<OneOffStartResult> {
    const { farm, uploads, colours, printStarts } = this.#deps;
    const { printerId, uploadId, by, via } = request;
    const printer = farm.view(printerId);
    if (printer === null) return { started: false, reasons: ['printer_not_found'] };
    const upload = await uploads.get(uploadId);
    if (upload?.state !== 'one_off') return { started: false, reasons: ['upload_not_one_off'] };
    const version = await oneOffReading(this.#deps, upload);
    const view = viewForSlots(printer, version.slots);
    const reasons: string[] = [...startHurdles(view)];
    const preparing = request.overPreparationHeat === true;
    reasons.push(...(await this.#checks.uploadRefusals(view, upload, preparing)).refusals);
    if (this.#blocked(printerId)) reasons.push('print_blocked');
    let about: ToolReasons = {};
    if (request.spoolChecks === true) {
      const { heads, short } = filamentReasons(
        printer,
        version,
        await colours.listProfiles(),
        await this.#checks.densityOn(printerId),
      );
      const stopsOnShort = farm.printerSettings(printerId)?.repeatStopsOnShortSpool.value !== 'off';
      const stopped = stopsOnShort ? withShort(heads, short) : heads;
      reasons.push(...stopped.flatMap((head) => head.reasons));
      about = toolReasons(stopped);
    }
    if (reasons.length > 0) return { started: false, reasons: [...new Set(reasons)], ...about };
    const slots = startsPerTool(printer, version)
      ? (await this.#checks.toolSlots(view, version)).slots
      : loadedSlots(view.spool, version.slots.length);
    try {
      const runId = await printStarts.start({
        printerId,
        target: { kind: 'upload', uploadId },
        slots,
        by,
        via,
        overrideBlock: false,
        power: 'wait',
        ...(preparing ? { overPreparationHeat: true } : {}),
      });
      return { started: true, runId };
    } catch (error) {
      if (error instanceof StartConflict) {
        return {
          started: false,
          reasons: [error.code === 'not_found' ? 'upload_not_one_off' : error.code],
        };
      }
      throw error;
    }
  }

  /**
   * What stops any one-off file on the printer now, before the file is known (plain printing 3.2):
   * the hurdles, the printer's own refusals and a print block in force, in the order `start` gives
   * them; `printer_not_found` for no such printer. What the file itself needs (its profile, bed and
   * tools) is checked at the start.
   */
  async printerRefusals(printerId: string): Promise<string[]> {
    const view = this.#deps.farm.view(printerId);
    if (view === null) return ['printer_not_found'];
    const open = await this.#deps.runs.open(printerId);
    const reasons: string[] = [
      ...startHurdles(view),
      ...fileStartRefusals({ view, openRun: open !== null }),
    ];
    if (this.#blocked(printerId)) reasons.push('print_blocked');
    return reasons;
  }

  #blocked(printerId: string): boolean {
    const { blocks, clock } = this.#deps;
    return blocks.schedule.at(printerId, clock.now()).blocking.length > 0;
  }
}
