import {
  type ArmedRestart,
  type Clock,
  type ControlActor,
  type FarmHooks,
  type FarmRuntime,
  type KlipperRestartKind,
  type PrinterView,
  restartDue,
} from '@plastic-barrel/core';
import type { PrinterLogRepository } from '@plastic-barrel/db';
import { type PrinterStarts, StartConflict } from './print-start.ts';

const TAP = 'restart-after-print';

/** How often armed restarts are looked at besides each printer update: a lock let go sends none. */
const DEFAULT_CHECK_MS = 5_000;

export interface RestartAfterPrintDeps {
  farm: Pick<FarmRuntime, 'view' | 'views' | 'armRestart' | 'disarmRestart'>;
  hooks: Pick<FarmHooks, 'printerUpdated'>;
  printStarts: Pick<PrinterStarts, 'restartFree'>;
  printerLog: Pick<PrinterLogRepository, 'addEvent'>;
  clock: Pick<Clock, 'now'>;
  /** Whether this server may write to the printer; a restart waits while it may not. */
  writesAllowed: (printerId: string) => Promise<boolean>;
  onHookError: (error: unknown, source: string) => void;
  checkMs?: number;
}

/**
 * Restarts a printer once it is free, when a person asked for it (F208). The farm never arms one by
 * itself. Armed, the printer takes no new start; once no print runs or is paused and nothing holds
 * the printer, the restart goes and the printer log says so. A restart the printer did not take is
 * not tried again: the log says it failed and starts go on.
 */
export class RestartAfterPrint {
  readonly #deps: RestartAfterPrintDeps;
  /** Printers whose restart is on its way, so a second update does not send another. */
  readonly #running = new Map<string, Promise<void>>();
  #timer: ReturnType<typeof setInterval> | null = null;
  #stopped = false;

  constructor(deps: RestartAfterPrintDeps) {
    this.#deps = deps;
  }

  /** Follows the printers' updates and looks at the armed restarts every few seconds. */
  start(): void {
    this.#deps.hooks.printerUpdated.tapPromise(TAP, async (view) => {
      // Not awaited: the restart and the farm's update of its own runtime wait for this update.
      this.#consider(view);
    });
    this.#timer = setInterval(() => this.tick(), this.#deps.checkMs ?? DEFAULT_CHECK_MS);
    this.tick();
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    if (this.#timer !== null) clearInterval(this.#timer);
    this.#timer = null;
    await this.whenIdle();
  }

  /** Looks at every printer with a restart armed. */
  tick(): void {
    for (const view of this.#deps.farm.views()) this.#consider(view);
  }

  /** Resolves once no restart is on its way. */
  async whenIdle(): Promise<void> {
    while (this.#running.size > 0) await Promise.allSettled([...this.#running.values()]);
  }

  /**
   * A person's press: restarts the printer at once when it is free, else arms the restart, in place
   * of one armed before. Rejects when the printer did not take a restart sent at once.
   */
  async arm(
    printerId: string,
    kind: KlipperRestartKind,
    by: ControlActor,
  ): Promise<{ restarted: boolean }> {
    const { farm, printStarts, clock } = this.#deps;
    const view = farm.view(printerId);
    if (view === null) throw new Error(`Unknown printer ${printerId}`);
    if (restartDue(view.snapshot) && (view.restartAfterPrint ?? null) === null) {
      if ((await printStarts.restartFree(printerId, kind)) === 'restarted') {
        const condition = kind === 'firmware' ? 'firmware_restart' : 'klipper_restart';
        await this.#log(printerId, { condition, subject: by.name, by });
        return { restarted: true };
      }
    }
    const armed: ArmedRestart = { kind, userId: by.userId, name: by.name, since: clock.now() };
    await farm.armRestart(printerId, armed);
    await this.#log(printerId, { condition: 'restart_armed', subject: by.name, message: kind, by });
    const now = farm.view(printerId);
    if (now !== null) this.#consider(now);
    return { restarted: false };
  }

  /** Takes an armed restart back; nothing happens when none waits. */
  async disarm(printerId: string, by: ControlActor): Promise<void> {
    const taken = await this.#deps.farm.disarmRestart(printerId);
    if (taken === null) return;
    await this.#log(printerId, {
      condition: 'restart_disarmed',
      subject: by.name,
      message: taken.kind,
      by,
    });
  }

  #consider(view: PrinterView): void {
    const armed = view.restartAfterPrint ?? null;
    if (this.#stopped || armed === null || this.#running.has(view.id)) return;
    if (!restartDue(view.snapshot)) return;
    const running = this.#restart(view.id, armed.kind).finally(() => {
      this.#running.delete(view.id);
    });
    this.#running.set(view.id, running);
  }

  async #restart(printerId: string, kind: KlipperRestartKind): Promise<void> {
    const { farm, printStarts, onHookError } = this.#deps;
    try {
      if (!(await this.#deps.writesAllowed(printerId))) return;
      let failed = false;
      try {
        if ((await printStarts.restartFree(printerId, kind)) === 'busy') return;
      } catch (error) {
        // Something took the printer between the look and the lock: the next look tries again.
        if (error instanceof StartConflict) return;
        onHookError(error, TAP);
        failed = true;
      }
      const armed = await farm.disarmRestart(printerId);
      await this.#log(printerId, {
        condition: 'restart_after_print',
        subject: armed?.name ?? null,
        message: kind,
        failed,
      });
    } catch (error) {
      onHookError(error, TAP);
    }
  }

  async #log(
    printerId: string,
    event: Parameters<PrinterLogRepository['addEvent']>[1],
  ): Promise<void> {
    await this.#deps.printerLog
      .addEvent(printerId, event, this.#deps.clock.now())
      .catch((error: unknown) => this.#deps.onHookError(error, TAP));
  }
}
