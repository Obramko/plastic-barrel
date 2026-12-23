import { describe, expect, it } from 'vitest';
import type { PrinterView } from './hooks.ts';
import {
  applySnapshot,
  canDispatch,
  clearNeedsCheck,
  clearPlate,
  decidesSight,
  emergencyStopRefusal,
  farmWaitHeat,
  filamentLoaded,
  heatersOffRefusal,
  initialRuntime,
  type JobState,
  type LinkLossLimits,
  type LostSight,
  markEmpty,
  type NeedsCheckReason,
  otherHeat,
  ownPauseCause,
  PREPARATION_HEAT_MS,
  type PrinterRuntime,
  type PrinterSnapshot,
  type PrinterTrail,
  plateInUse,
  preparationHeat,
  printPrepared,
  readyForCommand,
  restartDue,
  restartRefusal,
  type SightBefore,
  type SightRegained,
  setMode,
  strayHeat,
  technicalState,
  trailChange,
} from './printer.ts';
import { FORGET_PREPARATION_S } from './printer-config/quirks.ts';

function snapshot(overrides: Partial<PrinterSnapshot> = {}): PrinterSnapshot {
  return {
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
    heaters: [],
    sensors: [],
    filamentSensors: [],
    steppersEnabled: null,
    axisLimits: null,
    activeTool: null,
    health: { host: null, drivers: [], softwareWarnings: [] },
    ...overrides,
  };
}

function job(state: PrinterSnapshot['job']['state'], progress = 0.5): PrinterSnapshot['job'] {
  return {
    state,
    filename: 'cat-wand-handle.gcode',
    progress,
    printDurationS: 600,
    estimatedTotalS: 3600,
    pauseCause: null,
    message: null,
    excludedObjects: null,
  };
}

function apply(runtime: PrinterRuntime, ...snapshots: PrinterSnapshot[]): PrinterRuntime {
  return snapshots.reduce((folded, next) => applySnapshot(folded, next), runtime);
}

const connected = clearNeedsCheck(apply({ ...initialRuntime, mode: 'auto' }, snapshot()));

describe('initialRuntime', () => {
  it('starts a new printer in manual mode, so nothing prints on it by itself', () => {
    expect(initialRuntime.mode).toBe('manual');
  });
});

/** The farm's default limits: a minute for an idle printer, ten minutes for a printing one. */
const DEFAULT_LIMITS: LinkLossLimits = { idleMs: 60_000, printingMs: 10 * 60_000 };

/** A regained sight whose loss the manager could not time, as after its own restart. */
function unseen(reason: SightRegained): LostSight {
  return { reason, lostMs: null, before: null, limits: DEFAULT_LIMITS };
}

/** The host the printer software runs on, started at the given Unix second. */
function bootedAt(bootedAtS: number | null): PrinterSnapshot['health'] {
  return {
    host: { cpuTemperature: 45, throttled: [], throttledSinceBoot: [], bootedAtS },
    drivers: [],
    softwareWarnings: [],
  };
}

