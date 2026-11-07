import { describe, expect, it } from 'vitest';
import { emptySnapshot } from './adapter.ts';
import { stepPause } from './pause.ts';
import {
  type CurrentPause,
  initialRuntime,
  type JobState,
  type PauseCause,
  type PrinterRuntime,
  type PrinterSnapshot,
} from './printer.ts';

const now = new Date('2026-11-03T14:20:00Z');
const later = new Date('2026-11-03T14:21:00Z');

function ready(state: JobState, pauseCause: PauseCause | null = null): PrinterSnapshot {
  const snapshot = emptySnapshot('online');
  return { ...snapshot, klippy: 'ready', job: { ...snapshot.job, state, pauseCause } };
}

function runtime(lastJobState: JobState, pause: CurrentPause | null = null): PrinterRuntime {
  return { ...initialRuntime, lastJobState, pause };
}

describe('stepPause', () => {
  it('begins a pause with its cause', () => {
    const step = stepPause(runtime('printing'), runtime('paused'), ready('paused', 'runout'), now);
    expect(step).toMatchObject({ began: true, ended: null });
    expect(step.runtime.pause).toEqual({ since: now, cause: 'runout' });
  });

  it('begins a pause without a known cause', () => {
    const step = stepPause(runtime('printing'), runtime('paused'), ready('paused'), now);
    expect(step.began).toBe(true);
    expect(step.runtime.pause).toEqual({ since: now, cause: null });
  });

  it('fills in a cause that shows later and keeps the start', () => {
    const paused = runtime('paused', { since: now, cause: null });
    const step = stepPause(paused, paused, ready('paused', 'runout'), later);
    expect(step).toMatchObject({ began: false, ended: null });
    expect(step.runtime.pause).toEqual({ since: now, cause: 'runout' });
  });

  it('keeps a known cause when the snapshot no longer shows one', () => {
    const paused = runtime('paused', { since: now, cause: 'runout' });
    const step = stepPause(paused, paused, ready('paused'), later);
    expect(step.runtime.pause).toEqual({ since: now, cause: 'runout' });
  });

  it('times a pause that began before it was recorded without notifying', () => {
    const step = stepPause(runtime('paused'), runtime('paused'), ready('paused', 'runout'), now);
    expect(step).toMatchObject({ began: false, ended: null });
    expect(step.runtime.pause).toEqual({ since: now, cause: 'runout' });
  });

  it.each(['printing', 'complete', 'cancelled', 'standby'] as const)(
    'ends the pause when the print resumes or the job ends: %s',
    (state) => {
      const pause = { since: now, cause: 'runout' } as const;
      const step = stepPause(runtime('paused', pause), runtime(state, pause), ready(state), later);
      expect(step).toMatchObject({ began: false, ended: pause });
      expect(step.runtime.pause).toBeNull();
    },
  );

  it('changes nothing while the printer is offline or Klipper is not ready', () => {
    const paused = runtime('paused', { since: now, cause: null });
    const stale = [
      { ...ready('printing'), connection: 'unreachable' as const },
      { ...ready('printing', 'runout'), klippy: 'startup' as const },
    ];
    for (const snapshot of stale) {
      expect(stepPause(paused, paused, snapshot, later)).toEqual({
        runtime: paused,
        began: false,
        ended: null,
      });
    }
  });
});
