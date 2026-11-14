import { describe, expect, it } from 'vitest';
import type { HeaterReading, JobSnapshot, JobState } from '../printer.ts';
import {
  currentSpools,
  estimateEndsAt,
  filamentKey,
  followJob,
  HeldTargets,
  heldSpools,
  longestTarget,
  type PrintRun,
  pauseChangeAt,
  printingSlot,
  type RunState,
  runCountsAsRunning,
  runFilaments,
} from './run.ts';

const PATH = 'Cat Café/Wand handles x4 v1.gcode';

function run(state: RunState, change: Partial<PrintRun> = {}): PrintRun {
  return {
    id: 'run-1',
    printerId: 'luna',
    printerName: 'Luna',
    versionId: 'version-1',
    source: 'manager',
    startedBy: null,
    path: PATH,
    jobId: null,
    state,
    outcome: null,
    reason: null,
    yields: { handle: 4 },
    allocation: [],
    slots: [],
    spoolChanges: [],
    changesPassed: 0,
    atChange: false,
    overrides: { block: null, overBudget: false },
    rejects: {},
    rejectsUntaken: {},
    excludedObjects: null,
    details: null,
    printedS: null,
    nozzleTargets: {},
    reachedAt: {},
    settledAt: null,
    createdAt: new Date('2026-11-06T10:00:00Z'),
    ...change,
  };
}

function job(state: JobState, filename: string | null = PATH): JobSnapshot {
  return {
    state,
    filename,
    progress: null,
    printDurationS: null,
    estimatedTotalS: null,
    pauseCause: null,
    message: null,
    excludedObjects: null,
  };
}

describe('followJob', () => {
  it('a job in error gives the run the printer’s own words as its reason', () => {
    const failed = { ...job('error'), message: 'Probe samples exceed samples_tolerance' };
    expect(followJob(run('printing'), failed, 'online')).toEqual({
      state: 'ended',
      outcome: 'error',
      reason: 'Probe samples exceed samples_tolerance',
    });
  });

  it('a job in error that says nothing ends the run without a reason', () => {
    expect(followJob(run('printing'), job('error'), 'online')).toEqual({
      state: 'ended',
      outcome: 'error',
    });
  });

  it('a starting run prints once the printer reports its path', () => {
    expect(followJob(run('starting'), job('printing'), 'online')).toEqual({ state: 'printing' });
  });

  it('an unclear run prints once the printer reports its path', () => {
    expect(followJob(run('unclear'), job('printing'), 'online')).toEqual({ state: 'printing' });
  });

  it('a starting run ignores another file printing', () => {
    expect(followJob(run('starting'), job('printing', 'other.gcode'), 'online')).toBeNull();
  });

  it('a printing run pauses and comes back', () => {
    expect(followJob(run('printing'), job('paused'), 'online')).toEqual({ state: 'paused' });
    expect(followJob(run('paused'), job('printing'), 'online')).toEqual({ state: 'printing' });
  });

  it.each(['complete', 'cancelled', 'error'] as const)(
    'a job that ended %s ends the run',
    (end) => {
      expect(followJob(run('printing'), job(end), 'online')).toEqual({
        state: 'ended',
        outcome: end,
      });
      expect(followJob(run('paused'), job(end), 'online')).toEqual({
        state: 'ended',
        outcome: end,
      });
    },
  );

  it('an earlier job of the same file does not end a run that has not printed yet', () => {
    expect(followJob(run('starting'), job('complete'), 'online')).toBeNull();
    expect(followJob(run('unclear'), job('complete'), 'online')).toBeNull();
  });

  it('another file printing ends a printing run', () => {
    expect(followJob(run('printing'), job('printing', 'other.gcode'), 'online')).toEqual({
      state: 'ended',
      outcome: 'error',
      reason: 'another print replaced it',
    });
  });

  it('a printer back on standby ends a printing run', () => {
    expect(followJob(run('printing'), job('standby', null), 'online')).toEqual({
      state: 'ended',
      outcome: 'error',
      reason: 'the printer stopped printing',
    });
  });

  it('a printer that is away says nothing', () => {
    expect(followJob(run('printing'), job('standby', null), 'unreachable')).toBeNull();
    expect(followJob(run('printing'), job('complete'), 'connecting')).toBeNull();
  });

  it('a run before starting says nothing', () => {
    for (const state of ['waiting_for_power', 'uploading', 'preheating', 'ended'] as const) {
      expect(followJob(run(state), job('printing'), 'online')).toBeNull();
    }
  });

  it('the same state says nothing new', () => {
    expect(followJob(run('printing'), job('printing'), 'online')).toBeNull();
    expect(followJob(run('paused'), job('paused'), 'online')).toBeNull();
  });

  it('a one-off run follows its path to complete and counts for no batch', () => {
    const oneOff = run('printing', { versionId: null, yields: {} });
    const next = followJob(oneOff, job('complete'), 'online');
    expect(next).toEqual({ state: 'ended', outcome: 'complete' });
    expect(oneOff.allocation).toEqual([]);
  });
});

