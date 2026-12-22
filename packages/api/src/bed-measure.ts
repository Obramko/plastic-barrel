import {
  automaticGuard,
  type BedLevelSettings,
  type BedRunRequest,
  type BedRunView,
  type BedStep,
  type Clock,
  expectedDurationS,
  type FarmHooks,
  type FarmRuntime,
  type MeasurementSchedule,
  manualGuard,
  type PowerGate,
  type PrinterAdapter,
  type PrinterView,
  type RunGuard,
  runBedMeasurement,
} from '@plastic-barrel/core';
import type { BedMeasurementRepository } from '@plastic-barrel/db';
import type { HeaterWrites } from './heat-watch.ts';
import type { PrintBlocks } from './print-blocks.ts';
import type { PrinterStarts } from './print-start.ts';

/** The points of a mesh taken when the printer has measured none yet, for the time it takes. */
const DEFAULT_POINTS = 25;

/** Why the farm refused to start a manual bed measurement (bed level 5.9). */
export type BedMeasureRefusal =
  | 'printer_not_found'
  | 'unavailable'
  | 'not_ready'
  | 'awaiting_clear'
  | 'running'
  | 'busy'
  | 'out_of_service_unconfirmed'
  | 'print_block_unconfirmed';

/** A manual bed measurement the farm refused before it sent anything. */
export class BedMeasurementRefused extends Error {
  readonly reason: BedMeasureRefusal;
  /** With `print_block_unconfirmed`: the blocks a person must name to measure anyway. */
  readonly blocks: Array<{ id: string; note: string; endsAt: Date | null }>;

  constructor(
    reason: BedMeasureRefusal,
    blocks: Array<{ id: string; note: string; endsAt: Date | null }> = [],
  ) {
    super(reason);
    this.name = 'BedMeasurementRefused';
    this.reason = reason;
    this.blocks = blocks;
  }
}

export interface BedMeasureDeps {
  farm: Pick<FarmRuntime, 'view' | 'noteBedRun' | 'recordBedMeasurement' | 'latchNeedsCheck'> & {
    adapter(id: string): Pick<PrinterAdapter, 'runBedStep' | 'bedMesh'> | null;
  };
  /** The printer's resolved bed level settings; null for an unknown printer. */
  settings(printerId: string): BedLevelSettings | null;
  /** The printer's lock: a person's action, a start and a measurement never overlap. */
  printStarts: Pick<PrinterStarts, 'withLock' | 'conflict'>;
  power: PowerGate;
  /** Until when the farm holds its heat on a printer whose Klipper has just started. */
  heatHeldUntil?(printerId: string): Date | null;
  /** How many times the farm has seen the printer's Klipper go away. */
  klipperRestarts?(printerId: string): number;
  clock: Clock;
  sleep?(ms: number, signal: AbortSignal): Promise<void>;
  onHookError(error: unknown, tap: string): void;
  /** Tells when a printer is back, so heat a run could not switch off goes off then. */
  hooks?: Pick<FarmHooks, 'printerUpdated'>;
  /** The printers' measurements, for when the next one is due; no automatic runs without them. */
  bedMeasurements?: Pick<BedMeasurementRepository, 'latestMeshes' | 'recentDurationsS'>;
  /** Print blocks, for the guard of automatic runs; none forbid without them. */
  blocks?: Pick<PrintBlocks, 'schedule' | 'featureOn'>;
  /** The heater records, for the heat a run sets and takes off; nothing is recorded without them. */
  heat?: Pick<HeaterWrites, 'wrote'>;
}

/** Waits `ms`, or rejects with the signal's reason once it aborts. */
function sleepFor(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    }, ms);
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener('abort', stop, { once: true });
  });
}

/** The printer the guard reads, from its view: the view's state tells a plate to clear. */
function runState(view: PrinterView) {
  return {
    snapshot: view.snapshot,
    runtime: {
      mode: view.mode,
      needsCheck: view.needsCheck,
      plateCleared: view.state !== 'awaiting_clear',
    } as Parameters<typeof manualGuard>[0]['runtime'],
  };
}

