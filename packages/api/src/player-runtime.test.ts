import {
  createFarmHooks,
  type DecideInput,
  type Decision,
  FakeClock,
  FakeScheduler,
  type NothingDecision,
  type PrinterView,
  type SchedulerModeSetting,
  type StartDecision,
} from '@plastic-barrel/core';
import { playerFixtures as cats } from '@plastic-barrel/core/testing';
import type { PlayerDecisionEntry } from '@plastic-barrel/db';
import { describe, expect, it } from 'vitest';
import { BedMeasurementRefused } from './bed-measure.ts';
import { OutsideRequests } from './outside-requests.ts';
import type { CheckResult } from './player-check.ts';
import { followPlayerTriggers, PLAYER_TICK_MS, PlayerRuntime } from './player-runtime.ts';
import type { StartRequest } from './print-start.ts';
import type { EndingPass } from './run-loops.ts';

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
    lackingBy: null,
    measurementFirst: null,
    awaitsConfirmation: [],
    passedOver: [],
    sentence:
      'Whiskers takes Wand handles x10 from Day: it ends at 14:00, the only plate that fits.',
    ...change,
  };
}

/** Whiskers ready in the cat room, with wand handles on the Day queue, which the farm walks. */
const READY_INPUT: DecideInput = cats.input(
  NOW,
  [cats.printer('whiskers', { queueIds: ['day'] })],
  [cats.queue('day', [cats.row('day', ['Wand handles x10'], 10)])],
);

function farm(options: {
  mode?: SchedulerModeSetting;
  decisions?: () => Decision[];
  check?: (decision: StartDecision) => CheckResult;
  input?: DecideInput;
  outside?: OutsideRequests;
  imagine?: ConstructorParameters<typeof PlayerRuntime>[0]['imagine'];
  /** A snapshot input that may change between runs; `input` when left out. */
  inputs?: () => DecideInput;
  /** Whether the farm can measure now; without it the runtime has no measurements. */
  measures?: boolean;
  /** Records what the heat of a wait does (spec 7.3a); none when left out. */
  heat?: string[];
  /** The printers a person's heat keeps from being ready; none when left out. */
  heldByHeat?: () => NothingDecision[];
  /** The passes about to end of files that repeat their plate; none when left out. */
  passes?: EndingPass[];
  /** Those of them on printers the scheduler starts nothing on. */
  given?: EndingPass[];
}) {
  const passes: string[] = [];
  const measured: Array<{ printerId: string; forced: boolean; plateBedC: number | null }> = [];
  let mode: SchedulerModeSetting = options.mode ?? 'on';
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
      snapshot: async () => ({
        input: options.inputs?.() ?? options.input ?? READY_INPUT,
        auto: [...(options.input ?? READY_INPUT).printers],
        busy: new Map(),
        ending: new Map(
          (options.passes ?? []).filter((one) => one.auto).map((one) => [one.printerId, one]),
        ),
        given: options.given ?? [],
        ...NO_VISITS,
      }),
    },
    loops: {
      endings: () => [...(options.passes ?? []), ...(options.given ?? [])],
      nextRow: (_printerId, runId, row) => passes.push(`${runId} for ${row?.rowId}`),
      endLoop: (_printerId, runId) => passes.push(`${runId} ends`),
    },
    ...(options.outside === undefined ? {} : { outside: options.outside }),
    ...(options.imagine === undefined ? {} : { imagine: options.imagine }),
    ...(options.measures === undefined
      ? {}
      : {
          measure: {
            startAutomatic: async (printerId, request) => {
              if (!options.measures) throw new BedMeasurementRefused('busy');
              measured.push({ printerId, ...request });
            },
          },
        }),
    heldByHeat: async () => options.heldByHeat?.() ?? [],
    ...(options.heat === undefined
      ? {}
      : {
          waitHeat: (() => {
            const heat = options.heat;
            const warming = new Set<string>();
            return {
              warming: () => [...warming],
              start: async (printerId: string, bedTempC: number) => {
                if (warming.has(printerId)) return;
                warming.add(printerId);
                heat.push(`warm ${printerId} ${bedTempC}`);
              },
              handOver: (printerId: string) => {
                warming.delete(printerId);
                heat.push(`hand over ${printerId}`);
              },
              stop: async (printerId: string) => {
                warming.delete(printerId);
                heat.push(`off ${printerId}`);
              },
            };
          })(),
        }),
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
    passes,
    measured,
    logged,
    timers,
    decides: () => decides,
    setMode: (next: SchedulerModeSetting) => {
      mode = next;
    },
  };
}

