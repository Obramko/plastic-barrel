import {
  type DecideInput,
  type Decision,
  FakeClock,
  FakeScheduler,
  type SchedulerModeSetting,
  type StartDecision,
} from '@plastic-barrel/core';
import type { PlayerDecisionEntry } from '@plastic-barrel/db';
import { describe, expect, it } from 'vitest';
import type { CheckResult } from './player-check.ts';
import { PLAYER_TICK_MS, PlayerRuntime } from './player-runtime.ts';
import type { StartRequest } from './print-start.ts';

/** A snapshot's visit part with nothing waiting. */
const NO_VISITS = {
  waiting: new Map<string, Date>(),
  visitValues: {
    farmValues: {
      toleranceS: 0,
      intervalS: 0,
      idleAllowance: 0,
      clearMinS: 0,
      clearMaxS: 0,
      spoolChangeMaxS: 0,
    },
    people: {},
    lastVisitAt: {},
  },
};

const NOW = new Date('2026-11-24T10:00:00Z');

function start(change: Partial<StartDecision> = {}): StartDecision {
  return {
    kind: 'start',
    printerId: 'whiskers',
    queueId: 'day',
    rowId: 'handles',
    orderId: null,
    plateId: 'handles-x10',
    versionId: 'handles-x10-v1',
    group: 1,
    heatAt: NOW,
    printAt: new Date('2026-11-24T10:13:00Z'),
    blockEndsAt: null,
    endsAt: new Date('2026-11-24T14:00:00Z'),
    readyAt: new Date('2026-11-24T14:00:00Z'),
    rule: 'order',
    visitAt: null,
    withPrinterIds: [],
    others: [],
    measurementFirst: null,
    awaitsConfirmation: [],
    passedOver: [],
    sentence:
      'Whiskers takes Wand handles x10 from Day: it ends at 14:00, the only plate that fits.',
    ...change,
  };
}

const EMPTY_INPUT: DecideInput = {
  now: NOW,
  printers: [],
  queues: new Map(),
  plates: new Map(),
  orders: new Map(),
  locations: new Map(),
  printerNames: new Map([['whiskers', 'Whiskers']]),
};

function farm(options: {
  mode?: SchedulerModeSetting;
  decisions?: () => Decision[];
  check?: (decision: StartDecision) => CheckResult;
}) {
  let mode: SchedulerModeSetting = options.mode ?? 'player';
  const starts: StartRequest[] = [];
  const logged: Array<Omit<PlayerDecisionEntry, 'id'>> = [];
  let decides = 0;
  const clock = new FakeClock(NOW);
  const timers = new FakeScheduler(clock);
  const runtime = new PlayerRuntime({
    mode: async () => mode,
    scheduler: {
      id: 'player',
      decide: () => {
        decides += 1;
        return options.decisions?.() ?? [start()];
      },
    },
    inputs: {
      snapshot: async () => ({ input: EMPTY_INPUT, auto: [], busy: new Map(), ...NO_VISITS }),
    },
    check: async (decision) =>
      options.check?.(decision) ?? {
        ok: true,
        slots: [{ slot: 0, spoolId: null, filamentId: null, manual: null }],
      },
    starts: {
      start: async (request) => {
        starts.push(request);
        return `run-${starts.length}`;
      },
    },
    log: {
      add: async (entry) => {
        logged.push(entry);
        return `log-${logged.length}`;
      },
      prune: async () => 0,
    },
    clock,
    timers,
    onError: (error) => {
      throw error;
    },
  });
  return {
    runtime,
    starts,
    logged,
    timers,
    decides: () => decides,
    setMode: (next: SchedulerModeSetting) => {
      mode = next;
    },
  };
}

