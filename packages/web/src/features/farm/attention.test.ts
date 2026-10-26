import { describe, expect, it } from 'vitest';
import type { PrinterView } from '../../app/api.ts';
import { printer, printing, TEST_NOW } from '../../test/fixtures.ts';
import { attentionList, overrunS } from './attention.ts';

const MIN = 60_000;

function ago(minutes: number): string {
  return new Date(TEST_NOW.getTime() - minutes * MIN).toISOString();
}

/** A print that ran `overMin` minutes past its slicer estimate, as the server sends it then. */
function overrun(overrides: Partial<PrinterView>, overMin: number): PrinterView {
  const base = printing(overrides, 0);
  return {
    ...base,
    snapshot: {
      ...base.snapshot,
      job: {
        ...base.snapshot.job,
        progress: 1,
        printDurationS: 3600 + overMin * 60,
        estimatedTotalS: 3600,
      },
    },
    remainingS: 0,
    endsAt: TEST_NOW.toISOString(),
  };
}

describe('attentionList', () => {
  it('orders by urgency: check, error, finished, paused, past estimate', () => {
    const list = attentionList(
      [
        overrun({ id: 'o', name: 'Oreo' }, 20),
        printer({ id: 'p', name: 'Pumpkin', state: 'paused', waitingSince: ago(5) }),
        printer({ id: 'f', name: 'Felix', state: 'awaiting_clear', waitingSince: ago(9) }),
        printer({
          id: 'e',
          name: 'Ember',
          state: 'error',
          needsCheck: null,
          snapshot: { ...printer().snapshot, stateMessage: 'Timer too close' },
        }),
        printer({
          id: 'c',
          name: 'Cleo',
          needsCheck: { reason: 'print_failed' },
          waitingSince: ago(1),
        }),
      ],
      TEST_NOW,
    );
    expect(list.map((item) => [item.printer.name, item.reason])).toEqual([
      ['Cleo', 'check'],
      ['Ember', 'error'],
      ['Felix', 'finished'],
      ['Pumpkin', 'paused'],
      ['Oreo', 'overrun'],
    ]);
  });

  it('leaves out a printer that is out of service, whatever it waits for', () => {
    const away = { mode: 'out_of_service' } as const;
    const list = attentionList(
      [
        printer({ id: 'f', name: 'Felix', state: 'awaiting_clear', waitingSince: ago(9), ...away }),
        printer({ id: 'e', name: 'Ember', state: 'error', ...away }),
        printer({
          id: 'c',
          name: 'Cleo',
          needsCheck: { reason: 'print_failed' },
          waitingSince: ago(1),
          ...away,
        }),
        overrun({ id: 'o', name: 'Oreo', ...away }, 20),
        printer({ id: 'p', name: 'Pumpkin', state: 'paused', waitingSince: ago(5) }),
      ],
      TEST_NOW,
    );
    expect(list.map((item) => item.printer.name)).toEqual(['Pumpkin']);
  });

  it('puts whoever has waited longest first within a reason', () => {
    const list = attentionList(
      [
        printer({ id: 'a', name: 'Alfie', state: 'awaiting_clear', waitingSince: ago(2) }),
        printer({ id: 'b', name: 'Bella', state: 'awaiting_clear', waitingSince: ago(30) }),
      ],
      TEST_NOW,
    );
    expect(list.map((item) => item.printer.name)).toEqual(['Bella', 'Alfie']);
  });

  it('counts as waiting only what the server says is waiting', () => {
    // The plate is to clear, but the server has not started the wait: it is not shown as waiting.
    const list = attentionList(
      [
        printer({ id: 'a', name: 'Alfie', state: 'awaiting_clear', waitingSince: null }),
        printing({ id: 'b', name: 'Bella' }, 30),
      ],
      TEST_NOW,
    );
    expect(list).toEqual([]);
  });

  it('lists a plate that cools last, and as a plate to clear once it has cooled', () => {
    const soon = new Date(TEST_NOW.getTime() + 12 * MIN).toISOString();
    const list = attentionList(
      [
        printer({
          id: 'k',
          name: 'Kitty',
          state: 'awaiting_clear',
          waitingSince: ago(3),
          coolingUntil: soon,
        }),
        overrun({ id: 'o', name: 'Oreo' }, 20),
        printer({
          id: 'f',
          name: 'Felix',
          state: 'awaiting_clear',
          waitingSince: ago(20),
          coolingUntil: ago(5),
        }),
      ],
      TEST_NOW,
    );
    expect(list.map((item) => [item.printer.name, item.reason])).toEqual([
      ['Felix', 'finished'],
      ['Oreo', 'overrun'],
      ['Kitty', 'cooling'],
    ]);
    expect(list[2]?.coolingUntil).toEqual(new Date(soon));
    expect(list[0]?.coolingUntil).toBeNull();
  });

  it('treats a print past its estimate as its own reason, not as waiting', () => {
    const [item] = attentionList([overrun({ name: 'Whiskers' }, 20)], TEST_NOW);
    expect(item?.reason).toBe('overrun');
    expect(item?.overrunS).toBe(20 * 60);
    expect(item?.since).toBeNull();
  });
});

describe('overrunS', () => {
  it('grows while no new view arrives', () => {
    const later = new Date(TEST_NOW.getTime() + 5 * MIN);
    expect(overrunS(overrun({}, 20), later)).toBe(25 * 60);
  });

  it('counts from the end time once it has passed, such as during a dropped stream', () => {
    const view = printing({}, 600);
    const later = new Date(TEST_NOW.getTime() + 13 * MIN);
    expect(overrunS(view, later)).toBe(3 * 60);
  });

  it('counts the slicer’s overrun only once the server’s own estimate has run out', () => {
    // The server still expects a minute more from the progress, though the slicer's hour is over.
    const base = printing({}, 60);
    const view = {
      ...base,
      snapshot: {
        ...base.snapshot,
        job: { ...base.snapshot.job, progress: 0.99, printDurationS: 4800, estimatedTotalS: 3600 },
      },
    };
    expect(overrunS(view, TEST_NOW)).toBeNull();
    expect(overrunS(view, new Date(TEST_NOW.getTime() + 3 * MIN))).toBe(2 * 60);
  });

  it('gives a print a minute of grace before it is past its estimate', () => {
    expect(overrunS(printing({}, 0), TEST_NOW)).toBeNull();
    expect(overrunS(printing({}, 600), TEST_NOW)).toBeNull();
  });

  it('is null for a printer that does not print', () => {
    expect(overrunS(printer({ state: 'paused' }), TEST_NOW)).toBeNull();
  });
});
