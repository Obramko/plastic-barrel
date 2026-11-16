import {
  type Clock,
  type DecisionLog,
  type DispatchJobFactory,
  effectiveSettings,
  type FarmHooks,
  type FarmRuntime,
  type ReservationStore,
  SchedulerConflictError,
  type SchedulerEvent,
  SchedulerLoop,
  type SchedulerMode,
} from '@plastic-barrel/core';
import type { PrintBlocks } from './print-blocks.ts';
import type { SchedulerInputs } from './scheduler-input.ts';
import { stateOf } from './scheduler-input.ts';
import type { SettingsService } from './settings.ts';
import type { ShiftEndQuestions } from './shift-end-questions.ts';

const TAP = 'scheduler-loop';

export interface SchedulerLoopWiring {
  farm: Pick<FarmRuntime, 'views'>;
  hooks: FarmHooks;
  clock: Clock;
  settings: Pick<SettingsService, 'farm' | 'onChange'>;
  schedulerInputs: Pick<SchedulerInputs, 'snapshot'>;
  reservations: ReservationStore;
  decisionLog: DecisionLog;
  blocks: Pick<PrintBlocks, 'schedule'>;
  /** The dispatch jobs the loop hands due reservations to in the mode `on` (M3 plan Task 7.4). */
  jobs: DispatchJobFactory;
  onError: (error: unknown) => void;
  /** The questions until when a person on site stays; without them the scheduler asks nothing. */
  shiftEnds?: ShiftEndQuestions;
  /** Tells where a confirmation from a printer found nothing waiting there. */
  onRefused?: (printerId: string, reason: string) => void;
}

/** A printer's state as the engine sees it, reduced to what makes it decide again. */
function stateKey(state: ReturnType<typeof stateOf>): string {
  return state.kind === 'unavailable' ? `unavailable:${state.reason}` : state.kind;
}

/**
 * The scheduler's loop on the running farm (M3 plan Task 7.3), in the mode of the farm setting
 * `schedulerMode`. It decides again on every farm event that changes the picture: a plate cleared,
 * a run that changed, a printer whose state changed for the engine, an order, stock, a queue, a
 * spool, power, presence, a print block or a setting. Only in the mode `on`, which a person sets,
 * does it hand reservations to dispatch jobs that heat beds and start prints (Task 7.4).
 */
export async function createSchedulerLoop(wiring: SchedulerLoopWiring): Promise<{
  loop: SchedulerLoop;
  /** Takes the farm's mode now and waits for the decision run that saw it. */
  syncMode: () => Promise<void>;
  close: () => Promise<void>;
}> {
  const { hooks, settings, clock } = wiring;
  const modeOf = async (): Promise<SchedulerMode> =>
    effectiveSettings(await settings.farm(), {}).schedulerMode;
  let mode = await modeOf();
  const loop = new SchedulerLoop({
    clock,
    input: { snapshot: async () => (await wiring.schedulerInputs.snapshot()).input },
    reservations: wiring.reservations,
    log: wiring.decisionLog,
    mode: () => mode,
    jobs: wiring.jobs,
    onError: wiring.onError,
    hooks,
    ...(wiring.shiftEnds === undefined ? {} : { shiftEnd: wiring.shiftEnds }),
  });
  const shiftEnds = wiring.shiftEnds;
  if (shiftEnds !== undefined) {
    loop.onDecided((decisions, decidedMode) => {
      shiftEnds
        .update(loop.shiftEnds(), decisions, loop.input(), decidedMode)
        .catch(wiring.onError);
    });
  }
  // A hook's caller must not wait for a decision run; the loop gathers the events itself.
  const poke = (event: SchedulerEvent) => {
    void loop.poke(event);
  };
  hooks.plateCleared.tapPromise(TAP, async ({ printers }) => {
    for (const printer of printers) poke({ kind: 'plate_cleared', printerId: printer.id });
  });
  hooks.runChanged.tapPromise(TAP, async (change) => {
    // Upload progress changes nothing the engine reads.
    if (change.upload !== undefined) return;
    poke({
      kind: 'run_changed',
      ...(change.printerId === null ? {} : { printerId: change.printerId }),
    });
  });
  hooks.externalPrintAdopted.tapPromise(TAP, async ({ printerId }) =>
    poke({ kind: 'external_print_adopted', printerId }),
  );
  hooks.orderChanged.tapPromise(TAP, async () => poke({ kind: 'order_changed' }));
  hooks.stockChanged.tapPromise(TAP, async () => poke({ kind: 'stock_changed' }));
  hooks.queueChanged.tapPromise(TAP, async () => poke({ kind: 'queue_changed' }));
  hooks.spoolReplaced.tapPromise(TAP, async ({ printerId }) =>
    poke({ kind: 'spool_replaced', printerId }),
  );
  hooks.powerChanged.tapPromise(TAP, async () => poke({ kind: 'power_changed' }));
  hooks.powerFreed.tapPromise(TAP, async () => poke({ kind: 'power_freed' }));
  hooks.presenceChanged.tapPromise(TAP, async ({ change }) =>
    poke({ kind: 'presence_changed', ...(change === null ? {} : { presenceChange: change }) }),
  );
  hooks.blockChanged.tapPromise(TAP, async () => poke({ kind: 'block_changed' }));
  // Someone at the printer ran `PB_START_CONFIRM`: it confirms the start that waits there, for this
  // print only, and with no person behind it. A printer with nothing waiting has nothing to confirm.
  hooks.startConfirmedAtPrinter.tapPromise(TAP, async ({ printerId }) => {
    await loop.confirmStart(printerId, null).catch((error: unknown) => {
      if (error instanceof SchedulerConflictError) {
        wiring.onRefused?.(printerId, error.message);
        return;
      }
      wiring.onError(error);
    });
  });
  const stopBlocks = wiring.blocks.schedule.onChange((printerId) =>
    poke({ kind: 'block_boundary', ...(printerId === null ? {} : { printerId }) }),
  );
  // A printer update comes with every reading; only a change of the engine's state is news.
  const states = new Map<string, string>();
  for (const view of wiring.farm.views()) states.set(view.id, stateKey(stateOf(view, clock.now())));
  hooks.printerUpdated.tapPromise(TAP, async (view) => {
    const key = stateKey(stateOf(view, clock.now()));
    if (states.get(view.id) === key) return;
    states.set(view.id, key);
    poke({ kind: 'printer_changed', printerId: view.id });
  });
  hooks.printerRemoved.tapPromise(TAP, async ({ id }) => {
    states.delete(id);
    poke({ kind: 'printer_changed', printerId: id });
  });
  const stopSettings = settings.onChange(() => {
    void modeOf()
      .then((next) => {
        mode = next;
        poke({ kind: 'settings_changed' });
      })
      .catch(wiring.onError);
  });
  return {
    loop,
    syncMode: async () => {
      mode = await modeOf();
      await loop.poke({ kind: 'settings_changed' });
    },
    close: async () => {
      stopSettings();
      stopBlocks();
      await loop.stop();
    },
  };
}
