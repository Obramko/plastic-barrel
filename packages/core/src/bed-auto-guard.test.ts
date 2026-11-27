import { describe, expect, it } from 'vitest';
import { automaticGuard } from './bed-auto-guard.ts';
import type { BedRunState } from './bed-measurement.ts';
import type { BlocksAt } from './blocks/block-schedule.ts';
import type { PrinterRuntime, PrinterSnapshot } from './printer.ts';

const CLOCK = { now: () => new Date('2026-11-27T22:00:00Z') };
const FREE: BlocksAt = { measurementsAllowed: true, preheatAllowed: true, blocking: [] };

function socks(
  runtime: Partial<PrinterRuntime> = {},
  snapshot: Partial<PrinterSnapshot> = {},
): BedRunState {
  return {
    snapshot: {
      connection: 'online',
      klippy: 'ready',
      job: { state: 'standby' },
      ...snapshot,
    } as PrinterSnapshot,
    runtime: { mode: 'auto', needsCheck: null, plateCleared: true, ...runtime } as PrinterRuntime,
  };
}

describe('the guard of an automatic bed measurement', () => {
  it('lets an idle, cleared printer in auto with no check and no block measure', () => {
    const guard = automaticGuard({ blocks: () => FREE, clock: CLOCK });
    expect(guard(socks())).toEqual({ ok: true });
  });

  it.each([
    [{ mode: 'manual' as const }, 'Socks is not in auto'],
    [{ mode: 'out_of_service' as const }, 'Socks is not in auto'],
    [{ needsCheck: { reason: 'print_failed' as const } }, 'Socks needs a check'],
    [{ plateCleared: false }, 'Socks awaits clearing'],
  ])('refuses %o', (runtime, reason) => {
    const guard = automaticGuard({ blocks: () => FREE, clock: CLOCK, printerName: 'Socks' });
    expect(guard(socks(runtime))).toEqual({ ok: false, reason });
  });

  it('refuses what the manual guard refuses', () => {
    const guard = automaticGuard({ blocks: () => FREE, clock: CLOCK, printerName: 'Socks' });
    expect(guard(socks({}, { klippy: 'startup' }))).toEqual({
      ok: false,
      reason: 'Klipper on Socks is not ready',
    });
    expect(guard(socks({}, { job: { state: 'paused' } as PrinterSnapshot['job'] }))).toMatchObject({
      ok: false,
    });
  });

  it('refuses under a block that forbids measurements, naming it', () => {
    const blocks = (): BlocksAt => ({
      measurementsAllowed: false,
      preheatAllowed: false,
      blocking: [{ id: 'b1', note: 'neighbours sleep', endsAt: null }],
    });
    const guard = automaticGuard({ blocks, clock: CLOCK, printerName: 'Socks' });
    expect(guard(socks())).toEqual({
      ok: false,
      reason: 'Block “neighbours sleep” forbids measurements on Socks',
    });
  });

  it('reads the state on every call', () => {
    const guard = automaticGuard({ blocks: () => FREE, clock: CLOCK });
    expect(guard(socks()).ok).toBe(true);
    expect(guard(socks({ mode: 'manual' })).ok).toBe(false);
  });
});