describe('a bed measurement the player placed (spec 10.6, bed level 6.2)', () => {
  const FIRST = { endsAt: new Date('2026-11-24T10:40:00Z'), forced: false };

  it('measures in front of the plate and starts the plate at a later decision', async () => {
    const { runtime, starts, measured, logged } = farm({
      measures: true,
      decisions: () => [start({ measurementFirst: FIRST })],
    });
    await runtime.run();
    expect(measured).toEqual([{ printerId: 'whiskers', forced: false, plateBedC: null }]);
    expect(starts).toEqual([]);
    expect(logged).toMatchObject([{ outcome: 'started', outcomeReason: 'bed_measurement_first' }]);
  });

  it('starts the plate when the printer cannot measure now', async () => {
    const { runtime, starts, measured } = farm({
      measures: false,
      decisions: () => [start({ measurementFirst: FIRST })],
    });
    await runtime.run();
    expect(measured).toEqual([]);
    expect(starts).toHaveLength(1);
  });

  it('measures a printer with nothing to print when one is due, never under a block', async () => {
    const due = { due: true, forced: false, expectedS: 1500, heatUpS: 600 };
    const input = (block: boolean): DecideInput =>
      cats.input(
        NOW,
        [
          cats.printer('whiskers', {
            queueIds: ['day'],
            measurement: due,
            block: block
              ? {
                  endsAt: new Date('2026-11-25T07:00:00Z'),
                  preheatS: 0,
                  autoStart: true,
                  measurementsAllowed: false,
                }
              : null,
          }),
        ],
        [cats.queue('day', [])],
      );
    const nothing = (): Decision[] => [
      {
        kind: 'nothing',
        printerId: 'whiskers',
        why: 'empty',
        passedOver: [],
        sentence: 'Nothing.',
      },
    ];
    const free = farm({ measures: true, input: input(false), decisions: nothing });
    await free.runtime.run();
    expect(free.measured).toEqual([{ printerId: 'whiskers', forced: false, plateBedC: null }]);
    const blocked = farm({ measures: true, input: input(true), decisions: nothing });
    await blocked.runtime.run();
    expect(blocked.measured).toEqual([]);
  });
});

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
    expect(await f.runtime.confirm('whiskers', 'tabby')).toBe('confirmed');
    expect(f.starts).toHaveLength(1);

    pick = start({ awaitsConfirmation: ['block'], rowId: 'clips' });
    await f.runtime.run();
    pick = start({ awaitsConfirmation: ['block'], rowId: 'mice' });
    await f.runtime.run();
    expect(f.runtime.waiting('whiskers')).toEqual({ reasons: ['block'] });
    expect(await f.runtime.confirm('mittens', 'tabby')).toBe('nothing');
  });

  it('another spool begins the wait again, and a confirmation given for the one before starts nothing', async () => {
    let filament = 'white';
    let pick = start({ awaitsConfirmation: ['filament_not_linked'] });
    const f = farm({
      decisions: () => [pick],
      inputs: () => ({
        ...READY_INPUT,
        printers: READY_INPUT.printers.map((printer) => ({ ...printer, filament })),
      }),
    });
    const waits = () => f.logged.filter((entry) => entry.outcome === 'waiting').length;
    await f.runtime.run();
    await f.runtime.run();
    expect(waits()).toBe(1);

    // The person saw white and pressed; grey is on the printer by then.
    filament = 'grey';
    expect(await f.runtime.changedSince('whiskers')).toBe(true);
    expect(await f.runtime.confirm('whiskers', 'tabby')).toBe('changed');
    expect(f.starts).toEqual([]);
    expect(waits()).toBe(2);
    expect(f.runtime.waiting('whiskers')).toEqual({ reasons: ['filament_not_linked'] });

    // Black is linked: the plate starts without a press.
    filament = 'black';
    pick = start();
    await f.runtime.run();
    expect(f.starts).toHaveLength(1);
  });

  it('a confirmation that names the wait counts for that spool and plate alone, however late', async () => {
    let filament = 'white';
    let pick = start({ awaitsConfirmation: ['filament_not_linked'] });
    const f = farm({
      decisions: () => [pick],
      inputs: () => ({
        ...READY_INPUT,
        printers: READY_INPUT.printers.map((printer) => ({ ...printer, filament })),
      }),
    });
    const waitId = () => f.runtime.last()?.decisions[0]?.waitId ?? '';
    await f.runtime.run();
    const white = waitId();
    expect(white).toMatch(/^[0-9a-f]{8}$/);
    await f.runtime.run();
    expect(waitId()).toBe(white);

    // Grey went on, and a run has seen it: the wait on the printer is the grey one's by now.
    filament = 'grey';
    await f.runtime.run();
    const grey = waitId();
    expect(grey).not.toBe(white);
    expect(await f.runtime.changedSince('whiskers', white)).toBe(true);
    expect(await f.runtime.confirm('whiskers', 'tabby', white)).toBe('changed');
    expect(f.starts).toEqual([]);

    pick = start({ awaitsConfirmation: ['filament_not_linked'], plateId: 'clips' });
    await f.runtime.run();
    expect(await f.runtime.confirm('whiskers', 'tabby', grey)).toBe('changed');
    expect(f.starts).toEqual([]);

    expect(await f.runtime.changedSince('whiskers', waitId())).toBe(false);
    expect(await f.runtime.confirm('whiskers', 'tabby', waitId())).toBe('confirmed');
    expect(f.starts).toHaveLength(1);
  });

  it('a wait says what there is to confirm now, when links changed meanwhile', async () => {
    let pick = start({ awaitsConfirmation: ['filament_unmapped'] });
    const f = farm({ decisions: () => [pick] });
    await f.runtime.run();
    pick = start({ awaitsConfirmation: ['filament_not_linked'] });
    await f.runtime.run();
    expect(f.runtime.waiting('whiskers')).toEqual({ reasons: ['filament_not_linked'] });
    expect(f.logged.filter((entry) => entry.outcome === 'waiting')).toHaveLength(1);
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
    const twoPrinters = cats.input(
      NOW,
      ['whiskers', 'tom'].map((name) => cats.printer(name, { queueIds: ['day'] })),
      [cats.queue('day', [cats.row('day', ['Wand handles x10'], 10)])],
    );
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

describe('an outside scheduler at work (rethink spec 11.6d, 11.6f, 11.6g)', () => {
  const posts = cats.row('night', ['Post base'], 1);
  const mice = cats.row('night', ['Laser mouse x4'], 8);
  const night = cats.queue('night', [posts, mice], {
    ends: 'here',
    schedulerId: 'longest-plate-first',
  });
  const rest = cats.queue('rest', [cats.row('rest', ['Feather clips x24'], 24)]);
  const whiskers = cats.printer('whiskers', { queueIds: ['night', 'rest'] });
  const outsideFarm = () => {
    const outside = new OutsideRequests();
    const f = farm({
      input: cats.input(NOW, [whiskers], [night, rest]),
      outside,
      decisions: () => [start({ queueId: 'rest', rowId: rest.rows[0]?.id ?? '' })],
    });
    return { ...f, outside };
  };
  const sentence = 'Whiskers takes the longest plate that ends while someone is here.';

  it('Whiskers reaching Night waits for its scheduler: one request, nothing started', async () => {
    const f = outsideFarm();
    await f.runtime.run();
    expect(f.starts).toEqual([]);
    expect(f.decides()).toBe(0);
    expect(f.outside.current('longest-plate-first')?.printers).toEqual([
      { printerId: 'whiskers', queueIds: ['night'], walked: [] },
    ]);
    // A run on the same farm keeps the request, so a slow scheduler is not asked anew.
    const request = f.outside.current('longest-plate-first');
    await f.runtime.run();
    expect(f.outside.current('longest-plate-first')).toBe(request);
    expect(f.outside.waiting('longest-plate-first')).toEqual({
      since: NOW,
      printerIds: ['whiskers'],
    });
  });

  it('an answer starts its plate and the log names the scheduler', async () => {
    const f = outsideFarm();
    await f.runtime.run();
    const outcomes = await f.runtime.answer('longest-plate-first', [
      { printerId: 'whiskers', kind: 'start', rowId: mice.id, plateId: 'Laser mouse x4', sentence },
    ]);
    expect(outcomes).toEqual([{ printerId: 'whiskers', outcome: 'started', reason: null }]);
    expect(f.starts).toEqual([
      expect.objectContaining({ printerId: 'whiskers', row: { rowId: mice.id, orderId: null } }),
    ]);
    expect(f.logged).toEqual([
      expect.objectContaining({ scheduler: 'longest-plate-first', outcome: 'started', sentence }),
    ]);
  });

  it('drops a plate that breaks Night’s conditions, a row of another queue and a printer it was not asked about', async () => {
    const f = outsideFarm();
    await f.runtime.run();
    const [conditions] = await f.runtime.answer('longest-plate-first', [
      { printerId: 'whiskers', kind: 'start', rowId: posts.id, plateId: 'Post base', sentence },
    ]);
    expect(conditions).toEqual({ printerId: 'whiskers', outcome: 'dropped', reason: 'conditions' });
    await f.runtime.run();
    const [wrong] = await f.runtime.answer('longest-plate-first', [
      {
        printerId: 'whiskers',
        kind: 'start',
        rowId: rest.rows[0]?.id ?? '',
        plateId: 'Feather clips x24',
        sentence,
      },
    ]);
    expect(wrong?.reason).toBe('wrong_queue');
    const [late] = await f.runtime.answer('longest-plate-first', [
      { printerId: 'mittens', kind: 'nothing', sentence: 'Mittens waits.' },
    ]);
    expect(late).toEqual({ printerId: 'mittens', outcome: 'dropped', reason: 'not_waiting' });
    expect(f.starts).toEqual([]);
    expect(f.logged.map((entry) => entry.outcomeReason)).toEqual([
      'conditions',
      'wrong_queue',
      'not_waiting',
    ]);
  });

  it('nothing from Night sends Whiskers on to the rest, where the player starts it', async () => {
    const f = outsideFarm();
    await f.runtime.run();
    await f.runtime.answer('longest-plate-first', [
      { printerId: 'whiskers', kind: 'nothing', sentence: 'Whiskers waits for the night.' },
    ]);
    await f.runtime.idle();
    expect(f.decides()).toBe(1);
    expect(f.starts).toEqual([expect.objectContaining({ printerId: 'whiskers' })]);
    expect(f.logged.map((entry) => [entry.scheduler, entry.outcome])).toEqual([
      ['longest-plate-first', 'none'],
      ['player', 'started'],
    ]);
  });

  it('switching off closes the request, and a late answer is dropped as off', async () => {
    const f = outsideFarm();
    await f.runtime.run();
    f.setMode('off');
    await f.runtime.run();
    expect(f.outside.current('longest-plate-first')).toBeNull();
    const [late] = await f.runtime.answer('longest-plate-first', [
      { printerId: 'whiskers', kind: 'start', rowId: mice.id, plateId: 'Laser mouse x4', sentence },
    ]);
    expect(late).toEqual({ printerId: 'whiskers', outcome: 'dropped', reason: 'off' });
    expect(f.starts).toEqual([]);
  });

  it('two printers of one answer take the last base: the second is dropped as row_done', async () => {
    const outside = new OutsideRequests();
    const mittens = cats.printer('mittens', { queueIds: ['night'] });
    const late = cats.queue('night', [posts], { schedulerId: 'longest-plate-first' });
    const f = farm({
      input: cats.input(cats.at('20:00'), [whiskers, mittens], [late, rest]),
      outside,
    });
    await f.runtime.run();
    const outcomes = await f.runtime.answer(
      'longest-plate-first',
      ['whiskers', 'mittens'].map((printerId) => ({
        printerId,
        kind: 'start' as const,
        rowId: posts.id,
        plateId: 'Post base',
        sentence,
      })),
    );
    expect(outcomes.map((one) => [one.printerId, one.outcome, one.reason])).toEqual([
      ['whiskers', 'started', null],
      ['mittens', 'dropped', 'row_done'],
    ]);
  });

  it('the print dialog asks Night’s scheduler as imagined, and takes the list order without an answer', async () => {
    const input = cats.input(NOW, [whiskers], [night, rest]);
    const answered = farm({
      input,
      imagine: {
        imagining: async () => new Set(['longest-plate-first']),
        ask: async (_id, situations) =>
          new Map(
            situations.map((one) => [
              one.key,
              { kind: 'start' as const, rowId: mice.id, plateId: 'Laser mouse x4', sentence },
            ]),
          ),
      },
    });
    const suggested = await answered.runtime.suggest('whiskers');
    expect(suggested.decision).toMatchObject({ kind: 'start', rowId: mice.id, sentence });
    expect(answered.starts).toEqual([]);
    const silent = farm({ input });
    const listed = await silent.runtime.suggest('whiskers');
    // The base breaks Night's conditions, so the list order takes the mice.
    expect(listed.decision).toMatchObject({
      kind: 'start',
      rowId: mice.id,
      sentence: 'whiskers takes Laser mouse x4 from night in list order.',
    });
  });
});

describe('a printer whose heaters a person left on', () => {
  const heat = (printerId: string): NothingDecision => ({
    kind: 'nothing',
    printerId,
    why: 'heat',
    passedOver: [],
    sentence: 'Murka has heaters on.',
  });

  it('is said to start nothing because of them, once, while the others start', async () => {
    const { runtime, starts, logged } = farm({ heldByHeat: () => [heat('murka')] });
    await runtime.run();
    await runtime.run();
    expect(new Set(starts.map((one) => one.printerId))).toEqual(new Set(['whiskers']));
    expect(runtime.last()?.decisions).toContainEqual(
      expect.objectContaining({ printerId: 'murka', kind: 'nothing', why: 'heat' }),
    );
    expect(logged.filter((one) => one.printerId === 'murka')).toMatchObject([
      { kind: 'nothing', outcome: 'none', reasons: { nothing: { why: 'heat' } } },
    ]);
  });

  it('is not held when it became ready since', async () => {
    const { runtime, starts, logged } = farm({ heldByHeat: () => [heat('whiskers')] });
    await runtime.run();
    expect(starts).toHaveLength(1);
    expect(logged.map((one) => one.kind)).toEqual(['start']);
  });
});

describe('a cleared printer waits for its visit before it chooses (rethink spec 7.3a)', () => {
  /** Whiskers cleared at 10:00 with the farm's ten minutes; Murka's plate still waits for a person. */
  const waiting = (clearing: string[]): DecideInput => {
    const base = cats.input(
      NOW,
      [cats.printer('Whiskers', { queueIds: ['day'], clearedAt: NOW })],
      [
        cats.queue('day', [
          cats.row('day', ['Wand handles x10'], 10),
          cats.row('day', ['Feather clips x24'], 24),
        ]),
      ],
      { location: { togetherS: 600 }, clearing: clearing.map(murkaOf) },
    );
    return base;
  };
  const murkaOf = () => cats.printer('Murka', { queueIds: ['day'] });

  it('starts nothing, measures nothing and logs the wait once while the visit has plates to clear', async () => {
    const due = { due: true, forced: false, expectedS: 1500, heatUpS: 600 };
    const input = waiting(['murka']);
    const measuring: DecideInput = {
      ...input,
      printers: input.printers.map((one) => ({ ...one, measurement: due })),
    };
    const { runtime, starts, measured, logged, decides } = farm({
      measures: true,
      input: measuring,
    });
    await runtime.run();
    await runtime.run();
    expect(starts).toEqual([]);
    expect(measured).toEqual([]);
    expect(decides()).toBe(0);
    expect(logged).toMatchObject([
      {
        printerId: 'whiskers',
        kind: 'nothing',
        outcome: 'none',
        sentence: 'Whiskers chooses its plate together with Murka, by 10:10.',
        reasons: {
          nothing: {
            why: 'together',
            together: {
              until: new Date('2026-11-24T10:10:00Z'),
              withPrinters: [{ id: 'murka', name: 'Murka' }],
              bedTempC: null,
            },
          },
        },
      },
    ]);
    expect(runtime.last()?.decisions).toMatchObject([
      {
        kind: 'nothing',
        why: 'together',
        together: { until: new Date('2026-11-24T10:10:00Z'), withPrinterIds: ['murka'] },
      },
    ]);
  });

  it('heats the bed to the lowest temperature it could need, then hands the heat to its start', async () => {
    const heat: string[] = [];
    let input = waiting(['murka']);
    input = {
      ...input,
      plates: new Map([...input.plates].map(([id, plate]) => [id, { ...plate, bedTempC: 60 }])),
    };
    let clearing = ['murka'];
    const visit = () => ({ ...input, clearing: clearing.map(murkaOf) });
    const { runtime, starts } = farm({ heat, inputs: visit });
    await runtime.run();
    await runtime.run();
    expect(heat).toEqual(['warm whiskers 60']);
    clearing = [];
    await runtime.run();
    expect(starts).toHaveLength(1);
    expect(heat).toEqual(['warm whiskers 60', 'hand over whiskers']);
  });

  it('switches the heat off when the wait ends with nothing to start', async () => {
    const heat: string[] = [];
    let clearing = ['murka'];
    const base = waiting(['murka']);
    const plates = new Map([...base.plates].map(([id, plate]) => [id, { ...plate, bedTempC: 60 }]));
    const visit = () => ({ ...base, plates, clearing: clearing.map(murkaOf) });
    const nothing = (): Decision[] => [
      {
        kind: 'nothing',
        printerId: 'whiskers',
        why: 'taken',
        passedOver: [],
        sentence: 'Printers decided before Whiskers took what its queues still needed.',
      },
    ];
    const { runtime } = farm({ heat, inputs: visit, decisions: nothing });
    await runtime.run();
    clearing = [];
    await runtime.run();
    expect(heat).toEqual(['warm whiskers 60', 'off whiskers']);
  });

  it('chooses once the visit has nothing left to clear', async () => {
    const { runtime, starts } = farm({ input: waiting([]) });
    await runtime.run();
    expect(starts).toHaveLength(1);
  });
});

describe('a run after a start looks at the printers that still wait (rethink spec 7.3a)', () => {
  it('ends the wait at once when a start took the last plate of the printer waited for', async () => {
    const tom = cats.printer('Tom', { queueIds: ['day'] });
    const whiskers = cats.printer('Whiskers', { queueIds: ['day'], clearedAt: NOW });
    const murka = cats.printer('Murka', { queueIds: ['day'], profileId: cats.KITTEN });
    const day = (kittens: number) =>
      cats.queue('day', [
        cats.row('day', ['Wand handles x10'], 60),
        cats.row('day', ['Feather clips x24'], 48),
        ...(kittens === 0 ? [] : [cats.row('day', ['Wand handles x8 (Kitten)'], kittens)]),
      ]);
    const location = { togetherS: 600 };
    let started = false;
    const { runtime, starts } = farm({
      // Tom starts in the first run, and with it the queue holds nothing more for Murka.
      inputs: () =>
        started
          ? cats.input(NOW, [whiskers], [day(0)], { location, clearing: [murka] })
          : cats.input(NOW, [tom, whiskers], [day(8)], { location, clearing: [murka] }),
      decisions: () => {
        const printerId = started ? 'whiskers' : 'tom';
        started = true;
        return [start({ printerId })];
      },
    });
    await runtime.run();
    expect(starts.map((one) => one.printerId)).toEqual(['tom', 'whiskers']);
  });
});

describe('a pass about to end of a file that repeats its plate (repeated G-code design 5.4)', () => {
  const pass = (change: Partial<EndingPass> = {}): EndingPass => ({
    printerId: 'whiskers',
    runId: 'pass-3',
    loopId: 'pass-1',
    versionId: 'handles-x10-v1',
    rowId: 'handles',
    passesLeft: null,
    auto: true,
    forRow: false,
    refilled: false,
    ...change,
  });
  const nothing: NothingDecision = {
    kind: 'nothing',
    printerId: 'whiskers',
    why: 'empty',
    passedOver: [],
    sentence: 'Whiskers has nothing to print.',
  };

  it('goes on for the row the scheduler chose, logs it once and starts nothing', async () => {
    const f = farm({ passes: [pass()], decisions: () => [start({ rowId: 'spares' })] });
    await f.runtime.run();
    await f.runtime.run();
    expect(f.passes).toEqual(['pass-3 for spares', 'pass-3 for spares']);
    expect(f.starts).toEqual([]);
    expect(f.logged).toMatchObject([{ outcome: 'started', outcomeReason: null }]);
  });

  it.each([
    ['another plate', start({ versionId: 'clips-v1', plateId: 'clips' }), 'repeats_end_first'],
    ['nothing', nothing, null],
    [
      'a bed measurement first',
      start({ measurementFirst: { endsAt: NOW, forced: true } }),
      'repeats_end_first',
    ],
  ])('ends when the scheduler chose %s', async (_, decision, outcomeReason) => {
    const f = farm({ passes: [pass()], measures: true, decisions: () => [decision] });
    await f.runtime.run();
    expect(f.passes).toEqual(['pass-3 ends']);
    expect(f.starts).toEqual([]);
    expect(f.measured).toEqual([]);
    expect(f.logged).toMatchObject([{ outcomeReason }]);
  });

  it('asks nobody to confirm the filament again, unless it was changed', async () => {
    const decisions = () => [start({ awaitsConfirmation: ['filament_not_linked'] })];
    const same = farm({ passes: [pass()], decisions });
    await same.runtime.run();
    expect(same.passes).toEqual(['pass-3 for handles']);
    expect(same.runtime.waiting('whiskers')).toBeNull();
    const other = farm({ passes: [pass({ refilled: true })], decisions });
    await other.runtime.run();
    expect(other.passes).toEqual(['pass-3 ends']);
  });

  it('does not make the farm decide again at once while others wait to choose together', async () => {
    // Murka waits for Barsik's plate; Whiskers' file goes on meanwhile.
    const waiting = ['murka', 'barsik'].map((name) =>
      cats.printer(name, { queueIds: ['day'], clearedAt: NOW }),
    );
    const day = [
      cats.row('day', ['Wand handles x10'], 60),
      cats.row('day', ['Feather clips x24'], 48),
    ];
    const input = cats.input(
      NOW,
      [cats.printer('whiskers', { queueIds: ['day'] }), ...waiting.slice(0, 1)],
      [cats.queue('day', day)],
      { location: { togetherS: 600 }, clearing: waiting.slice(1) },
    );
    let runs = 0;
    const decisions = () => {
      runs += 1;
      return runs > 3 ? [] : [start()];
    };
    const f = farm({ passes: [pass()], input, decisions });
    await f.runtime.run();
    expect(f.runtime.last()?.decisions).toHaveLength(2);
    expect(runs).toBe(1);
  });

  it('ends with auto starts off, and on a printer the scheduler starts nothing on', async () => {
    const off = farm({ mode: 'off', passes: [pass()] });
    await off.runtime.run();
    expect(off.passes).toEqual(['pass-3 ends']);
    const manual = farm({
      given: [pass({ printerId: 'mittens', runId: 'pass-2' })],
      decisions: () => [],
    });
    await manual.runtime.run();
    expect(manual.passes).toEqual(['pass-2 ends']);
  });

  it('ends when nobody decided for the printer, as before a block’s pre-heat', async () => {
    const f = farm({ passes: [pass()], decisions: () => [], input: cats.input(NOW, [], []) });
    await f.runtime.run();
    expect(f.passes).toEqual(['pass-3 ends']);
  });

  it('leaves a person’s loop to run, and ends one for a row that takes no more', async () => {
    const enough = cats.row('day', ['Wand handles x10'], 0);
    const needs = cats.row('day', ['Wand handles x10'], 10);
    const input = cats.input(
      NOW,
      [cats.printer('whiskers', { queueIds: ['day'], takes: () => false })],
      [cats.queue('day', [enough, needs])],
    );
    const versionId = 'Wand handles x10-v1';
    const run = async (change: Partial<EndingPass>, mode: SchedulerModeSetting = 'on') => {
      const passes = [pass({ auto: false, versionId, ...change })];
      const f = farm({ passes, input, mode, decisions: () => [] });
      await f.runtime.run();
      return f.passes;
    };
    expect(await run({ rowId: null })).toEqual([]);
    expect(await run({ forRow: true, rowId: needs.id })).toEqual([]);
    expect(await run({ forRow: true, rowId: enough.id })).toEqual(['pass-3 ends']);
    expect(await run({ forRow: true, rowId: enough.id }, 'off')).toEqual(['pass-3 ends']);
    expect(await run({ forRow: true, rowId: null })).toEqual(['pass-3 ends']);
  });

  describe('with an outside scheduler', () => {
    const handles = cats.row('night', ['Wand handles x10'], 20);
    const mice = cats.row('night', ['Laser mouse x4'], 8);
    const night = cats.queue('night', [mice, handles], { schedulerId: 'longest-plate-first' });
    const loop = { versionId: 'Wand handles x10-v1', freeAt: NOW };
    const input = cats.input(
      NOW,
      [cats.printer('whiskers', { queueIds: ['night'], loop })],
      [night],
    );
    const asked = async (passes = [pass({ versionId: loop.versionId })]) => {
      const outside = new OutsideRequests();
      const f = farm({ input, outside, passes });
      await f.runtime.run();
      return { ...f, outside };
    };
    const answer = { printerId: 'whiskers', kind: 'start' as const, sentence: 'Whiskers goes on.' };

    it('goes on for the first row that takes the plate until it answers', async () => {
      const f = await asked();
      expect(f.passes).toEqual([`pass-3 for ${handles.id}`]);
      expect(f.outside.current('longest-plate-first')?.printers).toHaveLength(1);
    });

    it('does what it answers, and asks no more about that pass', async () => {
      const f = await asked();
      const rowId = mice.id;
      await f.runtime.answer('longest-plate-first', [
        { ...answer, rowId, plateId: 'Laser mouse x4' },
      ]);
      expect(f.passes.at(-1)).toBe('pass-3 ends');
      const goesOn = await asked();
      await goesOn.runtime.answer('longest-plate-first', [
        { ...answer, rowId: handles.id, plateId: 'Wand handles x10' },
      ]);
      await goesOn.runtime.run();
      expect(goesOn.passes).toEqual(Array(3).fill(`pass-3 for ${handles.id}`));
      expect(goesOn.outside.current('longest-plate-first')).toBeNull();
      expect(goesOn.starts).toEqual([]);
    });

    it('ends at once when no row takes the plate', async () => {
      const f = await asked([pass({ versionId: 'post-v1' })]);
      expect(f.passes).toEqual(['pass-3 ends']);
    });
  });
});

describe('what makes the player look again (rethink spec 7.1, 7.3a)', () => {
  /** A printer of the cat room with a finished plate that nobody has cleared yet. */
  const finished = (change: object = {}): PrinterView =>
    ({
      id: 'murka',
      mode: 'auto',
      state: 'awaiting_clear',
      needsCheck: null,
      waitingSince: NOW,
      coolingUntil: null,
      remainingS: null,
      location: { id: cats.LOCATION },
      snapshot: { heaters: [], job: { state: 'complete' } },
      ...change,
    }) as unknown as PrinterView;

  function follow(loops?: { ending(printerId: string): EndingPass | null }) {
    let runs = 0;
    const hooks = createFarmHooks();
    const quiet = { onChange: () => () => {} };
    followPlayerTriggers(
      {
        run: async () => {
          runs += 1;
        },
      },
      {
        hooks,
        clock: new FakeClock(NOW),
        farm: { printerSettings: () => null, preparedAt: () => null },
        schedulerInputs: quiet,
        blocks: { schedule: quiet },
        schedulerMode: quiet,
        loops,
      } as unknown as Parameters<typeof followPlayerTriggers>[1],
    );
    return { hooks, runs: () => runs };
  }

  it.each([
    ['is switched to manual', { mode: 'manual' }],
    ['goes into repair', { mode: 'out_of_service' }],
    ['drops off the network', { state: 'offline' }],
    ['needs a check', { needsCheck: { reason: 'print_failed' } }],
    ['is left without filament', { empty: { since: NOW, by: 'person' } }],
    ['moves to another location', { location: { id: 'attic' } }],
  ])(
    'a printer others may wait for %s: the wait ends now, not at the next minute',
    async (_, change) => {
      const { hooks, runs } = follow();
      await hooks.printerUpdated.promise(finished());
      await hooks.printerUpdated.promise(finished());
      expect(runs()).toBe(0);
      await hooks.printerUpdated.promise(finished(change));
      expect(runs()).toBe(1);
      await hooks.printerUpdated.promise(finished(change));
      expect(runs()).toBe(1);
    },
  );

  it('a printer others may wait for is archived', async () => {
    const { hooks, runs } = follow();
    await hooks.printerUpdated.promise(finished());
    await hooks.printerRemoved.promise({ id: 'murka' });
    expect(runs()).toBe(1);
  });

  it('a pass about to end asks for one run, unless a person started it for no row', async () => {
    const pass = { runId: 'pass-1', auto: true, forRow: false } as EndingPass;
    let ending: EndingPass | null = null;
    const { hooks, runs } = follow({ ending: () => ending });
    const prints = finished({ state: 'printing' });
    await hooks.printerUpdated.promise(prints);
    expect(runs()).toBe(0);
    ending = pass;
    await hooks.printerUpdated.promise(prints);
    await hooks.printerUpdated.promise(prints);
    expect(runs()).toBe(1);
    ending = { ...pass, runId: 'pass-2' };
    await hooks.printerUpdated.promise(prints);
    expect(runs()).toBe(2);
    ending = { ...pass, runId: 'pass-3', auto: false };
    await hooks.printerUpdated.promise(prints);
    expect(runs()).toBe(2);
  });

  it('a printer cleared and ready asks for one run, not two', async () => {
    const { hooks, runs } = follow();
    await hooks.printerUpdated.promise(finished());
    await hooks.printerUpdated.promise(finished({ state: 'idle' }));
    expect(runs()).toBe(1);
  });
});