describe('the player at work (rethink spec 7.1, 10, 11.3, 12.2)', () => {
  it('with the switch off it decides nothing and starts nothing', async () => {
    const f = farm({ mode: 'off' });
    await f.runtime.run();
    expect(f.decides()).toBe(0);
    expect(f.starts).toEqual([]);
    expect(f.runtime.last()?.decisions).toEqual([]);
  });

  it('Whiskers ready: one start with its row, written to the log', async () => {
    const f = farm({});
    await f.runtime.run();
    expect(f.starts[0]?.printAt).toBeUndefined();
    expect(f.starts).toEqual([
      expect.objectContaining({
        printerId: 'whiskers',
        target: { kind: 'version', versionId: 'handles-x10-v1' },
        by: null,
        row: { rowId: 'handles', orderId: null },
      }),
    ]);
    expect(f.logged).toEqual([
      expect.objectContaining({ kind: 'start', outcome: 'started', printerName: 'whiskers' }),
    ]);
    expect(f.runtime.last()?.decisions[0]?.outcome).toBe('started');
  });

  it('two triggers at once: two decision runs at most, one start', async () => {
    let first = true;
    const f = farm({
      decisions: () => {
        const decisions = first ? [start()] : [];
        first = false;
        return decisions;
      },
    });
    await Promise.all([f.runtime.run(), f.runtime.run(), f.runtime.run()]);
    expect(f.decides()).toBe(2);
    expect(f.starts).toHaveLength(1);
  });

  it('a start the check refuses is dropped and logged with the reason', async () => {
    const f = farm({ check: () => ({ ok: false, reason: 'row_gone' }) });
    await f.runtime.run();
    expect(f.starts).toEqual([]);
    expect(f.logged).toEqual([
      expect.objectContaining({ outcome: 'dropped', outcomeReason: 'row_gone' }),
    ]);
  });

  it('a start that waits for a person starts on confirm, and is dropped when another row is picked', async () => {
    let pick = start({ awaitsConfirmation: ['block'] });
    const f = farm({ decisions: () => [pick] });
    await f.runtime.run();
    expect(f.starts).toEqual([]);
    expect(f.runtime.waiting('whiskers')).toEqual({ reasons: ['block'] });
    await f.runtime.run();
    expect(f.logged.filter((entry) => entry.outcome === 'waiting')).toHaveLength(1);
    expect(await f.runtime.confirm('whiskers', 'tabby')).toBe(true);
    expect(f.starts).toHaveLength(1);

    pick = start({ awaitsConfirmation: ['block'], rowId: 'clips' });
    await f.runtime.run();
    pick = start({ awaitsConfirmation: ['block'], rowId: 'mice' });
    await f.runtime.run();
    expect(f.runtime.waiting('whiskers')).toEqual({ reasons: ['block'] });
    expect(await f.runtime.confirm('mittens', 'tabby')).toBe(false);
  });

  it('an idle printer is logged once, not once a minute', async () => {
    const nothing: Decision = {
      kind: 'nothing',
      printerId: 'whiskers',
      why: 'empty',
      passedOver: [],
      sentence: "Whiskers's queues hold nothing to print.",
    };
    const f = farm({ decisions: () => [nothing] });
    f.runtime.start();
    await f.runtime.idle();
    await f.timers.advance(PLAYER_TICK_MS);
    await f.runtime.idle();
    await f.timers.advance(PLAYER_TICK_MS);
    await f.runtime.idle();
    f.runtime.stop();
    expect(f.decides()).toBe(3);
    expect(f.logged).toHaveLength(1);
  });

  it('switching off drops what waits', async () => {
    const f = farm({ decisions: () => [start({ awaitsConfirmation: ['pause_change'] })] });
    await f.runtime.run();
    f.setMode('off');
    await f.runtime.run();
    expect(f.runtime.waiting('whiskers')).toBeNull();
  });

  it('suggests for each printer alone, starting nothing', async () => {
    const seen: number[] = [];
    const f = farm({
      decisions: () => [start(), start({ printerId: 'tom' })],
    });
    const twoPrinters = {
      ...EMPTY_INPUT,
      printers: [
        { id: 'whiskers' } as DecideInput['printers'][number],
        { id: 'tom' } as DecideInput['printers'][number],
      ],
    };
    const runtime = new PlayerRuntime({
      mode: async () => 'off',
      scheduler: {
        id: 'player',
        decide: (input) => {
          seen.push(input.printers.length);
          return [start({ printerId: input.printers[0]?.id ?? '' })];
        },
      },
      inputs: {
        snapshot: async () => ({ input: twoPrinters, auto: [], busy: new Map(), ...NO_VISITS }),
      },
      check: async () => ({ ok: false, reason: 'unused' }),
      starts: { start: async () => 'never' },
      log: { add: async () => '', prune: async () => 0 },
      clock: new FakeClock(NOW),
      timers: new FakeScheduler(new FakeClock(NOW)),
      onError: (error) => {
        throw error;
      },
    });
    const { decisions } = await runtime.suggestEach(['whiskers', 'tom']);
    expect(decisions.map((one) => one.printerId)).toEqual(['whiskers', 'tom']);
    expect(seen).toEqual([1, 1]);
    expect(f.starts).toEqual([]);
  });

  it('holds the print until the end of the block the printer is under, and only then', async () => {
    const blockEndsAt = new Date('2026-11-24T10:20:00Z');
    const f = farm({ decisions: () => [start({ blockEndsAt })] });
    await f.runtime.run();
    expect(f.starts[0]?.printAt).toEqual(blockEndsAt);
  });
});