describe('needs check latch', () => {
  it('latches on sight regained unless a print is running or paused', () => {
    for (const regained of ['restart', 'reconnected'] as const) {
      expect(applySnapshot(connected, snapshot(), unseen(regained)).needsCheck).toEqual({
        reason: regained,
      });
      for (const state of ['printing', 'paused'] as const) {
        expect(
          applySnapshot(connected, snapshot({ job: job(state) }), unseen(regained)).needsCheck,
        ).toBeNull();
      }
    }
  });

  it('decides a regained sight only on a snapshot from a ready Klipper', () => {
    const notReady = [
      snapshot({ klippy: null }),
      snapshot({ klippy: 'startup' }),
      snapshot({ klippy: 'disconnected' }),
      snapshot({ connection: 'unreachable', klippy: null }),
    ];
    for (const regained of ['restart', 'reconnected'] as const) {
      for (const seen of notReady) {
        expect(decidesSight(seen)).toBe(false);
        expect(applySnapshot(connected, seen, unseen(regained)).needsCheck).toBeNull();
      }
    }
    expect(decidesSight(snapshot())).toBe(true);
  });

  describe('a printer found printing or paused', () => {
    const printing = apply(connected, snapshot({ job: job('printing') }));
    const lost = (lostMs: number | null, limits = DEFAULT_LIMITS): LostSight => ({
      reason: 'reconnected',
      lostMs,
      before: snapshot({ job: job('printing') }),
      limits,
    });

    it('is adopted after a loss of up to ten minutes, and latched after a longer one', () => {
      for (const state of ['printing', 'paused'] as const) {
        const seen = snapshot({ job: job(state) });
        expect(applySnapshot(printing, seen, lost(10 * 60_000)).needsCheck).toBeNull();
        expect(applySnapshot(printing, seen, lost(10 * 60_000 + 1)).needsCheck).toEqual({
          reason: 'reconnected',
        });
      }
    });

    it('is adopted or latched by the limit it is given', () => {
      const limits = { ...DEFAULT_LIMITS, printingMs: 30 * 60_000 };
      const seen = snapshot({ job: job('printing') });
      expect(applySnapshot(printing, seen, lost(25 * 60_000, limits)).needsCheck).toBeNull();
      expect(applySnapshot(printing, seen, lost(30 * 60_000 + 1, limits)).needsCheck).toEqual({
        reason: 'reconnected',
      });
      const strict = { ...DEFAULT_LIMITS, printingMs: 0 };
      expect(applySnapshot(printing, seen, lost(1, strict)).needsCheck).toEqual({
        reason: 'reconnected',
      });
    });

    it('is adopted after a restart of the manager, which cannot time the loss', () => {
      expect(
        applySnapshot(printing, snapshot({ job: job('printing') }), unseen('restart')).needsCheck,
      ).toBeNull();
    });

    it('is adopted after a restart of the manager however long it was off', () => {
      const seen = snapshot({ job: job('printing') });
      const restart: LostSight = {
        reason: 'restart',
        lostMs: 60 * 60_000,
        before: seen,
        limits: DEFAULT_LIMITS,
      };
      expect(applySnapshot(printing, seen, restart).needsCheck).toBeNull();
    });

    it('loses a check kept from an earlier lost sight', () => {
      for (const reason of ['restart', 'reconnected'] as const) {
        const stuck = { ...printing, needsCheck: { reason } };
        expect(
          applySnapshot(stuck, snapshot({ job: job('printing') }), unseen('restart')).needsCheck,
        ).toBeNull();
        expect(
          applySnapshot(stuck, snapshot({ job: job('paused') }), lost(5_000)).needsCheck,
        ).toBeNull();
      }
    });

    it('keeps a check for any other reason', () => {
      const failed = { ...printing, needsCheck: { reason: 'print_failed' as const } };
      expect(
        applySnapshot(failed, snapshot({ job: job('printing') }), unseen('restart')).needsCheck,
      ).toEqual({ reason: 'print_failed' });
    });

    it('keeps a check from an earlier lost sight while the snapshot cannot decide', () => {
      const stuck = { ...printing, needsCheck: { reason: 'reconnected' as const } };
      expect(
        applySnapshot(stuck, snapshot({ klippy: null }), unseen('restart')).needsCheck,
      ).toEqual({ reason: 'reconnected' });
    });
  });

  describe('after an unclean shutdown of the manager', () => {
    const printing = apply(connected, snapshot({ job: job('printing') }));
    const paused = apply(printing, snapshot({ job: job('paused') }));
    const other = (state: JobState) => ({ ...job(state), filename: 'laser-mouse-shell.gcode' });

    it('remembers the file of the job it saw', () => {
      expect(printing.lastJobFile).toBe('cat-wand-handle.gcode');
      expect(apply(printing, snapshot({ job: job('complete') })).lastJobFile).toBe(
        'cat-wand-handle.gcode',
      );
      expect(
        apply(printing, snapshot({ klippy: 'startup', job: other('printing') })).lastJobFile,
      ).toBe('cat-wand-handle.gcode');
    });

    it('adopts a printer printing or paused the same file it was before', () => {
      for (const before of [printing, paused]) {
        for (const state of ['printing', 'paused'] as const) {
          const seen = applySnapshot(
            before,
            snapshot({ job: job(state) }),
            unseen('unclean_shutdown'),
          );
          expect(seen.needsCheck).toBeNull();
        }
      }
    });

    it('drops a check kept from an earlier lost sight when it adopts', () => {
      const stuck = { ...printing, needsCheck: { reason: 'restart' as const } };
      expect(
        applySnapshot(stuck, snapshot({ job: job('printing') }), unseen('unclean_shutdown'))
          .needsCheck,
      ).toBeNull();
    });

    it('latches a printer whose job changed meanwhile', () => {
      const changed: Array<[PrinterRuntime, PrinterSnapshot]> = [
        [printing, snapshot({ job: job('complete') })],
        [printing, snapshot({ job: job('error') })],
        [printing, snapshot({ job: job('cancelled') })],
        [printing, snapshot({ job: other('printing') })],
        [paused, snapshot({ job: other('paused') })],
        [printing, snapshot()],
        // Idle with a plate before: the print now running was started while nobody watched.
        [apply(printing, snapshot({ job: job('complete') })), snapshot({ job: job('printing') })],
        [connected, snapshot({ job: job('printing') })],
      ];
      // A failed, cancelled or vanished print latches for its own reason first.
      for (const [before, seen] of changed) {
        expect(applySnapshot(before, seen, unseen('unclean_shutdown')).needsCheck).not.toBeNull();
      }
      expect(
        applySnapshot(printing, snapshot({ job: job('complete') }), unseen('unclean_shutdown'))
          .needsCheck,
      ).toEqual({ reason: 'unclean_shutdown' });
    });

    it('waits for a snapshot from a ready Klipper', () => {
      const seen = snapshot({ klippy: 'startup', job: job('printing') });
      expect(applySnapshot(printing, seen, unseen('unclean_shutdown')).needsCheck).toBeNull();
    });

    it('keeps the check when a print starts later', () => {
      const latched = applySnapshot(connected, snapshot(), unseen('unclean_shutdown'));
      expect(apply(latched, snapshot({ job: job('printing') })).needsCheck).toEqual({
        reason: 'unclean_shutdown',
      });
    });
  });

  describe('an idle printer after a short loss', () => {
    const idle = snapshot({ job: job('complete'), health: bootedAt(1_790_000_000) });
    const finished = apply(connected, snapshot({ job: job('printing') }), idle);
    const lost = (
      lostMs: number,
      before: PrinterSnapshot = idle,
      limits = DEFAULT_LIMITS,
    ): LostSight => ({ reason: 'reconnected', lostMs, before, limits });

    it('is not latched after up to a minute when nothing changed', () => {
      expect(applySnapshot(finished, idle, lost(60_000)).needsCheck).toBeNull();
      expect(applySnapshot(finished, idle, lost(60_001)).needsCheck).toEqual({
        reason: 'reconnected',
      });
    });

    it('is let be or latched by the limit it is given', () => {
      const limits = { ...DEFAULT_LIMITS, idleMs: 5 * 60_000 };
      expect(applySnapshot(finished, idle, lost(4 * 60_000, idle, limits)).needsCheck).toBeNull();
      expect(applySnapshot(finished, idle, lost(5 * 60_000 + 1, idle, limits)).needsCheck).toEqual({
        reason: 'reconnected',
      });
      const strict = { ...DEFAULT_LIMITS, idleMs: 0 };
      expect(applySnapshot(finished, idle, lost(1, idle, strict)).needsCheck).toEqual({
        reason: 'reconnected',
      });
    });

    it('is latched when the job state or the file changed', () => {
      const cleared = snapshot({ job: { ...job('standby'), filename: null }, health: idle.health });
      expect(applySnapshot(finished, cleared, lost(5_000)).needsCheck).toEqual({
        reason: 'reconnected',
      });
      const other = snapshot({
        job: { ...job('complete'), filename: 'laser-mouse.gcode' },
        health: idle.health,
      });
      expect(applySnapshot(finished, other, lost(5_000)).needsCheck).toEqual({
        reason: 'reconnected',
      });
    });

    it('is latched when the host rebooted or does not say when it started', () => {
      const rebooted = { ...idle, health: bootedAt(1_790_000_000 + 3_600) };
      expect(applySnapshot(finished, rebooted, lost(5_000)).needsCheck).toEqual({
        reason: 'reconnected',
      });
      const unknown = { ...idle, health: bootedAt(null) };
      expect(applySnapshot(finished, unknown, lost(5_000, unknown)).needsCheck).toEqual({
        reason: 'reconnected',
      });
    });

    it('takes a boot time a second off, as the host reports it, for the same boot', () => {
      const jitter = { ...idle, health: bootedAt(1_790_000_001) };
      expect(applySnapshot(finished, jitter, lost(5_000)).needsCheck).toBeNull();
    });

    it('is latched when what it showed before the loss was not from a ready Klipper', () => {
      const starting = { ...idle, klippy: 'startup' as const };
      expect(applySnapshot(finished, idle, lost(5_000, starting)).needsCheck).toEqual({
        reason: 'reconnected',
      });
    });

    it('is latched after a restart of the manager, which cannot time the loss', () => {
      expect(
        applySnapshot(finished, idle, {
          reason: 'restart',
          lostMs: null,
          before: idle,
          limits: DEFAULT_LIMITS,
        }).needsCheck,
      ).toEqual({ reason: 'restart' });
    });

    it('is let be after a clean restart timed from the stop, by the same rules', () => {
      const restart = (lostMs: number, before: SightBefore = idle): LostSight => ({
        reason: 'restart',
        lostMs,
        before,
        limits: DEFAULT_LIMITS,
      });
      expect(applySnapshot(finished, idle, restart(20_000)).needsCheck).toBeNull();
      expect(applySnapshot(finished, idle, restart(60_001)).needsCheck).toEqual({
        reason: 'restart',
      });
      const cleared = snapshot({ job: { ...job('standby'), filename: null }, health: idle.health });
      expect(applySnapshot(finished, cleared, restart(20_000)).needsCheck).toEqual({
        reason: 'restart',
      });
      const stored: SightBefore = {
        connection: 'online',
        klippy: 'ready',
        job: { state: 'complete', filename: idle.job.filename },
        health: { host: { bootedAtS: 1_790_000_000 } },
      };
      expect(applySnapshot(finished, idle, restart(20_000, stored)).needsCheck).toBeNull();
    });

    it('is latched after a clean restart when the printer tells of a change meanwhile', () => {
      const trail: PrinterTrail = { lastJobId: '0002A1', klipperSent: 5_000, config: 'c1' };
      const restart = (now: PrinterTrail | null): LostSight => ({
        reason: 'restart',
        lostMs: 20_000,
        before: { ...idle, trail },
        trailNow: now,
        limits: DEFAULT_LIMITS,
      });
      const later = { ...trail, klipperSent: 5_400 };
      expect(applySnapshot(finished, idle, restart(later)).needsCheck).toBeNull();
      for (const now of [
        { ...later, lastJobId: '0002A2' },
        { ...later, config: 'c2' },
        { ...later, klipperSent: 40 },
        null,
      ]) {
        expect(applySnapshot(finished, idle, restart(now)).needsCheck).toEqual({
          reason: 'restart',
        });
      }
    });
  });

  describe('trailChange', () => {
    const before: PrinterTrail = { lastJobId: '0002A1', klipperSent: 5_000, config: 'c1' };

    it('names the first change: a job, then the config, then a Klipper restart', () => {
      expect(trailChange(before, { ...before, klipperSent: 9_000 })).toBeNull();
      expect(trailChange(before, { lastJobId: '0002A2', klipperSent: 3, config: 'c2' })).toBe(
        'job',
      );
      expect(trailChange(before, { ...before, config: 'c2', klipperSent: 3 })).toBe('config');
      expect(trailChange(before, { ...before, klipperSent: 3 })).toBe('klipper');
    });

    it('cannot vouch for a printer whose trail or one of its marks went missing', () => {
      expect(trailChange(null, before)).toBe('unknown');
      expect(trailChange(before, null)).toBe('unknown');
      expect(trailChange(before, { ...before, lastJobId: null })).toBe('unknown');
      expect(trailChange(before, { ...before, lastJobId: '0002A2', config: null })).toBe('job');
    });

    it('skips what the printer did not tell before, and a printer that keeps no trail', () => {
      const blank: PrinterTrail = { lastJobId: null, klipperSent: null, config: null };
      expect(trailChange(blank, before)).toBeNull();
      expect(trailChange(undefined, null)).toBeNull();
    });
  });

  it('first connection sets needs check once', () => {
    let runtime = apply(initialRuntime, snapshot({ connection: 'unreachable', klippy: null }));
    expect(runtime.needsCheck).toBeNull();
    runtime = apply(runtime, snapshot());
    expect(runtime.needsCheck).toEqual({ reason: 'first_connection' });
    runtime = clearNeedsCheck(runtime);
    runtime = apply(runtime, snapshot({ connection: 'unreachable', klippy: null }), snapshot());
    expect(runtime.needsCheck).toBeNull();
  });

  it('klipper shutdown latches emergency_stop', () => {
    expect(apply(connected, snapshot({ klippy: 'shutdown' })).needsCheck).toEqual({
      reason: 'emergency_stop',
    });
  });

  it('klipper error latches klipper_error', () => {
    expect(apply(connected, snapshot({ klippy: 'error' })).needsCheck).toEqual({
      reason: 'klipper_error',
    });
  });

  it('moonraker or network drop does not latch', () => {
    const printing = apply(connected, snapshot({ job: job('printing') }));
    const after = apply(
      printing,
      snapshot({ connection: 'unreachable', klippy: null, job: job('printing') }),
      snapshot({ job: job('printing') }),
    );
    expect(after.needsCheck).toBeNull();
    expect(after.plateCleared).toBe(printing.plateCleared);
  });

  it('firmware restart while idle does not latch', () => {
    const after = apply(
      connected,
      snapshot({ klippy: 'disconnected' }),
      snapshot({ klippy: 'startup' }),
      snapshot({ klippy: 'ready' }),
    );
    expect(after.needsCheck).toBeNull();
  });

  it('cancelled print latches and waits for clearing', () => {
    const after = apply(
      connected,
      snapshot({ job: job('printing') }),
      snapshot({ job: job('cancelled') }),
    );
    expect(after.needsCheck).toEqual({ reason: 'print_cancelled' });
    expect(technicalState(snapshot({ job: job('cancelled') }), after)).toBe('awaiting_clear');
  });

  it('failed print latches', () => {
    const after = apply(
      connected,
      snapshot({ job: job('printing') }),
      snapshot({ job: job('error') }),
    );
    expect(after.needsCheck).toEqual({ reason: 'print_failed' });
  });

  it('a later event does not overwrite the first latch', () => {
    const after = apply(
      connected,
      snapshot({ job: job('printing') }),
      snapshot({ job: job('cancelled') }),
      snapshot({ klippy: 'shutdown', job: job('cancelled') }),
    );
    expect(after.needsCheck).toEqual({ reason: 'print_cancelled' });
  });

  describe('a print started after the manager lost sight', () => {
    const latched = (reason: NeedsCheckReason): PrinterRuntime => ({
      ...connected,
      needsCheck: { reason },
      lastJobState: 'standby',
    });

    it('clears a restart or reconnected latch, since a person was at the printer', () => {
      for (const regained of ['restart', 'reconnected'] as const) {
        const seen = applySnapshot(connected, snapshot(), unseen(regained));
        expect(seen.needsCheck).toEqual({ reason: regained });
        const started = apply(seen, snapshot({ job: job('printing', 0) }));
        expect(started.needsCheck).toBeNull();
        expect(started.plateCleared).toBe(true);
      }
    });

    it('clears a latch kept from before on the snapshot that regains sight', () => {
      const started = applySnapshot(
        latched('restart'),
        snapshot({ job: job('printing') }),
        unseen('restart'),
      );
      expect(started.needsCheck).toBeNull();
    });

    it('keeps every other reason until a person returns the printer', () => {
      const kept: NeedsCheckReason[] = [
        'first_connection',
        'klipper_error',
        'emergency_stop',
        'print_failed',
        'print_cancelled',
        'left_out_of_service',
        'unclean_shutdown',
        'restored',
        'bed_not_empty',
      ];
      for (const reason of kept) {
        expect(apply(latched(reason), snapshot({ job: job('printing') })).needsCheck).toEqual({
          reason,
        });
      }
    });

    it('keeps the check after a restore whatever the first sight of the printer shows', () => {
      const restored = latched('restored');
      for (const regained of ['restart', 'unclean_shutdown'] as const) {
        for (const seen of [snapshot(), snapshot({ job: job('printing') })]) {
          expect(applySnapshot(restored, seen, unseen(regained)).needsCheck).toEqual({
            reason: 'restored',
          });
        }
      }
    });

    it('does not count a resume from pause as a start', () => {
      const paused = { ...latched('restart'), lastJobState: 'paused' as const };
      expect(apply(paused, snapshot({ job: job('printing') })).needsCheck).toEqual({
        reason: 'restart',
      });
    });

    it('gives way to a later event that a print start does not clear', () => {
      const stopped = apply(latched('reconnected'), snapshot({ klippy: 'shutdown' }), snapshot());
      expect(stopped.needsCheck).toEqual({ reason: 'emergency_stop' });
      expect(apply(stopped, snapshot({ job: job('printing') })).needsCheck).toEqual({
        reason: 'emergency_stop',
      });
      const repaired = setMode(setMode(latched('restart'), 'out_of_service'), 'auto');
      expect(repaired.needsCheck).toEqual({ reason: 'left_out_of_service' });
    });
  });

  describe('while out of service', () => {
    const repair = setMode(connected, 'out_of_service');

    it('a Klipper shutdown or error latches nothing and still shows as an error', () => {
      const shutdown = apply(repair, snapshot({ klippy: 'shutdown' }));
      expect(shutdown.needsCheck).toBeNull();
      expect(technicalState(snapshot({ klippy: 'shutdown' }), shutdown)).toBe('error');
      expect(apply(repair, snapshot({ klippy: 'error' })).needsCheck).toBeNull();
    });

    it('a failed or cancelled print latches nothing but leaves the plate to clear', () => {
      for (const state of ['cancelled', 'error'] as const) {
        const after = apply(
          repair,
          snapshot({ job: job('printing') }),
          snapshot({ job: job(state) }),
        );
        expect(after.needsCheck).toBeNull();
        expect(after.plateCleared).toBe(false);
      }
    });

    it('leaving names the way back, not a shutdown from the repair', () => {
      const back = setMode(
        apply(
          repair,
          snapshot({ klippy: 'shutdown' }),
          snapshot(),
          snapshot({ job: job('printing') }),
          snapshot({ job: job('complete') }),
        ),
        'auto',
      );
      expect(back.needsCheck).toEqual({ reason: 'left_out_of_service' });
    });

    it('remembers who sent it to repair and why, past the way back, until the next repair', () => {
      const murka = {
        since: new Date('2026-12-01T14:20:00Z'),
        userId: 'murka',
        name: 'Murka',
        via: 'web' as const,
        reasons: ['clogged_nozzle' as const],
        note: null,
      };
      const inRepair = setMode(connected, 'out_of_service', murka);
      expect(inRepair.repair).toEqual(murka);
      expect(setMode(inRepair, 'out_of_service', { ...murka, userId: 'barsik' }).repair).toEqual(
        murka,
      );
      const back = setMode(inRepair, 'auto');
      expect(back.repair).toEqual(murka);
      expect(back.needsCheck).toEqual({ reason: 'left_out_of_service' });
      const again = setMode(back, 'out_of_service', { ...murka, reasons: [], userId: 'barsik' });
      expect(again.repair).toMatchObject({ userId: 'barsik', reasons: [] });
      expect(setMode(back, 'out_of_service').repair).toBeNull();
    });

    it('a check raised before the printer went out of service stays', () => {
      const failed = apply(connected, snapshot({ klippy: 'shutdown' }));
      expect(setMode(setMode(failed, 'out_of_service'), 'auto').needsCheck).toEqual({
        reason: 'emergency_stop',
      });
    });

    it('an event after leaving latches as usual', () => {
      const back = clearNeedsCheck(
        setMode(apply(repair, snapshot({ klippy: 'shutdown' })), 'auto'),
      );
      expect(apply(back, snapshot()).needsCheck).toBeNull();
      expect(apply(back, snapshot(), snapshot({ klippy: 'shutdown' })).needsCheck).toEqual({
        reason: 'emergency_stop',
      });
    });
  });

  it('leaving out of service latches, switching auto and manual does not', () => {
    expect(setMode(setMode(connected, 'manual'), 'auto').needsCheck).toBeNull();
    expect(setMode(setMode(connected, 'out_of_service'), 'auto').needsCheck).toEqual({
      reason: 'left_out_of_service',
    });
  });
});

