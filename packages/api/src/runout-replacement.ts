import type {
  FarmAction,
  FarmHooks,
  FarmRuntime,
  PrinterView,
  RunoutCheck,
  SpoolmanDirectory,
  SpoolStretch,
} from '@plastic-barrel/core';
import { runoutErrorG, viewOnActiveTool, viewOnTool } from '@plastic-barrel/core';

const TAP = 'runout-replacement';

export interface RunoutReplacementDeps {
  farm: Pick<FarmRuntime, 'view' | 'replaceSpool' | 'askSpoolReplaced' | 'settleSpoolQuestion'>;
  hooks: Pick<FarmHooks, 'runoutResumed' | 'spoolReplaced' | 'printerUpdated'>;
  spoolHistory: {
    list(filter: { printerId?: string; from?: Date }): Promise<SpoolStretch[]>;
  };
  farmActions: { since(locationId: string, from: Date): Promise<FarmAction[]> };
  curves: { runoutChecks(): Promise<RunoutCheck[]> };
  spoolman: Pick<SpoolmanDirectory, 'spools'>;
  /** The farm's weight of a full spool (`fullSpoolG`). */
  fullSpoolG: () => Promise<number>;
  onHookError: (error: unknown, tap: string) => void;
}

/**
 * Works out whether a spool was replaced when a print paused for a runout prints on (main design
 * 4.5.16): with nothing left on the spool that ran out, within its measurement error, the farm
 * records "spool replaced" itself; otherwise it asks. Any spool change of the printer answers the
 * question.
 */
export class RunoutReplacements {
  readonly #deps: RunoutReplacementDeps;
  readonly #chains = new Map<string, Promise<void>>();

  constructor(deps: RunoutReplacementDeps) {
    this.#deps = deps;
  }

  start(): void {
    const { hooks, farm } = this.#deps;
    hooks.runoutResumed.tapPromise(TAP, async ({ printerId, pausedSince }) => {
      void this.#enqueue(printerId, () => this.#resumed(printerId, pausedSince));
    });
    hooks.spoolReplaced.tapPromise(TAP, async ({ printerId }) => {
      void this.#enqueue(printerId, async () => {
        // A spool on another tool says nothing of the one asked about.
        const now = farm.view(printerId);
        if (now?.spoolQuestion?.tool != null && !otherSpool(now)) return;
        await farm.settleSpoolQuestion(printerId, 'spool_replaced');
      });
    });
    hooks.printerUpdated.tapPromise(TAP, async (view) => {
      if (!otherSpool(view)) return;
      void this.#enqueue(view.id, async () => {
        const now = farm.view(view.id);
        if (now !== null && otherSpool(now)) {
          await farm.settleSpoolQuestion(view.id, 'spool_replaced');
        }
      });
    });
  }

  /** Resolves once the work started so far has run. */
  async whenIdle(): Promise<void> {
    await Promise.all(this.#chains.values());
  }

  #enqueue(printerId: string, work: () => Promise<void>): Promise<void> {
    const tail = this.#chains.get(printerId) ?? Promise.resolve();
    const next = tail.then(work).catch((error: unknown) => this.#deps.onHookError(error, TAP));
    this.#chains.set(printerId, next);
    return next;
  }

  async #resumed(printerId: string, pausedSince: Date): Promise<void> {
    const { farm } = this.#deps;
    const printer = farm.view(printerId);
    if (printer === null) return;
    // The runout is the printing tool's (untracked filament per head design 6.4).
    const view = viewOnActiveTool(printer);
    const tool = (view.tools ?? []).length === 0 ? null : (view.snapshot.activeTool ?? 0);
    // Without tracking nobody knows the weight: ask whether the same filament is loaded, unless
    // the list or a spool changed since the pause began (untracked filament design 8.5).
    const untracked = view.untracked ?? null;
    if (untracked !== null) {
      if (untracked.changedAt.getTime() >= pausedSince.getTime()) return;
      if (await this.#changedSince(view, pausedSince, tool)) return;
      await farm.askSpoolReplaced(printerId, null, { untracked: true, tool });
      return;
    }
    const spool = view.spool;
    if (spool === null) return;
    if (await this.#changedSince(view, pausedSince, tool)) return;
    const fullSpoolG = await this.#deps.fullSpoolG();
    const { leftG, wholeG } = await this.#weights(spool);
    const checks = await this.#deps.curves.runoutChecks();
    const errorG = runoutErrorG(checks, spool, wholeG ?? fullSpoolG);
    if (leftG !== null && leftG <= errorG) {
      const replaced = await farm.replaceSpool(printerId, fullSpoolG, {
        userId: null,
        via: 'printer',
      });
      if (replaced?.ok === true) return;
    }
    await farm.askSpoolReplaced(printerId, spool.id, { tool });
  }

  /** Whether the farm heard of a spool change on the printer, or its tool, since the pause began. */
  async #changedSince(view: PrinterView, from: Date, tool: number | null): Promise<boolean> {
    const stretches = await this.#deps.spoolHistory.list({ printerId: view.id, from });
    const changed = stretches.some(
      (stretch) =>
        stretch.loadedAt.getTime() >= from.getTime() &&
        (tool === null || stretch.tool === null || stretch.tool === tool),
    );
    if (changed) return true;
    const actions = await this.#deps.farmActions.since(view.location.id, from);
    return actions.some(
      (action) => action.kind === 'spool_replaced' && action.printerId === view.id,
    );
  }

  /**
   * The weight left on the spool and the whole spool's: from the farm's Spoolman, which counts the
   * use right now (the printer's reading changes only with its spool), else the printer's reading.
   */
  async #weights(
    spool: NonNullable<PrinterView['spool']>,
  ): Promise<{ leftG: number | null; wholeG: number | null }> {
    if (spool.source === 'spoolman' && spool.id !== null) {
      const stock = (await this.#deps.spoolman.spools())?.find((s) => s.id === spool.id);
      if (stock !== undefined) {
        return {
          leftG: stock.remainingG,
          // Spoolman stops the weight left at zero, so used plus left is the whole spool.
          wholeG: stock.usedG + Math.max(0, stock.remainingG ?? 0),
        };
      }
    }
    return { leftG: spool.remainingG, wholeG: spool.initialG };
  }
}

/**
 * Whether the printer shows another spool than the one "Spool replaced?" asks about, or tracking
 * came back after "Same filament loaded?" was asked.
 */
function otherSpool(printer: PrinterView): boolean {
  const tool = printer.spoolQuestion?.tool;
  const view = tool == null ? printer : viewOnTool(printer, tool);
  if (view.spoolQuestion?.untracked === true) return (view.untracked ?? null) === null;
  const asked = view.spoolQuestion?.spoolId ?? null;
  const now = view.spool?.id ?? null;
  return asked !== null && now !== null && now !== asked;
}
