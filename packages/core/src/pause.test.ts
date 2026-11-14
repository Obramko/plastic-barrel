import { describe, expect, it } from 'vitest';
import { emptySnapshot } from './adapter.ts';
import { stepPause, withPauseCause } from './pause.ts';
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

/** The wand handle paused at a print time, as Mittens reports it. */
function pausedAt(printDurationS: number, pauseCause: PauseCause | null = null): PrinterSnapshot {
  const snapshot = ready('paused', pauseCause);
  return {
    ...snapshot,
    job: { ...snapshot.job, filename: 'cat-wand-handle.gcode', printDurationS },
  };
}

/** A pause with no file or print time known, as one stored before they were kept. */
function pauseOf(since: Date, cause: PauseCause | null): CurrentPause {
  return { since, cause, filename: null, printDurationS: null };
}

function runtime(lastJobState: JobState, pause: CurrentPause | null = null): PrinterRuntime {
  return { ...initialRuntime, lastJobState, pause };
}

describe('stepPause', () => {
  it('begins a pause with its cause', () => {
    const step = stepPause(runtime('printing'), runtime('paused'), ready('paused', 'runout'), now);
    expect(step).toMatchObject({ began: true, ended: null });
    expect(step.runtime.pause).toEqual(pauseOf(now, 'runout'));
  });

  it('begins a pause without a known cause', () => {
    const step = stepPause(runtime('printing'), runtime('paused'), ready('paused'), now);
    expect(step.began).toBe(true);
    expect(step.runtime.pause).toEqual(pauseOf(now, null));
  });

  it('fills in a cause that shows later and keeps the start', () => {
    const paused = runtime('paused', pauseOf(now, null));
    const step = stepPause(paused, paused, ready('paused', 'runout'), later);
    expect(step).toMatchObject({ began: false, ended: null });
    expect(step.runtime.pause).toEqual(pauseOf(now, 'runout'));
  });

  it('keeps a known cause when the snapshot no longer shows one', () => {
    const paused = runtime('paused', pauseOf(now, 'runout'));
    const step = stepPause(paused, paused, ready('paused'), later);
    expect(step.runtime.pause).toEqual(pauseOf(now, 'runout'));
  });

  it('times a pause that began before it was recorded without notifying', () => {
    const step = stepPause(runtime('paused'), runtime('paused'), ready('paused', 'runout'), now);
    expect(step).toMatchObject({ began: false, ended: null });
    expect(step.runtime.pause).toEqual(pauseOf(now, 'runout'));
  });

  it.each(['printing', 'complete', 'cancelled', 'standby'] as const)(
    'ends the pause when the print resumes or the job ends: %s',
    (state) => {
      const pause = pauseOf(now, 'runout');
      const step = stepPause(runtime('paused', pause), runtime(state, pause), ready(state), later);
      expect(step).toMatchObject({ began: false, ended: pause });
      expect(step.runtime.pause).toBeNull();
    },
  );

  it('changes nothing while the printer is offline or Klipper is not ready', () => {
    const paused = runtime('paused', pauseOf(now, null));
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

  it('records the file and the print time the job paused at', () => {
    const step = stepPause(runtime('printing'), runtime('paused'), pausedAt(5400, 'runout'), now);
    expect(step.runtime.pause).toEqual({
      since: now,
      cause: 'runout',
      filename: 'cat-wand-handle.gcode',
      printDurationS: 5400,
    });
  });

  describe('the same pause', () => {
    const remembered: CurrentPause = {
      since: now,
      cause: 'runout',
      filename: 'cat-wand-handle.gcode',
      printDurationS: 5400,
    };
    const paused = runtime('paused', remembered);

    it.each([5400, 5400.8, 5399.2])('lasts while the print time stays within a second: %s', (s) => {
      const step = stepPause(paused, paused, pausedAt(s), later);
      expect(step).toMatchObject({ began: false, ended: null });
      expect(step.runtime.pause).toEqual(remembered);
    });

    it.each([
      ['the print ran on', pausedAt(5460)],
      ['a new print of the file paused earlier', pausedAt(300)],
      [
        'another file paused',
        { ...pausedAt(5400), job: { ...pausedAt(5400).job, filename: 'laser-mouse.gcode' } },
      ],
    ])('forgets the cause when %s while nobody watched, still one pause', (_case, snapshot) => {
      const step = stepPause(paused, paused, snapshot, later);
      expect(step).toMatchObject({ began: false, ended: null });
      expect(step.runtime.pause).toEqual({
        since: now,
        cause: null,
        filename: snapshot.job.filename,
        printDurationS: snapshot.job.printDurationS,
      });
    });

    it('lasts when the file or print time of either side is not known', () => {
      const legacy = runtime('paused', pauseOf(now, 'runout'));
      const step = stepPause(legacy, legacy, pausedAt(5460), later);
      expect(step.ended).toBeNull();
      // The pause learns its file and print time, so the next restart can tell.
      expect(step.runtime.pause).toEqual({ ...remembered, printDurationS: 5460 });
      expect(stepPause(paused, paused, ready('paused'), later).runtime.pause).toEqual(remembered);
    });
  });
});

describe('withPauseCause', () => {
  const pause: CurrentPause = {
    since: now,
    cause: 'runout',
    filename: 'cat-wand-handle.gcode',
    printDurationS: 5400,
  };

  it('fills in the cause of the pause when the readings show none', () => {
    const snapshot = pausedAt(5400);
    const filled = withPauseCause(snapshot, pause);
    expect(filled.job.pauseCause).toBe('runout');
    expect(filled.job.printDurationS).toBe(5400);
    expect(snapshot.job.pauseCause).toBeNull();
  });

  it("leaves the snapshot alone when it has a cause of its own, so the printer's cause wins", () => {
    const snapshot = pausedAt(5400, 'jam');
    expect(withPauseCause(snapshot, pause)).toBe(snapshot);
  });

  it('leaves the snapshot alone with no known cause or no paused job', () => {
    const snapshot = pausedAt(5400);
    expect(withPauseCause(snapshot, null)).toBe(snapshot);
    expect(withPauseCause(snapshot, { ...pause, cause: null })).toBe(snapshot);
    const printing = ready('printing');
    expect(withPauseCause(printing, pause)).toBe(printing);
  });
});