describe('runCountsAsRunning', () => {
  it('a run counts from waiting for power on', () => {
    expect(runCountsAsRunning({ state: 'waiting_for_power', outcome: null, settledAt: null })).toBe(
      true,
    );
  });

  it('a complete run counts until it is settled', () => {
    const ended = { state: 'ended', outcome: 'complete' } as const;
    expect(runCountsAsRunning({ ...ended, settledAt: null })).toBe(true);
    expect(runCountsAsRunning({ ...ended, settledAt: new Date(0) })).toBe(false);
  });

  it('a cancelled or failed run stops counting', () => {
    expect(runCountsAsRunning({ state: 'ended', outcome: 'cancelled', settledAt: null })).toBe(
      false,
    );
    expect(runCountsAsRunning({ state: 'ended', outcome: 'error', settledAt: null })).toBe(false);
  });
});

describe('runFilaments', () => {
  const roles = [
    { partId: 'mouse', roleId: 'body', slot: 0 },
    { partId: 'mouse', roleId: 'ears', slot: 1 },
  ];
  const slot = (slotNumber: number, filamentId: string | null) => ({
    slot: slotNumber,
    spoolId: null,
    filamentId,
    manual: null,
  });

  it('each role takes the filament of its slot', () => {
    const slots = [slot(0, '7'), slot(1, '9')];
    expect(runFilaments(run('ended', { slots }), roles)).toEqual({
      mouse: {
        body: { kind: 'filaments', filamentIds: ['7'] },
        ears: { kind: 'filaments', filamentIds: ['9'] },
      },
    });
  });

  it('a slot that changed filament gives every filament it had', () => {
    const changed = { slot: 0, at: new Date(0), spoolId: '3', manual: null };
    const spoolChanges = [
      { ...changed, filamentId: '8' },
      { ...changed, filamentId: '7' },
    ];
    const result = runFilaments(run('ended', { slots: [slot(0, '7')], spoolChanges }), roles);
    expect(result.mouse?.body).toEqual({ kind: 'filaments', filamentIds: ['7', '8'] });
  });

  it('a slot without a known filament is unknown', () => {
    const result = runFilaments(run('ended', { slots: [slot(0, null)] }), roles);
    expect(result.mouse).toEqual({ body: { kind: 'unknown' }, ears: { kind: 'unknown' } });
  });
});

describe('filamentKey', () => {
  it('is the same whatever order the roles and ids come in', () => {
    const one = {
      ears: { kind: 'filaments' as const, filamentIds: ['9', '7'] },
      body: { kind: 'filaments' as const, filamentIds: ['3'] },
    };
    const other = {
      body: { kind: 'filaments' as const, filamentIds: ['3', '3'] },
      ears: { kind: 'filaments' as const, filamentIds: ['7', '9'] },
    };
    expect(filamentKey(one)).toBe(filamentKey(other));
    expect(filamentKey(one)).toBe('body=3;ears=7+9');
  });

  it('keeps pink and black apart and names the unknown and the hand-entered', () => {
    const pink = { body: { kind: 'filaments' as const, filamentIds: ['1'] } };
    const black = { body: { kind: 'filaments' as const, filamentIds: ['2'] } };
    expect(filamentKey(pink)).not.toBe(filamentKey(black));
    expect(filamentKey({ body: { kind: 'unknown' } })).toBe('body=unknown');
    expect(filamentKey({ body: { kind: 'named', namedColourId: 'pink' } })).toBe('body=named:pink');
    expect(filamentKey({})).toBe('none');
    expect(filamentKey(undefined)).toBe('none');
  });
});

