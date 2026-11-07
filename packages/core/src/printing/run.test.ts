import { describe, expect, it } from 'vitest';
import type { JobSnapshot, JobState } from '../printer.ts';
import {
  followJob,
  type PrintRun,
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
    overrides: { block: null, overBudget: false },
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
