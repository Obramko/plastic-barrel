import { describe, expect, it, vi } from 'vitest';
import { FakeClock } from '../clock.ts';
import { createFarmHooks, type FarmHooks, type SchedulerDecided } from '../hooks.ts';
import type { Scheduler } from '../light/runner.ts';
import type { ShiftEndGate } from '../presence/shift-end.ts';
import { bodyPlate, laserMouse, mouseOrder } from './fixtures/laser-mouse.ts';
import { exampleTime } from './fixtures/worked-example.ts';
import {
  type DecisionLog,
  type DecisionRun,
  type DispatchJobEnd,
  type DispatchJobFactory,
  type LoggedDecision,
  type PersonPick,
  SchedulerConflictError,
  type SchedulerInputSource,
  SchedulerLoop,
  type SchedulerMode,
  sameLoggedDecision,
} from './loop.ts';
import type {
  Reservation,
  ReservationStore,
  SchedulerInput,
  SchedulerPrinter,
  StartDecision,
} from './model.ts';

const MINUTE = 60_000;
const START = laserMouse().now;

/** Timers that fire when the test moves the fake clock. */
class FakeTimers implements Scheduler {
  readonly #clock: FakeClock;
  #timers: Array<{ at: number; fn: () => void }> = [];

  constructor(clock: FakeClock) {
    this.#clock = clock;
  }

