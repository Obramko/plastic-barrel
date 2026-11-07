import type { PrinterView } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import { stateOf } from './scheduler-input.ts';

const now = new Date('2026-10-31T11:45:00Z');

/** The fields `stateOf` reads; the rest of a view does not matter here. */
function view(
  state: PrinterView['state'],
  job: 'printing' | 'standby',
  mode = 'auto',
  remainingS: number | null = null,
): PrinterView {
  return {
    mode,
    state,
    needsCheck: null,
    remainingS,
    endsAt: new Date('2026-10-31T12:00:00Z'),
    snapshot: { job: { state: job } },
  } as unknown as PrinterView;
}

describe('the scheduler state of a printer', () => {
  it('a print warming up for its start is busy, not heating by hand', () => {
    for (const mode of ['auto', 'manual']) {
      expect(stateOf(view('heating', 'printing', mode), now)).toMatchObject({
        kind: 'busy',
        paused: false,
      });
    }
    expect(stateOf(view('heating', 'standby'), now)).toEqual({
      kind: 'unavailable',
      reason: 'heating_by_hand',
    });
  });

  it('a start under way is busy, whatever the printer does before the print', () => {
    for (const state of ['heating', 'idle'] as const) {
      expect(stateOf(view(state, 'standby', 'auto', 3600), now)).toMatchObject({
        kind: 'busy',
        endsAt: new Date('2026-10-31T12:00:00Z'),
        paused: false,
      });
    }
  });

  it('says since when a plate or a check waits for a person', () => {
    const since = new Date('2026-10-31T11:00:00Z');
    const waiting = { ...view('awaiting_clear', 'standby'), waitingSince: since };
    expect(stateOf(waiting, now)).toEqual({
      kind: 'unavailable',
      reason: 'not_cleared',
      readyAt: since,
    });
    const cooled = new Date('2026-10-31T11:30:00Z');
    expect(stateOf({ ...waiting, coolingUntil: cooled }, now)).toMatchObject({ readyAt: cooled });
    expect(stateOf(view('awaiting_clear', 'standby'), now)).toMatchObject({ readyAt: now });
    const check = { ...view('idle', 'standby'), needsCheck: { reason: 'print_cancelled' } };
    expect(stateOf(check as PrinterView, now)).toEqual({
      kind: 'unavailable',
      reason: 'needs_check',
      readyAt: now,
    });
    const manual = view('awaiting_clear', 'standby', 'manual');
    expect(stateOf(manual, now)).toEqual({ kind: 'unavailable', reason: 'manual', readyAt: now });
    expect(stateOf(view('idle', 'standby', 'manual'), now)).toEqual({
      kind: 'unavailable',
      reason: 'manual',
    });
  });
});