describe('runFilaments of a pause change', () => {
  it('gives each colour of the part the filament of its own slot', () => {
    const started = run('ended', {
      slots: [
        { slot: 0, spoolId: '1', filamentId: 'grey', manual: null },
        { slot: 1, spoolId: null, filamentId: null, manual: null },
      ],
      spoolChanges: [{ slot: 1, at: new Date(), spoolId: '2', filamentId: 'pink', manual: null }],
    });
    const roles = [
      { partId: 'mouse', roleId: 'body', slot: 0 },
      { partId: 'mouse', roleId: 'ears', slot: 1 },
    ];
    expect(runFilaments(started, roles)).toEqual({
      mouse: {
        body: { kind: 'filaments', filamentIds: ['grey'] },
        ears: { kind: 'filaments', filamentIds: ['pink'] },
      },
    });
  });
});

describe('pauseChangeAt', () => {
  const version = {
    slots: [{ slot: 0 }, { slot: 1 }],
    pauseChanges: [{ toSlot: 1, share: 0.4 }],
  };
  const paused = (change: Partial<JobSnapshot> = {}): JobSnapshot => ({
    ...job('paused'),
    printDurationS: 400,
    estimatedTotalS: 1000,
    ...change,
  });

  it('names the change a pause reached', () => {
    expect(pauseChangeAt(run('paused'), version, paused())).toEqual({ index: 0, toSlot: 1 });
  });

  it('leaves a runout a runout', () => {
    expect(pauseChangeAt(run('paused'), version, paused({ pauseCause: 'runout' }))).toBeNull();
  });

  it('leaves a pause well before the change to the person who pressed it', () => {
    expect(pauseChangeAt(run('paused'), version, paused({ printDurationS: 100 }))).toBeNull();
  });

  it('goes by the file position when the print time is not known', () => {
    const noTime = { printDurationS: null, estimatedTotalS: null };
    expect(pauseChangeAt(run('paused'), version, paused({ ...noTime, progress: 0.1 }))).toBeNull();
    expect(pauseChangeAt(run('paused'), version, paused({ ...noTime, progress: 0.38 }))).toEqual({
      index: 0,
      toSlot: 1,
    });
  });

  it('takes the pause for the next change when the file gives no timing', () => {
    const untimed = { ...version, pauseChanges: [{ toSlot: 1, share: null }] };
    expect(pauseChangeAt(run('paused'), untimed, paused({ printDurationS: 1 }))).toEqual({
      index: 0,
      toSlot: 1,
    });
  });

  it('a late change still counts on a printer faster than the estimate', () => {
    const late = { ...version, pauseChanges: [{ toSlot: 1, share: 0.9 }] };
    expect(pauseChangeAt(run('paused'), late, paused({ printDurationS: 790 }))).toEqual({
      index: 0,
      toSlot: 1,
    });
  });

  it('a pause well after the place of the change is a person’s too', () => {
    expect(pauseChangeAt(run('paused'), version, paused({ printDurationS: 700 }))).toBeNull();
  });

  it('a change whose place in the file is known goes by that alone', () => {
    const placed = {
      ...version,
      pauseChanges: [
        { toSlot: 1, share: 0.8, position: 0.62 },
        { toSlot: 0, share: 0.9, position: 0.81 },
      ],
    };
    const at = (progress: number) => paused({ progress, printDurationS: 650 });
    expect(pauseChangeAt(run('paused'), placed, at(0.6))).toBeNull();
    expect(pauseChangeAt(run('paused'), placed, at(0.62))).toEqual({ index: 0, toSlot: 1 });
  });

  it('a change the run lost count of is still found by its place', () => {
    const placed = {
      ...version,
      pauseChanges: [
        { toSlot: 1, share: 0.5, position: 0.5 },
        { toSlot: 0, share: 0.9, position: 0.81 },
      ],
    };
    const late = paused({ progress: 0.81, printDurationS: 900 });
    expect(pauseChangeAt(run('paused'), placed, late)).toEqual({ index: 1, toSlot: 0 });
  });

  it('has nothing to say after the last change', () => {
    expect(pauseChangeAt(run('paused', { changesPassed: 1 }), version, paused())).toBeNull();
  });

  it('counts on to the next slot when the file does not name one', () => {
    const unnamed = {
      slots: [{ slot: 0 }, { slot: 1 }, { slot: 2 }],
      pauseChanges: [
        { toSlot: null, share: null },
        { toSlot: null, share: null },
      ],
    };
    expect(pauseChangeAt(run('paused', { changesPassed: 1 }), unnamed, paused())).toEqual({
      index: 1,
      toSlot: 2,
    });
  });
});