  after(ms: number, fn: () => void): () => void {
    const timer = { at: this.#clock.now().getTime() + ms, fn };
    this.#timers.push(timer);
    return () => {
      this.#timers = this.#timers.filter((candidate) => candidate !== timer);
    };
  }

  /** Moves the clock by `ms`, firing every timer due on the way and letting its work settle. */
  async advance(ms: number): Promise<void> {
    const end = this.#clock.now().getTime() + ms;
    for (;;) {
      await settle();
      const due = this.#timers.filter((timer) => timer.at <= end).sort((a, b) => a.at - b.at)[0];
      if (due === undefined) break;
      this.#timers = this.#timers.filter((timer) => timer !== due);
      this.#clock.set(new Date(Math.max(due.at, this.#clock.now().getTime())));
      due.fn();
    }
    this.#clock.set(new Date(end));
    await settle();
  }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

class MemoryReservations implements ReservationStore {
  readonly rows = new Map<string, Reservation>();
  async list() {
    return [...this.rows.values()];
  }
  async save(reservation: Reservation) {
    this.rows.set(reservation.printerId, reservation);
  }
  async remove(printerId: string) {
    this.rows.delete(printerId);
  }
  async markPreheatSent(printerId: string, at: Date) {
    const row = this.rows.get(printerId);
    if (row === undefined) return null;
    const next = { ...row, preheatSentAt: at };
    this.rows.set(printerId, next);
    return next;
  }
  async markConfirmed(
    printerId: string,
    at: Date,
    by: { userId: string; username: string } | null,
  ) {
    const row = this.rows.get(printerId);
    if (row === undefined) return null;
    const next = {
      ...row,
      confirmedAt: at,
      confirmedById: by?.userId ?? null,
      confirmedBy: by?.username ?? null,
      frozen: true,
    };
    this.rows.set(printerId, next);
    return next;
  }
}

class MemoryLog implements DecisionLog {
  readonly entries: LoggedDecision[] = [];
  readonly picks: PersonPick[] = [];
  async appendPick(pick: PersonPick) {
    this.picks.push(pick);
  }
  async latest() {
    const byPrinter = new Map<string, LoggedDecision>();
    for (const entry of this.entries) byPrinter.set(entry.printerId, entry);
    return [...byPrinter.values()];
  }
  async append(entries: LoggedDecision[]) {
    this.entries.push(...entries);
  }
  async prune(before: Date) {
    const kept = this.entries.filter((entry) => entry.decidedAt >= before);
    const gone = this.entries.length - kept.length;
    this.entries.splice(0, this.entries.length, ...kept);
    return gone;
  }
  of(printerId: string) {
    return this.entries.filter((entry) => entry.printerId === printerId);
  }
}

function jobFactory() {
  const aborted: string[] = [];
  const started: Reservation[] = [];
  const interrupted: Reservation[] = [];
  /** How each started job reports its end, by printer: the latest job's. */
  const ends = new Map<string, (end: DispatchJobEnd) => void>();
  const factory: DispatchJobFactory = {
    start: vi.fn((reservation: Reservation, _plate, done: (end: DispatchJobEnd) => void) => {
      started.push(reservation);
      ends.set(reservation.printerId, done);
      return { abort: (reason: string) => aborted.push(`${reservation.plateId}: ${reason}`) };
    }),
    interrupted: vi.fn(async (reservation: Reservation) => {
      interrupted.push(reservation);
    }),
  };
  return { factory, aborted, started, interrupted, ends };
}

const PERSON = { userId: 'u-cat', username: 'whiskers' };

function setup(
  options: {
    mode?: SchedulerMode;
    input?: (base: SchedulerInput) => SchedulerInput;
    hooks?: FarmHooks;
    shiftEnd?: ShiftEndGate;
  } = {},
) {
  const clock = new FakeClock(START);
  const timers = new FakeTimers(clock);
  const reservations = new MemoryReservations();
  const log = new MemoryLog();
  const jobs = jobFactory();
  const errors: unknown[] = [];
  const state = {
    mode: options.mode ?? 'shadow',
    shape: options.input ?? ((base: SchedulerInput) => base),
  };
  const source: SchedulerInputSource = {
    snapshot: vi.fn(async () => state.shape({ ...laserMouse(), now: clock.now() })),
  };
  const loop = new SchedulerLoop({
    clock,
    input: source,
    reservations,
    log,
    mode: () => state.mode,
    jobs: jobs.factory,
    onError: (error) => errors.push(error),
    timers,
    ...(options.hooks === undefined ? {} : { hooks: options.hooks }),
    ...(options.shiftEnd === undefined ? {} : { shiftEnd: options.shiftEnd }),
  });
  return { clock, timers, reservations, log, jobs, errors, state, source, loop };
}

/** Pokes the loop and lets the coalescing window pass. */
async function pokeAndRun(
  context: ReturnType<typeof setup>,
  event: Parameters<SchedulerLoop['poke']>[0],
) {
  const done = context.loop.poke(event);
  await context.timers.advance(500);
  await done;
}

function withState(printerId: string, state: SchedulerPrinter['state']) {
  return (base: SchedulerInput): SchedulerInput => ({
    ...base,
    printers: base.printers.map((printer) =>
      printer.id === printerId ? { ...printer, state } : printer,
    ),
  });
}

/** A second plate of mouse bodies, so Luna has two candidates. */
function withSecondBodyPlate(base: SchedulerInput): SchedulerInput {
  return {
    ...base,
    plates: [
      ...base.plates,
      bodyPlate({ id: 'mouse-bodies-b', versionId: 'mouse-bodies-b-v1', name: 'Mouse bodies B' }),
    ],
  };
}

describe('SchedulerLoop', () => {
  it('a cleared plate gets a reservation in shadow mode, and no job', async () => {
    const context = setup();
    await context.loop.start();
    await context.timers.advance(500);
    await pokeAndRun(context, { kind: 'plate_cleared', printerId: 'luna' });
    expect(context.reservations.rows.get('luna')).toMatchObject({
      plateId: 'mouse-bodies',
      versionId: 'mouse-bodies-v1',
      orderId: 'laser-mice',
      preheatSentAt: null,
    });
    expect(context.loop.decisions().get('luna')?.kind).toBe('start');
    expect(context.loop.decisions().get('tiger')).toMatchObject({
      kind: 'wait',
      reason: 'no_matching_colour',
    });
    expect(context.jobs.factory.start).not.toHaveBeenCalled();
    expect(context.errors).toEqual([]);
  });

  it('never makes a job in shadow mode, even long after the pre-heat time', async () => {
    const context = setup();
    await context.loop.start();
    await context.timers.advance(60 * MINUTE);
    expect(context.reservations.rows.has('luna')).toBe(true);
    expect(context.jobs.factory.start).not.toHaveBeenCalled();
    expect(context.jobs.factory.interrupted).not.toHaveBeenCalled();
  });

  it('reads nothing and keeps no reservation when off', async () => {
    const context = setup({ mode: 'off' });
    await context.reservations.save({
      printerId: 'luna',
      plateId: 'mouse-bodies',
      versionId: 'mouse-bodies-v1',
      orderId: 'laser-mice',
      allocation: [],
      heatAt: START,
      printAt: START,
      endsAt: START,
      awaitsConfirmation: false,
      confirmedAt: null,
      confirmedById: null,
      confirmedBy: null,
      frozen: false,
      preheatSentAt: null,
      decision: {},
      createdAt: START,
    });
    await context.loop.start();
    await context.timers.advance(30 * MINUTE);
    expect(context.source.snapshot).not.toHaveBeenCalled();
    expect(context.reservations.rows.size).toBe(0);
    expect(context.loop.decisions().size).toBe(0);
    expect(context.jobs.factory.start).not.toHaveBeenCalled();
  });

  it('turning off drops the reservations and logs when the engine stopped', async () => {
    const context = setup();
    await context.loop.start();
    await context.timers.advance(500);
    context.state.mode = 'off';
    await pokeAndRun(context, { kind: 'settings_changed' });
    expect(context.reservations.rows.size).toBe(0);
    expect(context.log.of('luna').at(-1)).toMatchObject({
      mode: 'off',
      kind: 'none',
      reason: 'off',
    });
    expect(context.log.of('tiger').at(-1)).toMatchObject({ mode: 'off', kind: 'none' });
  });

  it('events within 500 ms make one run', async () => {
    const context = setup();
    await context.loop.start();
    await context.timers.advance(500);
    const before = vi.mocked(context.source.snapshot).mock.calls.length;
    const first = context.loop.poke({ kind: 'order_changed' });
    await context.timers.advance(200);
    const second = context.loop.poke({ kind: 'stock_changed' });
    await context.timers.advance(300);
    await Promise.all([first, second]);
    expect(vi.mocked(context.source.snapshot).mock.calls.length - before).toBe(1);
  });

  it('poke resolves after the run that saw the event', async () => {
    const context = setup();
    await context.loop.start();
    await context.timers.advance(500);
    context.state.shape = withState('luna', { kind: 'unavailable', reason: 'not_cleared' });
    let resolved = false;
    const done = context.loop.poke({ kind: 'printer_changed', printerId: 'luna' }).then(() => {
      resolved = true;
    });
    await settle();
    expect(resolved).toBe(false);
    await context.timers.advance(500);
    await done;
    expect(context.loop.decisions().has('luna')).toBe(false);
  });

  it('the slow tick runs every five minutes', async () => {
    const context = setup();
    await context.loop.start();
    await context.timers.advance(500);
    const before = vi.mocked(context.source.snapshot).mock.calls.length;
    await context.timers.advance(15 * MINUTE);
    expect(vi.mocked(context.source.snapshot).mock.calls.length - before).toBe(3);
  });

  it('a printing printer gets a likely decision, and a ready one none', async () => {
    const context = setup({
      input: withState('luna', {
        kind: 'busy',
        endsAt: new Date(START.getTime() + 60 * MINUTE),
        plateId: null,
        parts: [],
        paused: false,
      }),
    });
    await context.loop.start();
    await context.timers.advance(500);
    expect(context.loop.decisions().has('luna')).toBe(false);
    expect(context.loop.likely().get('luna')?.kind).toBe('start');
    expect(context.loop.likely().has('tiger')).toBe(false);
    expect(context.reservations.rows.has('luna')).toBe(false);
  });

  it('keeps no likely decisions while off', async () => {
    const context = setup({ mode: 'off' });
    await context.loop.start();
    await context.timers.advance(500);
    expect(context.loop.likely().size).toBe(0);
  });

  it('a printer that is no longer ready loses its reservation', async () => {
    const context = setup();
    await context.loop.start();
    await context.timers.advance(500);
    expect(context.reservations.rows.has('luna')).toBe(true);
    context.state.shape = withState('luna', {
      kind: 'busy',
      endsAt: new Date(START.getTime() + 60 * MINUTE),
      plateId: null,
      parts: [],
      paused: false,
    });
    await pokeAndRun(context, { kind: 'run_changed', printerId: 'luna' });
    expect(context.reservations.rows.has('luna')).toBe(false);
  });

  it('logs a decision once while it stays, and again when it changes', async () => {
    const context = setup();
    await context.loop.start();
    await context.timers.advance(20 * MINUTE);
    expect(context.log.of('luna')).toHaveLength(1);
    expect(context.log.of('luna')[0]).toMatchObject({
      mode: 'shadow',
      kind: 'start',
      plateId: 'mouse-bodies',
      orderId: 'laser-mice',
    });
    expect(context.log.of('luna')[0]?.explanation.length).toBeGreaterThan(0);
    context.state.shape = withState('luna', { kind: 'unavailable', reason: 'not_cleared' });
    await pokeAndRun(context, { kind: 'printer_changed', printerId: 'luna' });
    expect(context.log.of('luna').at(-1)).toMatchObject({ kind: 'none', reason: 'not_cleared' });
    expect(context.log.of('tiger')).toHaveLength(1);
  });

  it('a restart compares with the last logged decision', async () => {
    const context = setup();
    await context.loop.start();
    await context.timers.advance(500);
    await context.loop.stop();
    const again = new SchedulerLoop({
      clock: context.clock,
      input: context.source,
      reservations: context.reservations,
      log: context.log,
      mode: () => 'shadow',
      jobs: null,
      onError: (error) => context.errors.push(error),
      timers: context.timers,
    });
    await again.start();
    await context.timers.advance(500);
    expect(context.log.of('luna')).toHaveLength(1);
  });

  it('a restart with a reservation without a sent pre-heat decides again', async () => {
    const context = setup({ mode: 'on' });
    await context.loop.start();
    await context.timers.advance(500);
    const first = context.reservations.rows.get('luna');
    await context.loop.stop();
    context.reservations.rows.set('luna', {
      ...(first as Reservation),
      heatAt: new Date(START.getTime() + 30 * MINUTE),
    });
    await context.loop.start();
    await context.timers.advance(500);
    expect(context.reservations.rows.get('luna')?.heatAt).toEqual(context.clock.now());
  });

  it('a restart with a sent pre-heat asks the job to switch off, only when on', async () => {
    for (const mode of ['on', 'shadow'] as const) {
      const context = setup({ mode });
      await context.reservations.save({
        printerId: 'luna',
        plateId: 'mouse-bodies',
        versionId: 'mouse-bodies-v1',
        orderId: 'laser-mice',
        allocation: [],
        heatAt: START,
        printAt: START,
        endsAt: START,
        awaitsConfirmation: false,
        confirmedAt: null,
        confirmedById: null,
        confirmedBy: null,
        frozen: false,
        preheatSentAt: START,
        decision: {},
        createdAt: START,
      });
      await context.loop.start();
      expect(context.jobs.interrupted).toHaveLength(mode === 'on' ? 1 : 0);
    }
  });

  it('when on, a reservation gets its job at its pre-heat time', async () => {
    const later = new Date(START.getTime() + 20 * MINUTE);
    const context = setup({
      mode: 'on',
      input: (base) => ({
        ...base,
        printers: base.printers.map((printer) => ({
          ...printer,
          state: { kind: 'busy', endsAt: later, plateId: null, parts: [], paused: false },
        })),
      }),
    });
    await context.loop.start();
    await context.timers.advance(500);
    context.state.shape = (base) => base;
    await pokeAndRun(context, { kind: 'plate_cleared', printerId: 'luna' });
    expect(context.jobs.started.map((reservation) => reservation.printerId)).toEqual(['luna']);
  });

  it('when on, a changed reservation aborts the old job', async () => {
    const context = setup({ mode: 'on' });
    await context.loop.start();
    await context.timers.advance(500);
    expect(context.jobs.started).toHaveLength(1);
    context.state.shape = (base) => ({
      ...base,
      plates: [bodyPlate({ id: 'mouse-bodies-b', versionId: 'mouse-bodies-b-v1' })],
    });
    await pokeAndRun(context, { kind: 'order_changed' });
    expect(context.jobs.aborted).toEqual(['mouse-bodies: the reservation changed']);
    expect(context.jobs.started.map((reservation) => reservation.plateId)).toEqual([
      'mouse-bodies',
      'mouse-bodies-b',
    ]);
  });

  it('leaving the mode on aborts the jobs', async () => {
    const context = setup({ mode: 'on' });
    await context.loop.start();
    await context.timers.advance(500);
    context.state.mode = 'shadow';
    await pokeAndRun(context, { kind: 'settings_changed' });
    expect(context.jobs.aborted).toHaveLength(1);
    expect(context.jobs.started).toHaveLength(1);
  });

  it('no job before a confirmation the reservation awaits', async () => {
    // A slot without linked filaments needs a person to confirm the start.
    const context = setup({
      mode: 'on',
      input: (base) => ({
        ...base,
        plates: base.plates.map((plate) => ({
          ...plate,
          slots: plate.slots.map((slot) => ({ ...slot, compatibleFilamentIds: null })),
        })),
      }),
    });
    await context.loop.start();
    await context.timers.advance(30 * MINUTE);
    expect(context.loop.decisions().get('luna')).toMatchObject({
      kind: 'start',
      awaitsConfirmation: true,
    });
    expect(context.jobs.started).toEqual([]);
  });

  it('a job that ends with its print leaves the printer to its run', async () => {
    const context = setup({ mode: 'on' });
    await context.loop.start();
    await context.timers.advance(500);
    context.state.shape = withState('luna', {
      kind: 'busy',
      endsAt: new Date(START.getTime() + 60 * MINUTE),
      plateId: 'mouse-bodies',
      parts: [],
      paused: false,
    });
    context.jobs.ends.get('luna')?.({ kind: 'started' });
    await context.timers.advance(500);
    expect(context.reservations.rows.has('luna')).toBe(false);
    expect(context.jobs.started).toHaveLength(1);
  });

  it('a printer busy with its job keeps the reservation; the job is not started twice', async () => {
    const context = setup({ mode: 'on' });
    await context.loop.start();
    await context.timers.advance(500);
    context.state.shape = withState('luna', {
      kind: 'busy',
      endsAt: new Date(Number.NaN),
      plateId: 'mouse-bodies',
      parts: [],
      paused: false,
    });
    await pokeAndRun(context, { kind: 'run_changed', printerId: 'luna' });
    await context.timers.advance(10 * MINUTE);
    expect(context.reservations.rows.has('luna')).toBe(true);
    expect(context.jobs.started).toHaveLength(1);
    expect(context.jobs.aborted).toEqual([]);
  });

  it('a start a person cancelled makes the printer wait until its next clear', async () => {
    const context = setup({ mode: 'on' });
    await context.loop.start();
    await context.timers.advance(500);
    context.jobs.ends.get('luna')?.({ kind: 'cancelled_by_person' });
    await context.timers.advance(500);
    expect(context.loop.decisions().get('luna')).toMatchObject({
      kind: 'wait',
      reason: 'cancelled_by_person',
    });
    await context.timers.advance(30 * MINUTE);
    expect(context.jobs.started).toHaveLength(1);
    await pokeAndRun(context, { kind: 'plate_cleared', printerId: 'luna' });
    expect(context.jobs.started).toHaveLength(2);
  });

  it('a start ended after its pre-heat was sent never starts again before the next clear', async () => {
    for (const end of [
      { kind: 'cancelled_by_person' as const },
      { kind: 'failed' as const, reason: 'the printer refused it', retry: 'after_clear' as const },
    ]) {
      const context = setup({ mode: 'on' });
      await context.loop.start();
      await context.timers.advance(500);
      // The job recorded its pre-heat, as a real one does once the printer acknowledged it.
      await context.reservations.markPreheatSent('luna', context.clock.now());
      context.jobs.ends.get('luna')?.(end);
      await context.timers.advance(500);
      await context.timers.advance(30 * MINUTE);
      expect(context.jobs.started, end.kind).toHaveLength(1);
      expect(context.reservations.rows.has('luna'), end.kind).toBe(false);
      await pokeAndRun(context, { kind: 'plate_cleared', printerId: 'luna' });
      expect(context.jobs.started, end.kind).toHaveLength(2);
    }
  });

  it('cancelNext during a job’s pre-heat stops the job', async () => {
    const context = setup({ mode: 'on' });
    await context.loop.start();
    await context.timers.advance(500);
    await context.reservations.markPreheatSent('luna', context.clock.now());
    const cancelled = context.loop.cancelNext('luna', PERSON);
    await context.timers.advance(500);
    await cancelled;
    expect(context.jobs.aborted).toEqual(['mouse-bodies: the printer waits for a person']);
    expect(context.reservations.rows.has('luna')).toBe(false);
    await context.timers.advance(30 * MINUTE);
    expect(context.jobs.started).toHaveLength(1);
  });

  it('a start the printer refused waits until the next clear', async () => {
    const context = setup({ mode: 'on' });
    await context.loop.start();
    await context.timers.advance(500);
    context.jobs.ends.get('luna')?.({
      kind: 'failed',
      reason: 'the printer refused it',
      retry: 'after_clear',
    });
    await context.timers.advance(500);
    expect(context.loop.decisions().get('luna')).toMatchObject({
      kind: 'wait',
      reason: 'start_failed',
      text: 'its last start failed: the printer refused it',
    });
    expect(context.reservations.rows.has('luna')).toBe(false);
    await context.timers.advance(60 * MINUTE);
    expect(context.jobs.started).toHaveLength(1);
    await pokeAndRun(context, { kind: 'plate_cleared', printerId: 'luna' });
    expect(context.jobs.started).toHaveLength(2);
  });

  it('a start the scheduler’s own check stopped tries again at the tick, not at once', async () => {
    const context = setup({ mode: 'on' });
    await context.loop.start();
    await context.timers.advance(500);
    context.jobs.ends.get('luna')?.({ kind: 'failed', reason: 'manual', retry: 'after_tick' });
    await context.timers.advance(500);
    expect(context.loop.decisions().get('luna')).toMatchObject({ reason: 'start_failed' });
    await pokeAndRun(context, { kind: 'order_changed' });
    expect(context.jobs.started).toHaveLength(1);
    await context.timers.advance(5 * MINUTE);
    expect(context.jobs.started).toHaveLength(2);
  });

  it('confirmStart on a printer not awaiting one throws', async () => {
    const context = setup();
    await context.loop.start();
    await context.timers.advance(500);
    await expect(context.loop.confirmStart('luna', PERSON)).rejects.toBeInstanceOf(
      SchedulerConflictError,
    );
    await expect(context.loop.confirmStart('tiger', PERSON)).rejects.toBeInstanceOf(
      SchedulerConflictError,
    );
  });

  it('confirmStart freezes a start that awaits a confirmation', async () => {
    const context = setup();
    await context.loop.start();
    await context.timers.advance(500);
    const row = context.reservations.rows.get('luna') as Reservation;
    context.reservations.rows.set('luna', { ...row, awaitsConfirmation: true });
    const done = context.loop.confirmStart('luna', PERSON);
    await context.timers.advance(500);
    await done;
    expect(context.reservations.rows.get('luna')).toMatchObject({
      confirmedBy: 'whiskers',
      frozen: true,
    });
  });

  it('cancelNext makes the printer wait until its next clear', async () => {
    const context = setup();
    await context.loop.start();
    await context.timers.advance(500);
    const cancelled = context.loop.cancelNext('luna', PERSON);
    await context.timers.advance(500);
    await cancelled;
    expect(context.loop.decisions().get('luna')).toMatchObject({
      kind: 'wait',
      reason: 'cancelled_by_person',
    });
    expect(context.reservations.rows.has('luna')).toBe(false);
    await context.timers.advance(10 * MINUTE);
    expect(context.loop.decisions().get('luna')?.kind).toBe('wait');
    await pokeAndRun(context, { kind: 'plate_cleared', printerId: 'luna' });
    expect(context.loop.decisions().get('luna')?.kind).toBe('start');
  });

  it('switchNext refuses a plate the printer cannot take', async () => {
    const context = setup();
    await context.loop.start();
    await context.timers.advance(500);
    const switched = context.loop.switchNext('luna', 'no-such-plate', PERSON);
    const outcome = expect(switched).rejects.toBeInstanceOf(SchedulerConflictError);
    await context.timers.advance(1000);
    await outcome;
    expect(context.loop.decisions().get('luna')?.kind).toBe('start');
  });

  it('switchNext on a printing printer pins the plate through its clear, then reserves it', async () => {
    const printing = (base: SchedulerInput) =>
      withState('luna', {
        kind: 'busy',
        endsAt: new Date(START.getTime() + 60 * MINUTE),
        plateId: null,
        parts: [],
        paused: false,
      })(withSecondBodyPlate(base));
    const context = setup({ input: printing });
    await context.loop.start();
    await context.timers.advance(500);
    const likely = () => context.loop.likely().get('luna');
    expect(likely()).toMatchObject({ kind: 'start', chosen: { plateId: 'mouse-bodies' } });
    const switched = context.loop.switchNext('luna', 'mouse-bodies-b', PERSON);
    await context.timers.advance(500);
    await switched;
    expect(likely()).toMatchObject({ kind: 'start', chosen: { plateId: 'mouse-bodies-b' } });
    context.state.shape = withSecondBodyPlate;
    await pokeAndRun(context, { kind: 'plate_cleared', printerId: 'luna' });
    expect(context.reservations.rows.get('luna')?.plateId).toBe('mouse-bodies-b');
    const weighed = () =>
      (context.loop.decisions().get('luna') as StartDecision).passedOver.map(
        (entry) => entry.option.plateId,
      );
    // Only the pinned plate is weighed until the clear after its print, then every plate again.
    expect(weighed()).toEqual([]);
    await pokeAndRun(context, { kind: 'plate_cleared', printerId: 'luna' });
    expect(weighed()).toEqual(['mouse-bodies']);
  });

  it('a switch logs who picked and whether it was the scheduler’s choice', async () => {
    const context = setup({ input: withSecondBodyPlate });
    await context.loop.start();
    await context.timers.advance(500);
    const switched = context.loop.switchNext('luna', 'mouse-bodies-b', PERSON);
    await context.timers.advance(500);
    await switched;
    expect(context.log.picks).toEqual([
      {
        printerId: 'luna',
        pickedAt: context.clock.now(),
        by: PERSON,
        kind: 'switch',
        plateId: 'mouse-bodies-b',
        schedulerPlateId: 'mouse-bodies',
        matched: false,
      },
    ]);
  });

  it('a confirmation logs the pick of the scheduler’s plate', async () => {
    const context = setup();
    await context.loop.start();
    await context.timers.advance(500);
    const row = context.reservations.rows.get('luna') as Reservation;
    context.reservations.rows.set('luna', { ...row, awaitsConfirmation: true });
    const done = context.loop.confirmStart('luna', PERSON);
    await context.timers.advance(500);
    await done;
    expect(context.log.picks).toMatchObject([
      { printerId: 'luna', by: PERSON, kind: 'confirm', plateId: 'mouse-bodies', matched: true },
    ]);
  });

  it('confirmStart from the printer records no person', async () => {
    const context = setup();
    await context.loop.start();
    await context.timers.advance(500);
    const row = context.reservations.rows.get('luna') as Reservation;
    context.reservations.rows.set('luna', { ...row, awaitsConfirmation: true });
    const done = context.loop.confirmStart('luna', null);
    await context.timers.advance(500);
    await done;
    expect(context.reservations.rows.get('luna')).toMatchObject({
      confirmedById: null,
      confirmedBy: null,
      frozen: true,
    });
    expect(context.reservations.rows.get('luna')?.confirmedAt).not.toBeNull();
  });

  it('switchNext reserves another candidate of the printer, in shadow mode too', async () => {
    const context = setup({ input: withSecondBodyPlate });
    await context.loop.start();
    await context.timers.advance(500);
    expect(context.reservations.rows.get('luna')?.plateId).toBe('mouse-bodies');
    const switched = context.loop.switchNext('luna', 'mouse-bodies-b', PERSON);
    await context.timers.advance(500);
    await switched;
    expect(context.reservations.rows.get('luna')?.plateId).toBe('mouse-bodies-b');
    expect(context.log.of('luna').at(-1)).toMatchObject({
      kind: 'start',
      plateId: 'mouse-bodies-b',
    });
    expect(context.jobs.factory.start).not.toHaveBeenCalled();
  });

  it('candidates lists what the printer could print, also after a person narrowed it', async () => {
    const context = setup({ input: withSecondBodyPlate });
    await context.loop.start();
    await context.timers.advance(500);
    const plates = () =>
      context.loop
        .candidates('luna')
        .map((option) => option.plateId)
        .sort();
    expect(plates()).toEqual(['mouse-bodies', 'mouse-bodies-b']);
    const switched = context.loop.switchNext('luna', 'mouse-bodies-b', PERSON);
    await context.timers.advance(500);
    await switched;
    expect(plates()).toEqual(['mouse-bodies', 'mouse-bodies-b']);
    const cancelled = context.loop.cancelNext('luna', PERSON);
    await context.timers.advance(500);
    await cancelled;
    expect(plates()).toEqual(['mouse-bodies', 'mouse-bodies-b']);
    expect(context.loop.candidates('tiger')).toEqual([]);
    expect(context.loop.candidates('nobody')).toEqual([]);
  });

  it('onDecided hears every decision run, with its mode, until it stops listening', async () => {
    const context = setup();
    const heard: Array<{ mode: SchedulerMode; printers: string[] }> = [];
    const stop = context.loop.onDecided((decisions, mode) =>
      heard.push({ mode, printers: [...decisions.keys()].sort() }),
    );
    await context.loop.start();
    await context.timers.advance(500);
    expect(heard).toEqual([{ mode: 'shadow', printers: ['luna', 'tiger'] }]);
    expect(
      context.loop
        .input()
        ?.printers.map((printer) => printer.id)
        .sort(),
    ).toEqual(['luna', 'tiger']);
    context.state.mode = 'off';
    await pokeAndRun(context, { kind: 'settings_changed' });
    expect(heard.at(-1)).toEqual({ mode: 'off', printers: [] });
    expect(context.loop.input()).toBeNull();
    stop();
    context.state.mode = 'shadow';
    await pokeAndRun(context, { kind: 'settings_changed' });
    expect(heard).toHaveLength(2);
  });

  it('onRun hears each run with its events, times and outcome; waiting counts the events queued', async () => {
    const context = setup();
    const runs: DecisionRun[] = [];
    const stop = context.loop.onRun((run) => runs.push(run));
    await context.loop.start();
    expect(context.loop.waiting()).toBe(1);
    await context.timers.advance(500);
    expect(context.loop.waiting()).toBe(0);
    expect(runs).toEqual([
      {
        events: ['restart'],
        mode: 'shadow',
        startedAt: context.clock.now(),
        endedAt: context.clock.now(),
        failed: false,
      },
    ]);
    context.source.snapshot = vi.fn(async () => {
      throw new Error('the database went for a nap');
    });
    void context.loop.poke({ kind: 'order_changed' });
    void context.loop.poke({ kind: 'stock_changed' });
    expect(context.loop.waiting()).toBe(2);
    await context.timers.advance(500);
    await settle();
    expect(runs.at(-1)).toMatchObject({ events: ['order_changed', 'stock_changed'], failed: true });
    stop();
    await pokeAndRun(context, { kind: 'queue_changed' });
    expect(runs).toHaveLength(2);
  });

  it('mode reads the mode in force now', async () => {
    const context = setup();
    expect(context.loop.mode()).toBe('shadow');
    context.state.mode = 'off';
    expect(context.loop.mode()).toBe('off');
  });

  it('a failed run reports the error and the loop carries on', async () => {
    const context = setup();
    await context.loop.start();
    await context.timers.advance(500);
    vi.mocked(context.source.snapshot).mockRejectedValueOnce(new Error('database gone'));
    await pokeAndRun(context, { kind: 'order_changed' });
    expect(context.errors).toHaveLength(1);
    await pokeAndRun(context, { kind: 'order_changed' });
    expect(context.loop.decisions().get('luna')?.kind).toBe('start');
  });
});

describe('sameLoggedDecision', () => {
  const entry = (overrides: Partial<LoggedDecision> = {}): LoggedDecision => ({
    printerId: 'luna',
    decidedAt: START,
    mode: 'shadow',
    kind: 'start',
    reason: 'priority',
    plateId: 'mouse-bodies',
    versionId: 'mouse-bodies-v1',
    orderId: 'laser-mice',
    heatAt: START,
    printAt: START,
    endsAt: START,
    awaitsConfirmation: false,
    explanation: [],
    ...overrides,
  });
  const later = (minutes: number) => new Date(START.getTime() + minutes * MINUTE);

  it('a start due now at both runs is the same', () => {
    expect(sameLoggedDecision(entry(), entry({ decidedAt: later(30), heatAt: later(30) }))).toBe(
      true,
    );
  });

  it('a start moved by an hour is a change', () => {
    expect(sameLoggedDecision(entry({ heatAt: later(60) }), entry({ heatAt: later(120) }))).toBe(
      false,
    );
  });

  it('another rule for the same plate is the same', () => {
    expect(sameLoggedDecision(entry(), entry({ reason: 'only_option' }))).toBe(true);
  });

  it('another wait reason is a change', () => {
    const wait = { kind: 'wait' as const, plateId: null, versionId: null, orderId: null };
    expect(
      sameLoggedDecision(
        entry({ ...wait, reason: 'no_demand', heatAt: null }),
        entry({ ...wait, reason: 'no_queue', heatAt: null }),
      ),
    ).toBe(false);
  });

  it('another plate or another mode is a change', () => {
    expect(sameLoggedDecision(entry(), entry({ plateId: 'wand-handles' }))).toBe(false);
    expect(sameLoggedDecision(entry(), entry({ mode: 'on' }))).toBe(false);
  });
});

describe('SchedulerLoop hooks', () => {
  it('a rankCandidates tap reorders the plates a printer weighs', async () => {
    const plain = setup({ input: withSecondBodyPlate });
    await plain.loop.start();
    await plain.timers.advance(500);
    const engine = plain.loop.candidates('luna').map((option) => option.plateId);
    expect(engine).toHaveLength(2);

    const hooks = createFarmHooks();
    const seen: string[] = [];
    hooks.rankCandidates.tap('prefer-the-other', (options, { printerId, input }) => {
      seen.push(`${printerId}:${input.plates.length}`);
      return [...options].reverse();
    });
    const context = setup({ input: withSecondBodyPlate, hooks });
    await context.loop.start();
    await context.timers.advance(500);
    expect(seen).toContain(`luna:${withSecondBodyPlate(laserMouse()).plates.length}`);
    const decision = context.loop.decisions().get('luna');
    expect(decision?.kind === 'start' ? decision.chosen.plateId : null).toBe(engine[1]);
    expect(context.errors).toEqual([]);
  });

  it('a rankCandidates tap that throws leaves the engine order and is reported', async () => {
    const plain = setup({ input: withSecondBodyPlate });
    await plain.loop.start();
    await plain.timers.advance(500);

    const hooks = createFarmHooks();
    hooks.rankCandidates.tap('hairball', () => {
      throw new Error('hairball');
    });
    const context = setup({ input: withSecondBodyPlate, hooks });
    await context.loop.start();
    await context.timers.advance(500);
    expect(context.loop.decisions()).toEqual(plain.loop.decisions());
    expect(context.reservations.rows.get('luna')?.plateId).toBe(
      plain.reservations.rows.get('luna')?.plateId,
    );
    expect(context.errors).not.toEqual([]);
    expect(String((context.errors[0] as Error).message)).toContain('hairball');
  });

  it('schedulerDecided hears every run with its mode and decisions', async () => {
    const hooks = createFarmHooks();
    const heard: SchedulerDecided[] = [];
    hooks.schedulerDecided.tapPromise('listener', async (decided) => {
      heard.push(decided);
    });
    const context = setup({ hooks });
    await context.loop.start();
    await context.timers.advance(500);
    expect(heard).toHaveLength(1);
    expect(heard[0]?.mode).toBe('shadow');
    expect(heard[0]?.decidedAt).toEqual(context.clock.now());
    expect(heard[0]?.decisions).toEqual([...context.loop.decisions().values()]);
    // A listener gets its own copy: changing it changes nothing in the loop.
    for (const decision of heard[0]?.decisions ?? []) {
      (decision as { printerId: string }).printerId = 'stray-cat';
    }
    expect([...context.loop.decisions().keys()].sort()).toEqual(['luna', 'tiger']);
    expect([...context.loop.decisions().values()].map((d) => d.printerId).sort()).toEqual([
      'luna',
      'tiger',
    ]);

    context.state.mode = 'off';
    await pokeAndRun(context, { kind: 'settings_changed' });
    expect(heard.at(-1)).toMatchObject({ mode: 'off', decisions: [] });
  });

  it('a schedulerDecided listener that hangs or throws holds up no run', async () => {
    const hooks = createFarmHooks();
    hooks.schedulerDecided.tapPromise('hangs', () => new Promise(() => {}));
    hooks.schedulerDecided.tap('throws', () => {
      throw new Error('hairball');
    });
    const context = setup({ hooks });
    await context.loop.start();
    await context.timers.advance(500);
    await pokeAndRun(context, { kind: 'plate_cleared', printerId: 'luna' });
    expect(context.source.snapshot).toHaveBeenCalledTimes(2);
    expect(context.reservations.rows.has('luna')).toBe(true);
    expect(context.errors.map((error) => String((error as Error).message))).toEqual([
      expect.stringContaining('hairball'),
      expect.stringContaining('hairball'),
    ]);
  });
});

describe('SchedulerLoop and the end of a shift (shift-end spec 4, 5)', () => {
  /**
   * At 20:00 Ann is on site until 21:00, maybe until 23:30, and nobody comes before 08:00. Luna is
   * ready. The mouse tails come first but take two hours: if Ann leaves at 21:00 they would wait
   * all night, so Luna gets the half-hour bodies; if she stays, Luna gets the tails.
   */
  function annAndTails(base: SchedulerInput): SchedulerInput {
    const tails = bodyPlate({
      id: 'mouse-tails',
      versionId: 'mouse-tails-v1',
      name: 'Mouse tails x4',
      yields: { 'mouse-tail': 4 },
      roles: [{ partId: 'mouse-tail', roleId: 'body', slot: 0 }],
    });
    const tailOrder = mouseOrder('tails');
    const firstDemand = tailOrder.demand[0];
    if (firstDemand === undefined) throw new Error('no demand');
    return {
      ...base,
      plates: [bodyPlate({ durationS: 30 * 60 }), tails],
      orders: [
        { ...mouseOrder('laser-mice'), priority: 2 },
        { ...tailOrder, demand: [{ ...firstDemand, partId: 'mouse-tail' }] },
      ],
      people: { ...base.people, ann: { name: 'Ann' } },
      presence: [
        {
          locationId: 'farm',
          userId: 'ann',
          from: exampleTime('19:00'),
          to: exampleTime('21:00'),
          latestEnd: exampleTime('23:30'),
        },
        {
          locationId: 'farm',
          userId: 'whiskers',
          from: exampleTime('08:00', 1),
          to: exampleTime('20:00', 1),
        },
      ],
    };
  }

  const waiting = (until: Date | null): ShiftEndGate => ({
    closed: () => false,
    waitsFor: () => until,
  });

  it('lists Ann with Luna depending on her answer, and the choices', async () => {
    const context = setup({ input: annAndTails, shiftEnd: waiting(null) });
    await context.loop.start();
    await context.timers.advance(500);
    const [end] = context.loop.shiftEnds();
    expect(end).toMatchObject({
      userId: 'ann',
      earliestEnd: exampleTime('21:00'),
      latestEnd: exampleTime('23:30'),
      dependent: ['luna'],
      waitsUntil: null,
    });
    // The tails end at 22:10; with the clearing time the visit is done after it, rounded up.
    expect(end?.choices.map((c) => c.until)).toEqual([exampleTime('21:00'), exampleTime('22:15')]);
    expect(context.loop.decisions().get('luna')).toMatchObject({
      kind: 'start',
      chosen: { plateId: 'mouse-bodies' },
    });
  });

  it('Luna waits while the farm waits for the answer, and is planned for 21:00 once it ends', async () => {
    const until = new Date(START.getTime() + 15 * MINUTE);
    const context = setup({ input: annAndTails, shiftEnd: waiting(until) });
    await context.loop.start();
    await context.timers.advance(500);
    expect(context.loop.decisions().get('luna')).toEqual({
      printerId: 'luna',
      kind: 'wait',
      reason: 'awaits_shift_end',
      awaits: { userId: 'ann', until },
    });
    expect(context.reservations.rows.has('luna')).toBe(false);
    expect(context.log.of('luna').at(-1)?.explanation.join(' ')).toContain('for Ann to say');

    // The wait ends before the slow tick, and the loop decides again at once.
    await context.timers.advance(15 * MINUTE - 500);
    expect(context.loop.decisions().get('luna')).toMatchObject({
      kind: 'start',
      chosen: { plateId: 'mouse-bodies' },
    });
  });

  it('a closed question leaves Ann out', async () => {
    const context = setup({
      input: annAndTails,
      shiftEnd: { closed: () => true, waitsFor: () => exampleTime('23:00') },
    });
    await context.loop.start();
    await context.timers.advance(500);
    expect(context.loop.shiftEnds()).toEqual([]);
    expect(context.loop.decisions().get('luna')?.kind).toBe('start');
  });

  it('without a gate nothing waits', async () => {
    const context = setup({ input: annAndTails });
    await context.loop.start();
    await context.timers.advance(500);
    expect(context.loop.shiftEnds()).toEqual([]);
    expect(context.loop.decisions().get('luna')?.kind).toBe('start');
  });
});