describe('aborted prints', () => {
  it('treats a Klipper restart mid-print as a failed print', () => {
    const after = apply(
      connected,
      snapshot({ job: job('printing') }),
      snapshot({ klippy: 'disconnected', job: job('printing') }),
      snapshot({ klippy: 'startup', job: job('printing') }),
      snapshot({ job: job('standby') }),
    );
    expect(after.needsCheck).toEqual({ reason: 'print_failed' });
    expect(technicalState(snapshot(), after)).toBe('awaiting_clear');
  });

  it('treats a host reboot mid-print as a failed print', () => {
    const after = apply(
      connected,
      snapshot({ job: job('printing') }),
      snapshot({ connection: 'unreachable', klippy: null, job: job('printing') }),
      snapshot({ job: job('standby') }),
    );
    expect(after.needsCheck).toEqual({ reason: 'print_failed' });
    expect(canDispatch(snapshot(), after)).toBe(false);
  });

  it('treats a firmware that resets to standby on cancel as an aborted print', () => {
    const after = apply(
      connected,
      snapshot({ job: job('paused') }),
      snapshot({ job: job('standby') }),
    );
    expect(after.plateCleared).toBe(false);
    expect(after.needsCheck).toEqual({ reason: 'print_failed' });
  });

  it('keeps the plate uncleared after an emergency stop even when the latch is cleared', () => {
    let runtime = apply(
      connected,
      snapshot({ job: job('printing') }),
      snapshot({ klippy: 'shutdown', job: job('printing') }),
    );
    runtime = clearNeedsCheck(runtime);
    runtime = apply(runtime, snapshot({ job: job('standby') }));
    expect(runtime.plateCleared).toBe(false);
    expect(canDispatch(snapshot(), runtime)).toBe(false);
  });

  it('does not treat a reset after a finished print as an abort', () => {
    const after = clearNeedsCheck(
      apply(connected, snapshot({ job: job('printing') }), snapshot({ job: job('complete', 1) })),
    );
    expect(apply(after, snapshot({ job: job('standby') })).needsCheck).toBeNull();
  });
});