describe('printingSlot', () => {
  const version = {
    slots: [{ slot: 0 }, { slot: 1 }],
    pauseChanges: [
      { toSlot: 1, share: 0.4 },
      { toSlot: 0, share: 0.7 },
    ],
  };

  it('is the first slot until a change is passed', () => {
    expect(printingSlot(run('printing'), version)).toBe(0);
  });

  it('follows the changes passed', () => {
    expect(printingSlot(run('printing', { changesPassed: 1 }), version)).toBe(1);
    expect(printingSlot(run('printing', { changesPassed: 2 }), version)).toBe(0);
  });
});

describe('the slot printing on several tools', () => {
  const twoTools = {
    slots: [
      { slot: 0, feed: 'tool' as const },
      { slot: 1, feed: 'tool' as const },
    ],
    pauseChanges: [],
  };

  it('is the tool the toolhead has', () => {
    expect(printingSlot(run('printing'), twoTools, 1)).toBe(1);
  });

  it('is the first when the printer does not say', () => {
    expect(printingSlot(run('printing'), twoTools, null)).toBe(0);
  });
});

describe('the spools of a run', () => {
  const tools = {
    slots: [
      { slot: 0, spoolId: '1', filamentId: 'a', manual: null },
      { slot: 1, spoolId: '2', filamentId: 'b', manual: null },
    ],
    spoolChanges: [],
  };

  it('are what each slot has by now', () => {
    const changed = {
      ...tools,
      spoolChanges: [{ slot: 1, at: new Date(), spoolId: '3', filamentId: 'c', manual: null }],
    };
    expect(currentSpools(changed)).toEqual(['1', '3']);
  });

  const twoTools = {
    slots: [
      { slot: 0, feed: 'tool' as const },
      { slot: 1, feed: 'tool' as const },
    ],
  };

  it('are held by the printer on several tools', () => {
    expect(heldSpools(tools, twoTools)).toEqual(['1', '2']);
  });

  it('are held when only one tool’s spool is known', () => {
    const one = { ...tools, slots: [{ ...tools.slots[0], spoolId: null }, tools.slots[1]] };
    expect(heldSpools(one as typeof tools, twoTools)).toEqual(['2']);
  });

  it('are not held on a run with changes at a pause, since a change takes the spool off', () => {
    const pause = {
      slots: [
        { slot: 0, feed: 'pause' as const },
        { slot: 1, feed: 'pause' as const },
      ],
    };
    expect(heldSpools(tools, pause)).toEqual([]);
  });
});

