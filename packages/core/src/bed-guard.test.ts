import { describe, expect, it } from 'vitest';
import { manualGuard } from './bed-guard.ts';
import type { BedRunState } from './bed-measurement.ts';
import type { JobState, KlippyState, PrinterRuntime, PrinterSnapshot } from './printer.ts';

function luna(
  change: {
    connection?: PrinterSnapshot['connection'];
    klippy?: KlippyState;
    job?: JobState;
    plateCleared?: boolean;
    mode?: PrinterRuntime['mode'];
    needsCheck?: PrinterRuntime['needsCheck'];
  } = {},
): BedRunState {
  return {
    snapshot: {
      connection: change.connection ?? 'online',
      klippy: change.klippy ?? 'ready',
      job: { state: change.job ?? 'standby' },
    } as unknown as PrinterSnapshot,
    runtime: {
      mode: change.mode ?? 'auto',
      needsCheck: change.needsCheck ?? null,
      plateCleared: change.plateCleared ?? true,
    } as PrinterRuntime,
  };
}

describe('the guard of a manual bed measurement', () => {
  it('lets an idle, ready, cleared printer measure in any mode and with a needs-check', () => {
    expect(manualGuard(luna())).toEqual({ ok: true });
    expect(manualGuard(luna({ job: 'complete' }))).toEqual({ ok: true });
    expect(manualGuard(luna({ mode: 'manual' }))).toEqual({ ok: true });
    expect(manualGuard(luna({ mode: 'out_of_service' }))).toEqual({ ok: true });
    expect(manualGuard(luna({ needsCheck: { reason: 'klipper_restarted' } as never }))).toEqual({
      ok: true,
    });
  });

  it.each([
    [{ plateCleared: false }, 'Luna awaits clearing'],
    [{ job: 'paused' as const }, 'A print runs on Luna'],
    [{ job: 'printing' as const }, 'A print runs on Luna'],
    [{ klippy: 'shutdown' as const }, 'Klipper on Luna is not ready'],
    [{ connection: 'unreachable' as const }, 'Luna is offline'],
  ])('refuses %o', (change, reason) => {
    expect(manualGuard(luna(change), 'Luna')).toEqual({ ok: false, reason });
  });
});