/** The heater targets a step sets: the heat it turns on, or 0 for each heater it switches off. */
function heaterWrites(step: BedStep): Array<{ heater: string; targetC: number }> {
  if (step.kind === 'heat') return step.heaters.map(({ id, targetC }) => ({ heater: id, targetC }));
  if (step.kind === 'off') return step.heaterIds.map((heater) => ({ heater, targetC: 0 }));
  return [];
}

/** The middle of the bed by the printer's axis limits; null when they are not known. */
function centreOf(view: PrinterView): { x: number; y: number } | null {
  const limits = view.snapshot.axisLimits;
  if (limits === null) return null;
  return { x: (limits.minX + limits.maxX) / 2, y: (limits.minY + limits.maxY) / 2 };
}

/**
 * Controlled bed measurements, on request (bed level 5.9) and by the farm itself (6.2): the refusals
 * before anything is sent, the run in the background under the printer's lock, a cancel, and the
 * result stored by the farm.
 */
export class BedMeasureRuns {
  readonly #deps: BedMeasureDeps;
  readonly #running = new Map<string, { cancel: AbortController; done: Promise<void> }>();
  /** Heat a run turned on and could not switch off: the target it set, by heater, by printer. */
  readonly #owed = new Map<string, Map<string, number>>();

  constructor(deps: BedMeasureDeps) {
    this.#deps = deps;
    deps.hooks?.printerUpdated.tapPromise('bed-measure', async (view) => {
      await this.#payOwed(view);
    });
  }

  /**
   * Switches off the heat a run left on while the printer was out of reach (bed level 5.8), once it
   * is back, ready and prints nothing: only heaters still at the target the run set, so heat a
   * person set since stays.
   */
  async #payOwed(view: PrinterView): Promise<void> {
    const owed = this.#owed.get(view.id);
    if (owed === undefined || this.#running.has(view.id)) return;
    const { snapshot } = view;
    if (snapshot.connection !== 'online' || snapshot.klippy !== 'ready') return;
    this.#owed.delete(view.id);
    if (snapshot.job.state === 'printing' || snapshot.job.state === 'paused') return;
    const heaterIds = snapshot.heaters
      .filter((heater) => owed.get(heater.id) === heater.target && heater.target > 0)
      .map((heater) => heater.id);
    if (heaterIds.length === 0) return;
    const adapter = this.#deps.farm.adapter(view.id);
    if (adapter?.runBedStep === undefined) return;
    try {
      await this.#sent(view, { kind: 'off', heaterIds }, adapter.runBedStep.bind(adapter));
    } catch (error) {
      this.#deps.onHookError(error, 'bed-measure');
    }
  }

