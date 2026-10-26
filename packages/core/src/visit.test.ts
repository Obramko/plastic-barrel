import { describe, expect, it } from 'vitest';
import { emptySnapshot } from './adapter.ts';
import type { PrinterView } from './hooks.ts';
import type { TechnicalState } from './printer.ts';
import { nextVisits } from './visit.ts';

const now = new Date('2026-10-26T23:43:00Z');
const MIN = 60;
const tolerance = { toleranceS: 20 * MIN };

function view(name: string, state: TechnicalState, extra: Partial<PrinterView> = {}): PrinterView {
  return {
    id: name,
    name,
    tags: [],
    grid: null,
    mode: 'auto',
    needsCheck: null,
    state,
    snapshot: emptySnapshot('online'),
    capabilities: [],
    remainingS: null,
    endsAt: null,
    waitingSince: null,
    ...extra,
  };
}

const printing = (name: string, minutes: number) =>
  view(name, 'printing', { remainingS: minutes * MIN });
const names = (visit: { printers: { printer: PrinterView }[] } | null) =>
  visit?.printers.map((entry) => entry.printer.name) ?? [];

describe('nextVisits', () => {
  it('counts a check, a plate to clear and a paused print as ready now', () => {
    const plan = nextVisits(
      [
        view('Luna', 'idle', { needsCheck: { reason: 'print_cancelled' } }),
        view('Ginger', 'awaiting_clear'),
        view('Nala', 'paused'),
        view('Smokey', 'idle'),
      ],
      now,
      tolerance,
    );
    expect(names(plan.next)).toEqual(['Luna', 'Ginger', 'Nala']);
    expect(plan.next?.at).toEqual(now);
  });

  it('waits for a print that ends within the tolerance instead of coming back for it', () => {
    const plan = nextVisits(
      [view('Luna', 'awaiting_clear'), printing('Patches', 2), printing('Mittens', 72)],
      now,
      tolerance,
    );
    expect(names(plan.next)).toEqual(['Luna', 'Patches']);
    expect(plan.next?.at).toEqual(new Date('2026-10-26T23:45:00Z'));
    expect(names(plan.after)).toEqual(['Mittens']);
  });

  it('does not keep a waiting printer idle past the tolerance', () => {
    const plan = nextVisits(
      [view('Luna', 'awaiting_clear'), printing('Patches', 25)],
      now,
      tolerance,
    );
    expect(names(plan.next)).toEqual(['Luna']);
    expect(plan.next?.at).toEqual(now);
    expect(plan.after?.at).toEqual(new Date('2026-10-27T00:08:00Z'));
  });

  it('measures the window from the first ready printer, so it cannot creep', () => {
    const plan = nextVisits(
      [printing('Socks', 10), printing('Tiger', 25), printing('Pumpkin', 40)],
      now,
      tolerance,
    );
    expect(names(plan.next)).toEqual(['Socks', 'Tiger']);
    expect(names(plan.after)).toEqual(['Pumpkin']);
  });

  it('never keeps the first waiting printer past its tolerance, however often it recomputes', () => {
    const start = new Date('2026-10-26T10:00:00Z');
    const at = (minutes: number) => new Date(start.getTime() + minutes * MIN * 1000);
    const deadline = at(20);
    // Luna waits from 10:00; prints end at 10:15, 10:30, 10:45 and 11:00.
    const ends = [15, 30, 45, 60];
    for (const minute of [0, 5, 11, 14, 19]) {
      const views = [
        view('Luna', 'awaiting_clear', { waitingSince: start }),
        ...ends.map((end, i) =>
          end > minute
            ? printing(`Paws${i}`, end - minute)
            : view(`Paws${i}`, 'awaiting_clear', { waitingSince: at(end) }),
        ),
      ];
      const plan = nextVisits(views, at(minute), tolerance);
      expect(plan.next?.at.getTime()).toBeLessThanOrEqual(deadline.getTime());
      expect(names(plan.next)).toEqual(['Luna', 'Paws0']);
      expect(plan.next?.printers[0]?.readyAt).toEqual(start);
    }
  });

  it('is due now once everyone in the group is already waiting', () => {
    const start = new Date('2026-10-26T10:00:00Z');
    const later = new Date('2026-10-26T10:26:00Z');
    const plan = nextVisits(
      [
        view('Luna', 'awaiting_clear', { waitingSince: start }),
        view('Ginger', 'paused', { waitingSince: new Date('2026-10-26T10:15:00Z') }),
        printing('Patches', 4),
      ],
      later,
      tolerance,
    );
    expect(names(plan.next)).toEqual(['Luna', 'Ginger']);
    expect(plan.next?.at).toEqual(later);
    expect(names(plan.after)).toEqual(['Patches']);
  });

  it('ignores printers without an estimate', () => {
    const plan = nextVisits([view('Oreo', 'printing'), view('Biscuit', 'heating')], now, tolerance);
    expect(plan).toEqual({ next: null, after: null });
  });

  it('has nothing to plan for an empty farm', () => {
    expect(nextVisits([], now, tolerance)).toEqual({ next: null, after: null });
  });
});
