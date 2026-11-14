import { describe, expect, it } from 'vitest';
import type { PrinterSnapshot } from '../printer.ts';
import { type DispatchView, dispatchRefusal, takenFromScheduler } from './dispatch.ts';

const idleSnapshot: PrinterSnapshot = {
  connection: 'online',
  klippy: 'ready',
  stateMessage: null,
  displayMessage: null,
  job: {
    state: 'standby',
    filename: null,
    progress: null,
    printDurationS: null,
    estimatedTotalS: null,
    pauseCause: null,
    message: null,
    excludedObjects: null,
  },
  heaters: [
    { id: 'heater_bed', kind: 'bed', temperature: 22, target: 0, power: 0, maxPower: 1 },
    { id: 'extruder', kind: 'extruder', temperature: 22, target: 0, power: 0, maxPower: 1 },
  ],
  sensors: [],
  filamentSensors: [],
  steppersEnabled: false,
  axisLimits: null,
  activeTool: null,
  health: { throttled: null, cpuTempC: null, memoryUsedPct: null, diskUsedPct: null },
} as unknown as PrinterSnapshot;

function view(change: Partial<DispatchView> = {}): DispatchView {
  return { mode: 'auto', needsCheck: null, state: 'idle', snapshot: idleSnapshot, ...change };
}

function heatedTo(target: number): DispatchView {
  return view({
    state: 'heating',
    snapshot: {
      ...idleSnapshot,
      heaters: idleSnapshot.heaters.map((heater) =>
        heater.kind === 'bed' ? { ...heater, target } : heater,
      ),
    },
  });
}

const ours = new Map([['heater_bed', 60]]);

describe('dispatchRefusal', () => {
  it('lets a cleared idle printer in auto mode take every step', () => {
    for (const step of ['open', 'upload', 'preheat'] as const) {
      expect(dispatchRefusal(view(), null, step)).toBeNull();
    }
    expect(dispatchRefusal(heatedTo(60), ours, 'start')).toBeNull();
  });

  it('refuses a printer that is gone', () => {
    expect(dispatchRefusal(null, null, 'preheat')).toBe('printer_gone');
  });

  it('refuses a printer in manual mode or out of service, whatever it does', () => {
    expect(dispatchRefusal(view({ mode: 'manual' }), null, 'preheat')).toBe('manual');
    expect(dispatchRefusal(view({ mode: 'out_of_service' }), null, 'upload')).toBe(
      'out_of_service',
    );
    expect(dispatchRefusal({ ...heatedTo(60), mode: 'manual' }, ours, 'start')).toBe('manual');
  });

  it('refuses a latched printer', () => {
    expect(dispatchRefusal(view({ needsCheck: { reason: 'restart' } }), null, 'preheat')).toBe(
      'needs_check',
    );
  });

  it('refuses an offline printer, one in error and one with a plate to clear', () => {
    expect(dispatchRefusal(view({ state: 'offline' }), null, 'preheat')).toBe('offline');
    expect(dispatchRefusal(view({ state: 'error' }), null, 'preheat')).toBe('error');
    expect(dispatchRefusal(view({ state: 'awaiting_clear' }), null, 'preheat')).toBe('not_cleared');
  });

  it('refuses a printer that prints or has paused', () => {
    expect(dispatchRefusal(view({ state: 'printing' }), null, 'preheat')).toBe('printing');
    expect(dispatchRefusal(view({ state: 'paused' }), null, 'preheat')).toBe('paused');
  });

  it('refuses any heat before the pre-heat: a person or a measurement heats the bed', () => {
    expect(dispatchRefusal(heatedTo(60), null, 'preheat')).toBe('heating_by_hand');
    expect(dispatchRefusal(heatedTo(60), null, 'upload')).toBe('heating_by_hand');
    // Even the farm's own targets: a pre-heat only ever starts on a cold printer.
    expect(dispatchRefusal(heatedTo(60), ours, 'preheat')).toBe('heating_by_hand');
  });

  it('starts only over the farm’s own targets', () => {
    expect(dispatchRefusal(heatedTo(70), ours, 'start')).toBe('heating_by_hand');
    expect(dispatchRefusal(heatedTo(60), null, 'start')).toBe('heating_by_hand');
  });

  it('refuses a printer whose Klipper is not ready, whatever its state says', () => {
    const shutDown = view({ snapshot: { ...idleSnapshot, klippy: 'shutdown' } });
    expect(dispatchRefusal(shutDown, null, 'preheat')).toBe('offline');
  });
});

describe('takenFromScheduler', () => {
  it('names a printer that is gone, out of service, manual or latched', () => {
    expect(takenFromScheduler(null)).toBe('printer_gone');
    expect(takenFromScheduler(view({ mode: 'out_of_service' }))).toBe('out_of_service');
    expect(takenFromScheduler(view({ mode: 'manual' }))).toBe('manual');
    expect(takenFromScheduler(view({ needsCheck: { reason: 'restart' } }))).toBe('needs_check');
  });

  it('leaves a printer in auto mode that heats or goes away for a moment to the job', () => {
    expect(takenFromScheduler(view())).toBeNull();
    expect(takenFromScheduler(heatedTo(60))).toBeNull();
    expect(takenFromScheduler(view({ state: 'offline' }))).toBeNull();
  });
});