describe('plate state', () => {
  it('a finished print waits for clearing', () => {
    const after = apply(
      connected,
      snapshot({ job: job('printing') }),
      snapshot({ job: job('complete', 1) }),
    );
    expect(after.needsCheck).toBeNull();
    expect(technicalState(snapshot({ job: job('complete', 1) }), after)).toBe('awaiting_clear');
    expect(canDispatch(snapshot({ job: job('complete', 1) }), after)).toBe(false);
  });

  it('an external start clears the plate', () => {
    const finished = apply(
      connected,
      snapshot({ job: job('printing') }),
      snapshot({ job: job('complete', 1) }),
    );
    expect(apply(finished, snapshot({ job: job('printing', 0) })).plateCleared).toBe(true);
  });

  it('a cleared plate lets the printer run again and keeps its check', () => {
    const failed = apply(
      connected,
      snapshot({ job: job('printing') }),
      snapshot({ job: job('error', 0.3) }),
    );
    const cleared = clearPlate(failed);
    expect(technicalState(snapshot({ job: job('error', 0.3) }), cleared)).toBe('idle');
    expect(cleared.needsCheck).toEqual({ reason: 'print_failed' });
  });

  it('a print on the bed, even one heating up for its start, holds the plate', () => {
    const heatingUp = snapshot({
      job: job('printing', 0),
      heaters: [
        { id: 'heater_bed', kind: 'bed', temperature: 20, target: 60, power: null, maxPower: null },
      ],
    });
    expect(plateInUse(heatingUp)).toBe(true);
    expect(plateInUse(snapshot({ job: job('paused') }))).toBe(true);
    expect(plateInUse(snapshot({ job: job('complete', 1) }))).toBe(false);
    expect(plateInUse({ ...snapshot({ job: job('printing') }), connection: 'unreachable' })).toBe(
      false,
    );
  });
});

