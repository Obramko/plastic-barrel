import {
  type BlockSchedule,
  type Clock,
  type DispatchJob,
  type DispatchJobEnd,
  type DispatchJobFactory,
  dispatchRefusal,
  type FarmHooks,
  type FarmRuntime,
  loadedSlots,
  type Reservation,
  type ReservationStore,
  type SchedulerPlate,
  takenFromScheduler,
} from '@plastic-barrel/core';
import type { PlateRepository } from '@plastic-barrel/db';
import type { MoonrakerDispatcher } from './dispatcher.ts';
import { type PrinterStarts, type ScheduledStep, ScheduledStop } from './print-start.ts';

const TAP = 'dispatch-jobs';
const PREHEAT_BLOCKED = 'a print block allows no pre-heat now';

export interface DispatchJobsDeps {
  farm: Pick<FarmRuntime, 'view'>;
  hooks: Pick<FarmHooks, 'beforeStart' | 'printerUpdated' | 'printerRemoved'>;
  printStarts: Pick<PrinterStarts, 'startScheduled'>;
  dispatcher: Pick<MoonrakerDispatcher, 'ourBedTargets' | 'offAfterRestart'>;
  blocks: Pick<BlockSchedule, 'at' | 'printFits' | 'onChange'>;
  reservations: Pick<ReservationStore, 'markPreheatSent'>;
  plates: Pick<PlateRepository, 'version'>;
  clock: Clock;
  /** A job that failed in an unexpected way; the job ends and holds its printer for a person. */
  onError: (error: unknown) => void;
}

/**
 * The scheduler's dispatch jobs (M3 plan Task 7.4): each takes one reservation from its pre-heat to
 * a running print through the farm's own start sequence (`PrinterStarts.startScheduled`), under the
 * printer's lock that a person's start shares. Before every command it checks the printer again:
 * auto mode, no check to do, online, plate cleared, nothing running and no heat it did not set
 * (`dispatchRefusal`); before it opens the run, a guard's veto; before the run and the pre-heat,
 * that blocks allow a pre-heat; right before the print, that no block is in force and the plate
 * still ends before the next one plus its overrun, less the margin (C2).
 *
 * A job does not wait for its next command to see that the printer was taken from it: when a person
 * switches the printer to manual or out of service, a check is latched on it, it is removed, or a
 * print block that allows no pre-heat takes force, the job stops at once. Until the print is sent
 * that ends the run `cancelled`, switches off the bed targets the farm set and gives the power
 * claim back, as a refusal at the next command would.
 *
 * The scheduler loop calls it only in the mode `on`.
 */
export class DispatchJobs implements DispatchJobFactory {
  readonly #deps: DispatchJobsDeps;
  /** The jobs under way, by printer. */
  readonly #running = new Map<string, AbortController>();
  readonly #stopBlocks: () => void;

  constructor(deps: DispatchJobsDeps) {
    this.#deps = deps;
    deps.hooks.printerUpdated.tapPromise(TAP, async (view) => this.#recheck(view.id));
    deps.hooks.printerRemoved.tapPromise(TAP, async ({ id }) => this.#recheck(id));
    this.#stopBlocks = deps.blocks.onChange((printerId) => {
      if (printerId !== null) this.#recheck(printerId);
      else for (const id of [...this.#running.keys()]) this.#recheck(id);
    });
  }

  /** Stops listening for changes of printers and blocks; jobs under way go on. */
  close(): void {
    this.#stopBlocks();
  }

  start(
    reservation: Reservation,
    plate: SchedulerPlate,
    done: (end: DispatchJobEnd) => void,
  ): DispatchJob {
    const control = new AbortController();
    const { printerId } = reservation;
    this.#running.set(printerId, control);
    this.#run(reservation, plate, control.signal)
      .finally(() => {
        if (this.#running.get(printerId) === control) this.#running.delete(printerId);
      })
      .then(done, (error: unknown) => {
        this.#deps.onError(error);
        done({
          kind: 'failed',
          reason: error instanceof Error ? error.message : String(error),
          retry: 'after_clear',
        });
      });
    return { abort: (reason) => control.abort(reason) };
  }

  /**
   * Stops the printer's job at once when the printer is no longer the scheduler's, or a block that
   * allows no pre-heat is in force on it. The job ends as its own check would have ended it.
   */
  #recheck(printerId: string): void {
    const control = this.#running.get(printerId);
    if (control === undefined || control.signal.aborted) return;
    const { farm, blocks, clock } = this.#deps;
    const taken = takenFromScheduler(farm.view(printerId));
    if (taken !== null) {
      control.abort(new ScheduledStop(`the printer is not ready: ${taken}`));
      return;
    }
    if (!blocks.at(printerId, clock.now()).preheatAllowed) {
      control.abort(new ScheduledStop(PREHEAT_BLOCKED));
    }
  }

  /**
   * After a restart, a reservation whose pre-heat was sent and that no print took over: switches
   * off the beds still at the targets that pre-heat set, once the printer is back and idle (H11).
   */
  async interrupted(reservation: Reservation): Promise<void> {
    const version = await this.#deps.plates.version(reservation.versionId);
    const bedTempC = version?.bedTempC ?? null;
    if (bedTempC === null || bedTempC <= 0) return;
    await this.#deps.dispatcher.offAfterRestart(reservation.printerId, bedTempC);
  }

  async #run(
    reservation: Reservation,
    plate: SchedulerPlate,
    signal: AbortSignal,
  ): Promise<DispatchJobEnd> {
    const { printerId } = reservation;
    const { farm, printStarts, reservations, clock } = this.#deps;
    const view = farm.view(printerId);
    const end = await printStarts.startScheduled(
      {
        printerId,
        plate,
        allocation: reservation.allocation,
        leadOrderId: reservation.orderId,
        slots: loadedSlots(view?.spool ?? null, plate.slots.length),
        check: (step) => this.#check(reservation, step),
        preheatSent: async () => {
          await reservations.markPreheatSent(printerId, clock.now());
        },
      },
      signal,
    );
    if (end.kind === 'no_run') {
      return {
        kind: 'failed',
        reason: 'the lead order no longer needs the plate',
        retry: 'after_tick',
      };
    }
    return end;
  }

  /** Throws `ScheduledStop` when the printer may not take the command of `step` now. */
  async #check(reservation: Reservation, step: ScheduledStep): Promise<void> {
    const { farm, dispatcher, blocks, hooks, clock } = this.#deps;
    const { printerId } = reservation;
    if (reservation.awaitsConfirmation && reservation.confirmedAt === null) {
      throw new ScheduledStop('the start awaits a confirmation');
    }
    const view = farm.view(printerId);
    const refusal = dispatchRefusal(view, dispatcher.ourBedTargets(printerId), step);
    if (refusal !== null) throw new ScheduledStop(`the printer is not ready: ${refusal}`);
    const now = clock.now();
    if (step === 'open' && view !== null) {
      const verdict = await hooks.beforeStart.promise({ printer: view });
      if (verdict !== undefined) throw new ScheduledStop(`a guard vetoed: ${verdict.reason}`);
    }
    if ((step === 'open' || step === 'preheat') && !blocks.at(printerId, now).preheatAllowed) {
      throw new ScheduledStop(PREHEAT_BLOCKED);
    }
    if (step === 'start') {
      const lengthMs = Math.max(0, reservation.endsAt.getTime() - reservation.printAt.getTime());
      if (!blocks.printFits(printerId, now, new Date(now.getTime() + lengthMs))) {
        throw new ScheduledStop('the plate no longer ends in time for a print block');
      }
    }
  }
}