  /**
   * Sends one step of a run and records the heat it set in the heater records, like any other
   * command to a heater; `before` is the printer as the farm saw it before the step. A record that
   * fails never fails the step.
   */
  async #sent(
    before: PrinterView | null,
    step: BedStep,
    send: (step: BedStep) => Promise<void>,
  ): Promise<void> {
    await send(step);
    const writes = heaterWrites(step);
    if (before === null || writes.length === 0 || this.#deps.heat === undefined) return;
    try {
      await this.#deps.heat.wrote(before, writes, 'bed_measurement', null);
    } catch (error) {
      this.#deps.onHookError(error, 'bed-measure');
    }
  }

  /**
   * Starts a manual measurement and resolves once it is under way; rejects with
   * `BedMeasurementRefused` before any command when the printer cannot take one now.
   */
  async start(
    printerId: string,
    request: { confirmOutOfService: boolean; confirmBlockIds?: readonly string[] },
  ): Promise<void> {
    const ready = await this.#ready(printerId);
    if (ready.view.mode === 'out_of_service' && !request.confirmOutOfService) {
      throw new BedMeasurementRefused('out_of_service_unconfirmed');
    }
    // Under a block that forbids measurements a person measures after naming it (bed level 5.9).
    const blocks = this.#deps.blocks;
    if (blocks?.featureOn() === true) {
      const at = blocks.schedule.at(printerId, this.#deps.clock.now());
      const named = new Set(request.confirmBlockIds ?? []);
      if (!at.measurementsAllowed && !at.blocking.every((block) => named.has(block.id))) {
        throw new BedMeasurementRefused('print_block_unconfirmed', at.blocking);
      }
    }
    const { settings } = ready;
    this.#launch(
      printerId,
      {
        trigger: 'manual',
        settings,
        // No plate follows a manual measurement: a fixed temperature, else the one without a plate.
        bedTemperatureC: settings.tempC ?? settings.noPlateTempC,
        centre: ready.centre,
      },
      ready.adapter,
      (state) => manualGuard(state, ready.view.name),
    );
  }

  /**
   * Starts a measurement the farm decided on by itself (bed level 6.2, 6.5): only on a printer in
   * auto with automatic measurement on, at the fixed temperature, else the next plate's, else the
   * one without a plate. Each command passes `automaticGuard`; a failed run sets a needs-check.
   * Rejects with `BedMeasurementRefused` when the printer cannot take one now.
   */
  async startAutomatic(
    printerId: string,
    request: { forced: boolean; plateBedC: number | null },
  ): Promise<void> {
    const ready = await this.#ready(printerId);
    const { settings, view } = ready;
    if (!settings.autoOn) throw new BedMeasurementRefused('unavailable');
    if (view.mode !== 'auto' || view.needsCheck !== null) {
      throw new BedMeasurementRefused('not_ready');
    }
    const blocks = this.#deps.blocks;
    this.#launch(
      printerId,
      {
        trigger: request.forced ? 'forced' : 'automatic',
        settings,
        bedTemperatureC: settings.tempC ?? request.plateBedC ?? settings.noPlateTempC,
        centre: ready.centre,
      },
      ready.adapter,
      automaticGuard({
        blocks: (at) =>
          blocks === undefined || !blocks.featureOn()
            ? { measurementsAllowed: true, preheatAllowed: true, blocking: [] }
            : blocks.schedule.at(printerId, at),
        clock: this.#deps.clock,
        printerName: view.name,
      }),
    );
  }

  /**
   * What the player needs to know of a printer's controlled measurements (bed level 6.1, 6.5,
   * 8.3): when the last one was, when the next falls due or is forced, and how long one takes.
   * Null while automatic measurement is off or the printer cannot take part.
   */
  async schedule(printer: { id: string; preheatS: number }): Promise<MeasurementSchedule | null> {
    const settings = this.#deps.settings(printer.id);
    const view = this.#deps.farm.view(printer.id);
    const repository = this.#deps.bedMeasurements;
    if (settings === null || view === null || repository === undefined || !settings.autoOn) {
      return null;
    }
    if (!view.bedLevel.enabled || view.bedLevel.availability !== 'available') return null;
    const [meshes, recent] = await Promise.all([
      repository.latestMeshes(printer.id),
      repository.recentDurationsS(printer.id, 5),
    ]);
    const last = meshes.controlled;
    const points = last?.matrix?.reduce((sum, row) => sum + row.length, 0) ?? DEFAULT_POINTS;
    const { durationS, heatUpS } = expectedDurationS({
      recentDurationsS: recent,
      settings,
      points,
      preheatS: printer.preheatS,
    });
    return {
      lastDoneAt: last?.startedAt ?? null,
      intervalDays: settings.intervalDays,
      forceDays: settings.forceDays,
      expectedS: Math.max(0, durationS - heatUpS),
      heatUpS,
    };
  }

  /** What every run needs before anything is sent; refuses with the reason otherwise. */
  async #ready(printerId: string) {
    const view = this.#deps.farm.view(printerId);
    const adapter = this.#deps.farm.adapter(printerId);
    const settings = this.#deps.settings(printerId);
    if (view === null || adapter === null || settings === null) {
      throw new BedMeasurementRefused('printer_not_found');
    }
    if (!view.bedLevel.enabled || view.bedLevel.availability !== 'available') {
      throw new BedMeasurementRefused('unavailable');
    }
    if (this.#running.has(printerId) || view.bedLevel.running !== null) {
      throw new BedMeasurementRefused('running');
    }
    if (view.state === 'awaiting_clear') throw new BedMeasurementRefused('awaiting_clear');
    // A start, a person's action or a stop holds the printer.
    if (this.#deps.printStarts.conflict(printerId) !== null) {
      throw new BedMeasurementRefused('busy');
    }
    const centre = centreOf(view);
    const runBedStep = adapter.runBedStep;
    if (view.state !== 'idle' || runBedStep === undefined || centre === null) {
      throw new BedMeasurementRefused('not_ready');
    }
    return {
      view,
      settings,
      centre,
      adapter: { runBedStep: runBedStep.bind(adapter), bedMesh: adapter.bedMesh.bind(adapter) },
    };
  }

  #launch(
    printerId: string,
    request: BedRunRequest,
    adapter: Required<Pick<PrinterAdapter, 'runBedStep'>> & Pick<PrinterAdapter, 'bedMesh'>,
    guard: RunGuard,
  ): void {
    const cancel = new AbortController();
    const done = this.#run(printerId, request, adapter, cancel, guard);
    this.#running.set(printerId, { cancel, done });
    void done.finally(() => this.#running.delete(printerId));
  }

  /** Stops the printer's manual measurement after the command under way returns; a no-op without one. */
  cancel(printerId: string): void {
    this.#running.get(printerId)?.cancel.abort(new Error('Cancelled'));
  }

  /** Resolves once no measurement runs. */
  async whenIdle(): Promise<void> {
    await Promise.all([...this.#running.values()].map(({ done }) => done));
  }

  /** Cancels every measurement, as the server stops. */
  async stop(): Promise<void> {
    for (const { cancel } of this.#running.values()) cancel.abort(new Error('The manager stopped'));
    await this.whenIdle();
  }

  async #run(
    printerId: string,
    request: BedRunRequest,
    adapter: Required<Pick<PrinterAdapter, 'runBedStep'>> & Pick<PrinterAdapter, 'bedMesh'>,
    cancel: AbortController,
    guard: RunGuard,
  ): Promise<void> {
    const { farm, clock } = this.#deps;
    const startedAt = clock.now();
    let running: BedRunView = { trigger: request.trigger, phase: 'waiting_for_power', startedAt };
    const note = (value: BedRunView | null) =>
      farm.noteBedRun(printerId, value).catch((error: unknown) => {
        this.#deps.onHookError(error, 'bed-measure');
      });
    await note(running);
    try {
      await this.#deps.printStarts.withLock(
        printerId,
        async (lock) => {
          const signal = AbortSignal.any([cancel.signal, lock.halt]);
          const { measurement, offOwed } = await runBedMeasurement(
            request,
            {
              printerId,
              adapter: {
                runBedStep: (step) => this.#sent(farm.view(printerId), step, adapter.runBedStep),
                bedMesh: adapter.bedMesh,
              },
              state: () => {
                const view = farm.view(printerId);
                if (view === null) throw new Error('The printer is gone');
                return runState(view);
              },
              guard,
              heatHeldUntil: () => this.#deps.heatHeldUntil?.(printerId) ?? null,
              klipperRestarts: () => this.#deps.klipperRestarts?.(printerId) ?? 0,
              power: this.#deps.power,
              clock,
              sleep: this.#deps.sleep ?? sleepFor,
              onPhase: (phase) => {
                running = { ...running, phase };
                void note(running);
              },
            },
            signal,
          );
          if (offOwed.length > 0) {
            const nozzleC = request.settings.nozzleTempC;
            this.#owed.set(
              printerId,
              new Map(
                offOwed.map((id) => [
                  id,
                  id === 'extruder' && nozzleC !== null ? nozzleC : request.bedTemperatureC,
                ]),
              ),
            );
          }
          await farm.recordBedMeasurement(printerId, measurement);
          // A run the farm started by itself that failed waits for a person (bed level 5.8).
          if (request.trigger !== 'manual' && measurement.outcome === 'failed') {
            await farm.latchNeedsCheck(printerId, 'bed_measurement_failed');
          }
        },
        'action',
      );
    } catch (error) {
      this.#deps.onHookError(error, 'bed-measure');
    } finally {
      await note(null);
    }
  }
}