describe('technicalState', () => {
  it('reports offline when not connected', () => {
    expect(technicalState(snapshot({ connection: 'unreachable', klippy: null }), connected)).toBe(
      'offline',
    );
    expect(technicalState(snapshot({ connection: 'auth_failed', klippy: null }), connected)).toBe(
      'offline',
    );
  });

  it('reports error on klipper shutdown', () => {
    expect(technicalState(snapshot({ klippy: 'shutdown' }), connected)).toBe('error');
  });

  it('reports heating before a print starts moving', () => {
    const heating = snapshot({
      job: job('printing', 0),
      heaters: [
        { id: 'heater_bed', kind: 'bed', temperature: 40, target: 60, power: 1, maxPower: 1 },
      ],
    });
    expect(technicalState(heating, connected)).toBe('heating');
  });

  it('reports printing, paused and idle', () => {
    expect(technicalState(snapshot({ job: job('printing') }), connected)).toBe('printing');
    expect(technicalState(snapshot({ job: job('paused') }), connected)).toBe('paused');
    expect(technicalState(snapshot(), connected)).toBe('idle');
  });
});

describe('canDispatch', () => {
  it('allows only an idle auto printer with a cleared plate and no latch', () => {
    expect(canDispatch(snapshot(), connected)).toBe(true);
    expect(canDispatch(snapshot(), setMode(connected, 'manual'))).toBe(false);
    expect(canDispatch(snapshot(), setMode(connected, 'out_of_service'))).toBe(false);
    expect(canDispatch(snapshot(), apply(initialRuntime, snapshot()))).toBe(false);
    expect(canDispatch(snapshot({ connection: 'unreachable', klippy: null }), connected)).toBe(
      false,
    );
    const warm = snapshot({
      heaters: [
        { id: 'heater_bed', kind: 'bed', temperature: 30, target: 60, power: 1, maxPower: 1 },
      ],
    });
    expect(canDispatch(warm, connected)).toBe(false);
  });
});

describe('heatersOffRefusal', () => {
  const zone = {
    id: 'heater_generic heater_bed_outer',
    kind: 'bed' as const,
    temperature: 70,
    target: 70,
    power: 0.3,
    maxPower: 1,
  };
  const hot = (change: Partial<PrinterSnapshot> = {}) => ({
    snapshot: snapshot({ heaters: [zone], ...change }),
  });

  it('is nothing for a heater left on after a failed job', () => {
    expect(heatersOffRefusal(hot({ job: job('error') }), false)).toBeNull();
    expect(strayHeat(hot({ job: job('error') }), false)).toBe(true);
  });

  it('is nothing for a heater a person set on an idle printer', () => {
    expect(heatersOffRefusal(hot(), false)).toBeNull();
  });

  it('a print, a paused job and a run keep their heat', () => {
    expect(heatersOffRefusal(hot({ job: job('printing') }), false)).toBe('printing');
    expect(heatersOffRefusal(hot({ job: job('paused') }), false)).toBe('paused');
    expect(heatersOffRefusal(hot(), true)).toBe('start_in_progress');
    expect(strayHeat(hot({ job: job('printing') }), false)).toBe(false);
    expect(strayHeat(hot(), true)).toBe(false);
  });

  it('a printer out of reach cannot take it', () => {
    expect(heatersOffRefusal(hot({ connection: 'unreachable' }), false)).toBe('offline');
    expect(heatersOffRefusal(hot({ klippy: 'shutdown' }), false)).toBe('offline');
  });

  it('a cold printer has nothing to switch off', () => {
    expect(heatersOffRefusal({ snapshot: snapshot() }, false)).toBe('not_heating');
    expect(strayHeat({ snapshot: snapshot() }, false)).toBe(false);
  });
});