describe('estimateEndsAt', () => {
  const now = new Date('2026-11-06T10:00:00Z');
  const times = { preheatS: 600, startMeshS: 120 };
  const version = { durationS: 3600 };
  const leftS = (estimate: Date) => (estimate.getTime() - now.getTime()) / 1000;

  it('counts the whole preheatMin while waiting for power and none once starting', () => {
    expect(leftS(estimateEndsAt(run('waiting_for_power'), version, times, now))).toBe(4320);
    expect(leftS(estimateEndsAt(run('uploading'), version, times, now))).toBe(4320);
    expect(leftS(estimateEndsAt(run('starting'), version, times, now))).toBe(3720);
    expect(leftS(estimateEndsAt(run('unclear'), version, times, now))).toBe(3720);
  });

  it('counts what is left of the heat-up while pre-heating', () => {
    const reachedAt = { preheating: new Date('2026-11-06T09:55:00Z') };
    expect(leftS(estimateEndsAt(run('preheating', { reachedAt }), version, times, now))).toBe(4020);
    const long = { preheating: new Date('2026-11-06T09:00:00Z') };
    expect(leftS(estimateEndsAt(run('preheating', { reachedAt: long }), version, times, now))).toBe(
      3720,
    );
  });

  it('counts the print time from history when the version has one', () => {
    const printed = { durationS: 3600, historyS: 3000 };
    expect(leftS(estimateEndsAt(run('uploading'), printed, times, now))).toBe(3720);
    const unknown = { durationS: null, historyS: 3000 };
    expect(leftS(estimateEndsAt(run('starting'), unknown, times, now))).toBe(3120);
  });

  it('a version without a print time gives an invalid Date', () => {
    const estimate = estimateEndsAt(run('uploading'), { durationS: null }, times, now);
    expect(Number.isNaN(estimate.getTime())).toBe(true);
  });
});

describe('the nozzle target a job held longest (notifications plan R26)', () => {
  const start = new Date('2026-11-14T08:00:00Z');
  const at = (minutes: number) => new Date(start.getTime() + minutes * 60_000);
  const heaters = (extruder: number, extruder1?: number): HeaterReading[] => [
    { id: 'heater_bed', kind: 'bed', temperature: 60, target: 60, power: null, maxPower: null },
    {
      id: 'extruder',
      kind: 'extruder',
      temperature: 0,
      target: extruder,
      power: null,
      maxPower: null,
    },
    ...(extruder1 === undefined
      ? []
      : [
          {
            id: 'extruder1',
            kind: 'extruder' as const,
            temperature: 0,
            target: extruder1,
            power: null,
            maxPower: null,
          },
        ]),
  ];

  it('a job at 215 for ten minutes and 230 for an hour gives 230', () => {
    const held = new HeldTargets({});
    held.seen(at(0), true, heaters(215));
    held.seen(at(10), true, heaters(230));
    held.seen(at(70), true, heaters(230));
    expect(held.counts).toEqual({ '0': { '215': 600, '230': 3600 } });
    expect(longestTarget(run('printing', { nozzleTargets: held.counts }), 0)).toBe(230);
  });

  it('time while paused does not count', () => {
    const held = new HeldTargets({});
    held.seen(at(0), true, heaters(215));
    held.seen(at(10), false, heaters(0));
    held.seen(at(70), false, heaters(0));
    held.seen(at(71), true, heaters(215));
    held.seen(at(72), true, heaters(215));
    expect(held.counts).toEqual({ '0': { '215': 660 } });
  });

  it('counts each tool by its own heater', () => {
    const held = new HeldTargets({});
    held.seen(at(0), true, heaters(220, 0));
    held.seen(at(30), true, heaters(220, 240));
    held.seen(at(40), true, heaters(220, 240));
    expect(longestTarget(run('printing', { nozzleTargets: held.counts }), 0)).toBe(220);
    expect(longestTarget(run('printing', { nozzleTargets: held.counts }), 1)).toBe(240);
  });

  it('goes on from the count it was given', () => {
    const held = new HeldTargets({ '0': { '215': 600 } });
    held.seen(at(0), true, heaters(215));
    held.seen(at(1), true, heaters(215));
    expect(held.counts).toEqual({ '0': { '215': 660 } });
  });

  it('a run with no snapshots gives null', () => {
    expect(longestTarget(run('printing'), 0)).toBeNull();
    // A target of 0 is a nozzle switched off, not a temperature it printed at.
    expect(longestTarget(run('printing', { nozzleTargets: { '1': { '0': 3600 } } }), 1)).toBeNull();
  });
});
