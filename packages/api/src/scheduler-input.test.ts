import type { PrinterView } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import { stateOf } from './scheduler-input.ts';

/** The fields `stateOf` reads; the rest of a view does not matter here. */
function view(
  state: PrinterView['state'],
  job: 'printing' | 'standby',
  mode = 'auto',
): PrinterView {
  return {
    mode,
    state,
    needsCheck: null,
    endsAt: new Date('2026-10-31T12:00:00Z'),
    snapshot: { job: { state: job } },
  } as unknown as PrinterView;
}

describe('the scheduler state of a printer', () => {
  it('a print warming up for its start is busy, not heating by hand', () => {
    for (const mode of ['auto', 'manual']) {
      expect(stateOf(view('heating', 'printing', mode))).toMatchObject({
        kind: 'busy',
        paused: false,
      });
    }
    expect(stateOf(view('heating', 'standby'))).toEqual({
      kind: 'unavailable',
      reason: 'heating_by_hand',
    });
  });
});