describe("the printer's own print preparation (F139)", () => {
  const nozzle = {
    id: 'extruder',
    kind: 'extruder' as const,
    temperature: 150,
    target: 150,
    power: 0.2,
    maxPower: 1,
  };
  const bed = { ...nozzle, id: 'heater_bed', kind: 'bed' as const, temperature: 50, target: 50 };
  const warm = (change: Partial<PrinterSnapshot> = {}) => ({
    snapshot: snapshot({ heaters: [nozzle, bed], job: job('complete', 1), ...change }),
  });
  const prepared = {
    at: new Date('2026-11-09T18:20:30Z'),
    targets: { extruder: 150, heater_bed: 50 },
  };
  const after = (ms: number) => new Date(prepared.at.getTime() + ms);
  const set = (nozzleC: number, bedC: number) =>
    warm({
      heaters: [
        { ...nozzle, target: nozzleC },
        { ...bed, target: bedC },
      ],
    });

  it("knows the console line the preparation ends with, with or without Klipper's slashes", () => {
    expect(printPrepared('// print prepared')).toBe(true);
    expect(printPrepared('print prepared')).toBe(true);
    expect(printPrepared('  // print prepared  ')).toBe(true);
    expect(printPrepared('// print prepared for the laser mouse')).toBe(false);
    expect(printPrepared('// wait temp end')).toBe(false);
  });

  it("heat with nothing behind it, right after the preparation, is the preparation's", () => {
    expect(preparationHeat(warm(), false, prepared, after(5_000))).toBe(true);
    expect(preparationHeat(warm(), false, prepared, after(PREPARATION_HEAT_MS))).toBe(true);
  });

  it('heat the farm set for a wait is its own, while only the farm’s beds heat to its targets (rethink spec 7.3a)', () => {
    const ours = new Map([['heater_bed', 50]]);
    const bedOnly = (target: number) =>
      warm({
        heaters: [
          { ...nozzle, target: 0 },
          { ...bed, target },
        ],
      });
    expect(farmWaitHeat(bedOnly(50), false, ours)).toBe(true);
    expect(farmWaitHeat(bedOnly(50), false, null)).toBe(false);
    expect(farmWaitHeat(bedOnly(55), false, ours)).toBe(false);
    // A nozzle a person heats, or a run of the farm's, is not a wait's heat.
    expect(farmWaitHeat(warm(), false, ours)).toBe(false);
    expect(farmWaitHeat(bedOnly(50), true, ours)).toBe(false);
  });

  it('holds as long as Klipper keeps the preparation for the next print', () => {
    expect(PREPARATION_HEAT_MS).toBe(FORGET_PREPARATION_S * 1000);
  });

  it('heat with no preparation is stray heat', () => {
    expect(preparationHeat(warm(), false, null, after(5_000))).toBe(false);
  });

  it("heat nobody has touched stays the preparation's, however long the printer waits", () => {
    const late = after(25 * 60_000);
    expect(preparationHeat(warm(), false, prepared, late)).toBe(true);
    // The nozzle went off by itself, or the farm switched it off.
    expect(preparationHeat(set(0, 50), false, prepared, late)).toBe(true);
  });

  it('a target a person set since is their heat, once Klipper has forgotten the preparation', () => {
    const late = after(PREPARATION_HEAT_MS + 1);
    expect(preparationHeat(set(150, 80), false, prepared, late)).toBe(false);
    expect(preparationHeat(set(230, 50), false, prepared, late)).toBe(false);
  });

  it('the bed the farm set over the preparation is not a person’s heat', () => {
    const late = after(PREPARATION_HEAT_MS + 1);
    const ours = new Map([['heater_bed', 60]]);
    expect(preparationHeat(set(150, 60), false, prepared, late, ours)).toBe(true);
    expect(preparationHeat(set(150, 65), false, prepared, late, ours)).toBe(false);
  });

  it("a print, a paused job, a run of the farm's and a cold printer are no preparation heat", () => {
    expect(preparationHeat(warm({ job: job('printing') }), false, prepared, after(5_000))).toBe(
      false,
    );
    expect(preparationHeat(warm({ job: job('paused') }), false, prepared, after(5_000))).toBe(
      false,
    );
    expect(preparationHeat(warm(), true, prepared, after(5_000))).toBe(false);
    expect(preparationHeat({ snapshot: snapshot() }, false, prepared, after(5_000))).toBe(false);
  });
});

describe('readyForCommand', () => {
  const bed = (target: number) => ({
    id: 'heater_bed',
    kind: 'bed' as const,
    temperature: 40,
    target,
    power: 1,
    maxPower: 1,
  });
  const view = (change: Partial<PrinterView>, snapshotChange: Partial<PrinterSnapshot> = {}) =>
    ({
      mode: 'manual',
      needsCheck: null,
      state: 'idle',
      snapshot: snapshot(snapshotChange),
      ...change,
    }) as PrinterView;
  const ours = new Map([['heater_bed', 60]]);

  it('accepts an idle printer, in manual mode too', () => {
    expect(readyForCommand(view({}), null)).toBe(true);
    expect(readyForCommand(view({ mode: 'auto' }), null)).toBe(true);
  });

  it('accepts a printer heating to the farm’s own targets', () => {
    expect(readyForCommand(view({ state: 'heating' }, { heaters: [bed(60)] }), ours)).toBe(true);
  });

  it('refuses one heating to another target', () => {
    expect(readyForCommand(view({ state: 'heating' }, { heaters: [bed(70)] }), ours)).toBe(false);
  });

  it('refuses a printer heating when the farm set no target', () => {
    expect(readyForCommand(view({ state: 'heating' }, { heaters: [bed(60)] }), null)).toBe(false);
  });

  it('refuses a printer that heats something else too', () => {
    const extruder = {
      id: 'extruder',
      kind: 'extruder' as const,
      temperature: 40,
      target: 200,
      power: 1,
      maxPower: 1,
    };
    const heating = view({ state: 'heating' }, { heaters: [bed(60), extruder] });
    expect(readyForCommand(heating, ours)).toBe(false);
  });

  it('refuses a print that is heating up', () => {
    const job = {
      state: 'printing' as const,
      filename: 'a.gcode',
      progress: 0,
      printDurationS: 0,
      estimatedTotalS: null,
      pauseCause: null,
      message: null,
      excludedObjects: null,
    };
    const printing = view({ state: 'heating' }, { heaters: [bed(60)], job });
    expect(readyForCommand(printing, ours)).toBe(false);
  });

  it('takes stray heat a person chose to ignore, whatever its targets', () => {
    const heating = view({ state: 'heating' }, { heaters: [bed(70)] });
    expect(readyForCommand(heating, null, true)).toBe(true);
    expect(readyForCommand(heating, ours, true)).toBe(true);
  });

  it('never ignores a print that heats, or a printer waiting for a person', () => {
    const job = { ...snapshot().job, state: 'printing' as const };
    const printing = view({ state: 'heating' }, { heaters: [bed(60)], job });
    expect(readyForCommand(printing, null, true)).toBe(false);
    expect(readyForCommand(view({ state: 'awaiting_clear' }), null, true)).toBe(false);
    expect(readyForCommand(view({ needsCheck: { reason: 'restart' } }), null, true)).toBe(false);
  });

  it('takes a printer out of service for a start a person sent in repair, and nothing else', () => {
    const inRepair = view({ mode: 'out_of_service' });
    expect(readyForCommand(inRepair, null, false, true)).toBe(true);
    expect(
      readyForCommand(view({ mode: 'out_of_service', state: 'printing' }), null, false, true),
    ).toBe(false);
    expect(
      readyForCommand(
        view({ mode: 'out_of_service', needsCheck: { reason: 'restart' } }),
        null,
        false,
        true,
      ),
    ).toBe(false);
  });

  it('refuses a printer out of service, needing a check or waiting for its plate', () => {
    expect(readyForCommand(view({ mode: 'out_of_service' }), null)).toBe(false);
    expect(readyForCommand(view({ needsCheck: { reason: 'restart' } }), null)).toBe(false);
    expect(readyForCommand(view({ state: 'awaiting_clear' }), null)).toBe(false);
  });
});

describe('emergencyStopRefusal', () => {
  it.each([
    ['online', 'ready', null],
    ['online', 'startup', null],
    ['online', 'shutdown', 'already_shut_down'],
    ['online', 'error', 'already_shut_down'],
    ['online', 'disconnected', 'offline'],
    ['online', null, 'offline'],
    ['connecting', 'ready', 'offline'],
  ] as const)('%s with Klipper %s answers %s', (connection, klippy, refusal) => {
    expect(emergencyStopRefusal({ connection, klippy })).toBe(refusal);
  });
});

describe('restartDue', () => {
  it.each([
    ['online', 'ready', 'standby', true],
    ['online', 'ready', 'complete', true],
    ['online', 'ready', 'cancelled', true],
    ['online', 'ready', 'error', true],
    ['online', 'ready', 'printing', false],
    ['online', 'ready', 'paused', false],
    ['online', 'shutdown', 'printing', true],
    ['online', 'error', 'standby', true],
    ['online', 'startup', 'standby', false],
    ['online', 'disconnected', 'standby', false],
    ['connecting', 'ready', 'standby', false],
  ] as const)('%s with Klipper %s and a job %s answers %s', (connection, klippy, job, due) => {
    expect(
      restartDue(snapshot({ connection, klippy, job: { ...snapshot().job, state: job } })),
    ).toBe(due);
  });
});

describe('restartRefusal', () => {
  it.each([
    ['online', 'shutdown', null],
    ['online', 'error', null],
    ['online', 'ready', 'not_shut_down'],
    ['online', 'startup', 'not_shut_down'],
    ['online', 'disconnected', 'offline'],
    ['online', null, 'offline'],
    ['connecting', 'shutdown', 'offline'],
  ] as const)('%s with Klipper %s answers %s', (connection, klippy, refusal) => {
    expect(restartRefusal({ connection, klippy })).toBe(refusal);
  });

  it.each([
    ['firmware', 'ready', null],
    ['firmware', 'startup', null],
    ['firmware', 'shutdown', null],
    ['klipper', 'ready', 'not_shut_down'],
    ['klipper', 'startup', 'not_shut_down'],
    ['klipper', 'error', null],
  ] as const)(
    'a %s restart that may interrupt, with Klipper %s, answers %s',
    (kind, klippy, refusal) => {
      expect(restartRefusal({ connection: 'online', klippy }, { kind, interrupt: true })).toBe(
        refusal,
      );
    },
  );

  it('a firmware restart of a Klipper that runs needs leave to interrupt', () => {
    const ready = { connection: 'online', klippy: 'ready' };
    expect(restartRefusal(ready, { kind: 'firmware', interrupt: false })).toBe('not_shut_down');
    expect(
      restartRefusal(
        { connection: 'online', klippy: 'disconnected' },
        {
          kind: 'firmware',
          interrupt: true,
        },
      ),
    ).toBe('offline');
  });
});

describe('filament out after printing on (F213 design 4.5)', () => {
  const empty = [
    { name: 'runout', kind: 'switch' as const, enabled: true, filamentDetected: false },
  ];
  const loaded = [
    { name: 'runout', kind: 'switch' as const, enabled: true, filamentDetected: true },
  ];
  const off = [{ name: 'runout', kind: 'switch' as const, enabled: false, filamentDetected: true }];
  const counting = snapshot({
    job: { ...job('printing'), runoutLeftMm: 300 },
    filamentSensors: empty,
  });

  it('marks a printer whose runout macro counts, and keeps the mark after the print ended', () => {
    const ended = apply(
      connected,
      counting,
      snapshot({ job: job('complete'), filamentSensors: off }),
    );
    expect(apply(connected, counting).filamentOut).toBe(true);
    expect(ended.filamentOut).toBe(true);
  });

  it('clears the mark once a switched-on sensor reads filament', () => {
    const reloaded = apply(connected, counting, snapshot({ filamentSensors: loaded }));
    expect(reloaded.filamentOut).toBe(false);
  });

  it('keeps the mark while a sensor that is off says nothing', () => {
    expect(apply(connected, counting, snapshot({ filamentSensors: off })).filamentOut).toBe(true);
  });

  it('a filament loaded by hand clears it', () => {
    expect(filamentLoaded(apply(connected, counting)).filamentOut).toBe(false);
  });
});

describe('filament out on one head (untracked filament per head design 11.2)', () => {
  const reads = (left: boolean, right: boolean, rest: Partial<PrinterSnapshot> = {}) =>
    snapshot({
      filamentSensors: [
        { name: 'left', kind: 'switch', enabled: true, filamentDetected: left },
        { name: 'right', kind: 'switch', enabled: true, filamentDetected: right },
      ],
      ...rest,
    });
  const heads = {
    tools: [{ tool: 0 }, { tool: 1 }],
    sensorTools: { left: 0, right: 1 } as Record<string, number>,
  };
  const counting = { job: { ...job('printing'), runoutLeftMm: 300 }, activeTool: 0 };
  const fold = (known: typeof heads, ...snapshots: PrinterSnapshot[]) =>
    snapshots.reduce((state, next) => applySnapshot(state, next, null, known), connected);

  it('is the head that printed, and its own sensor ends it', () => {
    const out = fold(heads, reads(false, false, counting));
    expect(out).toMatchObject({ filamentOut: true, filamentOutTool: 0 });
    const ended = applySnapshot(out, reads(false, true), null, heads);
    expect(ended).toMatchObject({ filamentOut: true, filamentOutTool: 0 });
    expect(applySnapshot(ended, reads(true, false), null, heads)).toMatchObject({
      filamentOut: false,
      filamentOutTool: null,
    });
  });

  it('is the whole printer while its sensors watch no head', () => {
    const none = { ...heads, sensorTools: {} };
    const out = fold(none, reads(false, true, counting));
    expect(out).toMatchObject({ filamentOut: true, filamentOutTool: null });
    expect(applySnapshot(out, reads(true, true), null, none).filamentOut).toBe(false);
  });

  it('is the head whose sensor reads none when the one that prints has no sensor', () => {
    const right = { ...heads, sensorTools: { left: 1, right: 1 } };
    expect(fold(right, reads(true, false, counting)).filamentOutTool).toBe(1);
  });

  it('ends by all sensors when none watches the whole printer or its head any more', () => {
    const whole = fold({ ...heads, sensorTools: {} }, reads(false, true, counting));
    expect(applySnapshot(whole, reads(true, false), null, heads).filamentOut).toBe(true);
    expect(applySnapshot(whole, reads(true, true), null, heads).filamentOut).toBe(false);
    const left = fold(heads, reads(false, true, counting));
    const moved = { ...heads, sensorTools: { left: 1, right: 1 } };
    expect(left.filamentOutTool).toBe(0);
    expect(applySnapshot(left, reads(true, true), null, moved).filamentOut).toBe(false);
  });

  it('a spool put on another head leaves it', () => {
    const out = fold(heads, reads(false, true, counting));
    expect(filamentLoaded(out, 1).filamentOut).toBe(true);
    expect(filamentLoaded(out, 0)).toMatchObject({ filamentOut: false, filamentOutTool: null });
    expect(filamentLoaded(out).filamentOut).toBe(false);
  });
});

describe('why a print on one head paused (untracked filament per head design 11.2)', () => {
  const sensors: PrinterSnapshot['filamentSensors'] = [
    { name: 'left', kind: 'motion', enabled: true, filamentDetected: false },
    { name: 'right', kind: 'switch', enabled: true, filamentDetected: false },
  ];
  const cause = (ranOut: string[], activeTool: number, sensorTools: Record<string, number>) =>
    ownPauseCause(
      snapshot({
        filamentSensors: sensors,
        activeTool,
        job: { ...job('paused'), pauseCause: 'runout', ranOut },
      }),
      { tools: [{ tool: 0 }, { tool: 1 }], sensorTools },
    ).job.pauseCause;

  it('goes by the sensors of the head that prints and of the whole printer', () => {
    const heads = { left: 0, right: 1 };
    expect(cause(['right'], 0, heads)).toBeNull();
    expect(cause(['right'], 1, heads)).toBe('runout');
    expect(cause(['left', 'right'], 0, heads)).toBe('jam');
    expect(cause(['right'], 0, { left: 0 })).toBe('runout');
  });

  it('keeps what a printer says that names no sensors', () => {
    const paused = snapshot({ job: { ...job('paused'), pauseCause: 'runout' } });
    expect(ownPauseCause(paused, {}).job.pauseCause).toBe('runout');
  });
});

describe('an empty printer (untracked filament design 6)', () => {
  const reads = (filamentDetected: boolean) =>
    snapshot({
      filamentSensors: [{ name: 'runout', kind: 'switch', enabled: true, filamentDetected }],
    });
  const since = new Date('2026-12-10T14:20:00Z');
  const marked = markEmpty(connected, since, 'by_hand');

  it('keeps the mark while the sensor still reads the filament it had when marked', () => {
    expect(apply(marked, reads(true), reads(true)).emptied).toEqual({
      since,
      by: 'by_hand',
      sensorSeenEmpty: false,
    });
  });

  it('clears the mark once the sensor read none and then reads filament', () => {
    const seen = apply(marked, reads(false));
    expect(seen.emptied?.sensorSeenEmpty).toBe(true);
    expect(apply(seen, reads(true)).emptied).toBeNull();
  });

  it('keeps the mark on a printer without a switched-on sensor', () => {
    const off = snapshot({
      filamentSensors: [{ name: 'runout', kind: 'switch', enabled: false, filamentDetected: true }],
    });
    expect(apply(marked, off, off).emptied).not.toBeNull();
  });

  it('a filament loaded by hand clears it', () => {
    expect(filamentLoaded(marked).emptied).toBeNull();
  });
});

describe('otherHeat', () => {
  it('names a bed measurement while the printer heats or waits between its steps', () => {
    expect(otherHeat('heating', true, true)).toBe('measuring_bed');
    expect(otherHeat('idle', true, false)).toBe('measuring_bed');
  });

  it('names heat with nothing behind it apart from a print warming up', () => {
    expect(otherHeat('heating', false, true)).toBe('stray_heat');
    expect(otherHeat('heating', false, false)).toBeNull();
  });

  it('leaves every other state to its own word', () => {
    expect(otherHeat('printing', true, false)).toBeNull();
    expect(otherHeat('paused', false, true)).toBeNull();
    expect(otherHeat('idle', false, true)).toBeNull();
    expect(otherHeat('offline', true, true)).toBeNull();
  });
});
