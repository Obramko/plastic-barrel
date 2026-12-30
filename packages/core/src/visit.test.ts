import { describe, expect, it } from 'vitest';
import { emptySnapshot } from './adapter.ts';
import type { PrinterView } from './hooks.ts';
import type { TechnicalState } from './printer.ts';
import { spoolLabelFactsOf } from './spools.ts';
import {
  afterClearingHold,
  dueReminder,
  nearMisses,
  nextVisits,
  type PlanOptions,
  pausedForSpool,
  planVisits,
  type ReadyEntry,
  readyEntriesOf,
  type Span,
  type VisitOptions,
} from './visit.ts';

const now = new Date('2026-10-26T23:43:00Z');
const MIN = 60;
const tolerance = { toleranceS: 20 * MIN, intervalS: 0, lastVisitAt: null };

function view(name: string, state: TechnicalState, extra: Partial<PrinterView> = {}): PrinterView {
  return {
    id: name,
    name,
    tags: [],
    place: null,
    location: { id: 'farm', name: 'Farm' },
    power: null,
    spool: null,
    profileId: null,
    photo: null,
    hiddenTemperatureSeries: [],
    hiddenCameras: [],
    filesFromPrinterId: null,
    mode: 'auto',
    needsCheck: null,
    state,
    snapshot: emptySnapshot('online'),
    capabilities: [],
    cameras: [],
    cameraAccess: 'server',
    remainingS: null,
    endsAt: null,
    waitingSince: null,
    coolingUntil: null,
    coolingS: 0,
    warnings: [],
    bedLevel: {
      enabled: false,
      availability: 'unknown',
      limitMm: 0.5,
      quickLimitMm: 1,
      latest: { quick: null, controlled: null },
      running: null,
      overdueDays: null,
    },
    ...extra,
  };
}

const printing = (name: string, minutes: number) =>
  view(name, 'printing', { remainingS: minutes * MIN });
const names = (visit: { printers: { printer: PrinterView }[] } | null) =>
  visit?.printers.map((entry) => entry.printer.name) ?? [];

describe('nextVisits', () => {
  it('counts a spool that will likely run out as a visit only when asked to', () => {
    const inMin = (minutes: number) => new Date(now.getTime() + minutes * MIN * 1000);
    const short = (name: string, minutes: number, runoutMin: number, extra = {}) =>
      view(name, 'printing', {
        remainingS: minutes * MIN,
        spoolRunout: {
          from: now,
          to: inMin(minutes),
          untilEnd: true,
          tool: null,
          likely: { at: inMin(runoutMin), tool: null },
        },
        ...extra,
      });
    const views = [
      short('Mittens', 120, 35),
      short('Socks', 118, 40),
      printing('Tiger', 119),
      // Its likely moment has passed, so it waits for its plate; out of service calls nobody.
      short('Luna', 121, -5),
      short('Nala', 120, 30, { mode: 'out_of_service' }),
    ];
    expect(names(nextVisits(views, now, tolerance).next)).toEqual([
      'Socks',
      'Tiger',
      'Mittens',
      'Luna',
    ]);
    const plan = nextVisits(views, now, { ...tolerance, runouts: true });
    expect(plan.next?.shouldGoAt).toEqual(inMin(40));
    expect(plan.next?.printers.map((entry) => [entry.printer.name, entry.action])).toEqual([
      ['Mittens', 'spool_change'],
      ['Socks', 'spool_change'],
    ]);
    expect(names(plan.after)).toEqual(['Tiger', 'Luna']);
    // A block starts no print, but this one runs and still needs its spool.
    const blocked = { ...tolerance, runouts: true, blocks: { Mittens: { until: null } } };
    expect(names(nextVisits([short('Mittens', 120, 35)], now, blocked).next)).toEqual(['Mittens']);
  });

  it('counts a check, a plate to clear and a paused print as ready now', () => {
    const plan = nextVisits(
      [
        view('Luna', 'idle', { needsCheck: { reason: 'print_cancelled' } }),
        view('Ginger', 'awaiting_clear'),
        view('Nala', 'paused', { pauseCause: 'runout' }),
        view('Smokey', 'idle'),
      ],
      now,
      tolerance,
    );
    expect(names(plan.next)).toEqual(['Luna', 'Ginger', 'Nala']);
    expect(plan.next?.canGoAt).toEqual(now);
    expect(plan.next?.shouldGoAt).toEqual(now);
    expect(plan.next?.printers.map((entry) => entry.action)).toEqual([
      'check',
      'clear',
      'spool_change',
    ]);
  });

  it('a paused print waits for a spool when nothing is left by the corrected weight', () => {
    const spool = (remainingG: number) => ({
      id: '57',
      filamentId: '7',
      material: 'PETG',
      colour: '33AA55',
      remainingG,
      initialG: 3000,
      source: 'spoolman' as const,
      ...spoolLabelFactsOf({}),
      spoolmanG: remainingG + 98,
      correction: { printerId: 'whiskers', printerName: 'Whiskers', share: 0.035 },
    });
    expect(pausedForSpool({ pauseCause: null, spool: spool(0) })).toBe(true);
    expect(pausedForSpool({ pauseCause: null, spool: spool(12) })).toBe(false);
  });

  it('changes the spool only on a print paused for a runout or with its spool empty; any other pause gets a look', () => {
    const plan = nextVisits(
      [
        view('Nala', 'paused', { pauseCause: 'runout' }),
        view('Tiger', 'paused', {
          spool: {
            id: null,
            filamentId: null,
            material: 'PLA',
            colour: 'black',
            remainingG: 0,
            initialG: 1000,
            source: 'manual',
            ...spoolLabelFactsOf({}),
            spoolmanG: null,
            correction: null,
          },
        }),
        // Paused by its own firmware, for no reason it reports, with plenty of filament left.
        view('Simba', 'paused', {
          pauseCause: null,
          spool: {
            id: null,
            filamentId: null,
            material: 'PLA',
            colour: 'black',
            remainingG: 1695,
            initialG: 3000,
            source: 'manual',
            ...spoolLabelFactsOf({}),
            spoolmanG: null,
            correction: null,
          },
        }),
        view('Cleo', 'paused', { pauseCause: 'jam' }),
      ],
      now,
      tolerance,
    );
    expect(plan.next?.printers.map((entry) => [entry.printer.name, entry.action])).toEqual([
      ['Nala', 'spool_change'],
      ['Tiger', 'spool_change'],
      ['Simba', 'look'],
      ['Cleo', 'look'],
    ]);
  });

  it('leaves out a printer that is out of service, whatever it waits for', () => {
    const plan = nextVisits(
      [
        view('Luna', 'awaiting_clear', { mode: 'out_of_service' }),
        view('Nala', 'error', {
          mode: 'out_of_service',
          needsCheck: { reason: 'print_cancelled' },
        }),
        view('Ginger', 'printing', { mode: 'out_of_service', remainingS: 5 * MIN }),
        view('Smokey', 'paused'),
      ],
      now,
      tolerance,
    );
    expect(names(plan.next)).toEqual(['Smokey']);
    expect(plan.after).toBeNull();
  });

  it('plans no visit when only out-of-service printers wait', () => {
    const plan = nextVisits(
      [view('Luna', 'awaiting_clear', { mode: 'out_of_service' })],
      now,
      tolerance,
    );
    expect(plan).toEqual({ next: null, after: null, idleWithinAllowance: [], blocked: [] });
  });

  it('waits for a print that ends within the tolerance instead of coming back for it', () => {
    const plan = nextVisits(
      [view('Luna', 'awaiting_clear'), printing('Patches', 2), printing('Mittens', 72)],
      now,
      tolerance,
    );
    expect(names(plan.next)).toEqual(['Luna', 'Patches']);
    expect(plan.next?.canGoAt).toEqual(new Date('2026-10-26T23:45:00Z'));
    expect(names(plan.after)).toEqual(['Mittens']);
  });

  it('does not keep a waiting printer idle past the tolerance', () => {
    const plan = nextVisits(
      [view('Luna', 'awaiting_clear'), printing('Patches', 25)],
      now,
      tolerance,
    );
    expect(names(plan.next)).toEqual(['Luna']);
    expect(plan.next?.canGoAt).toEqual(now);
    expect(plan.after?.canGoAt).toEqual(new Date('2026-10-27T00:08:00Z'));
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
      expect(plan.next?.canGoAt.getTime()).toBeLessThanOrEqual(deadline.getTime());
      expect(plan.next?.shouldGoAt?.getTime()).toBeLessThanOrEqual(deadline.getTime());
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
    expect(plan.next?.canGoAt).toEqual(later);
    expect(names(plan.after)).toEqual(['Patches']);
  });

  it('takes every printer already waiting along when you can go now, even past the tolerance', () => {
    const later = new Date('2026-10-26T10:45:00Z');
    const plan = nextVisits(
      [
        view('Luna', 'awaiting_clear', { waitingSince: new Date('2026-10-26T10:00:00Z') }),
        view('Ginger', 'paused', { waitingSince: new Date('2026-10-26T10:40:00Z') }),
        printing('Patches', 4),
      ],
      later,
      tolerance,
    );
    expect(names(plan.next)).toEqual(['Luna', 'Ginger']);
    expect(plan.next?.canGoAt).toEqual(later);
    expect(names(plan.after)).toEqual(['Patches']);
  });

  it('counts a print that warms up, and a start under way, by their end', () => {
    const warming = view('Biscuit', 'heating', { remainingS: 30 * MIN });
    const uploading = view('Oreo', 'idle', { remainingS: 40 * MIN });
    const plan = nextVisits([warming, uploading], now, tolerance);
    expect(names(plan.next)).toEqual(['Biscuit', 'Oreo']);
  });

  it('ignores printers without an estimate', () => {
    const plan = nextVisits([view('Oreo', 'printing'), view('Biscuit', 'heating')], now, tolerance);
    expect(plan).toEqual({ next: null, after: null, idleWithinAllowance: [], blocked: [] });
  });

  describe('with a minimum interval', () => {
    const at = (time: string) => new Date(`2026-10-26T${time}:00Z`);
    const hourly = { toleranceS: 20 * MIN, intervalS: 60 * MIN, lastVisitAt: at('14:00') };

    it('lets a person go before the interval has passed, and calls them once it has', () => {
      // A check confirmed at 14:00; Luna is ready at 14:10 and Mittens at 14:40.
      const before = nextVisits(
        [printing('Luna', 5), printing('Mittens', 35)],
        at('14:05'),
        hourly,
      );
      expect(names(before.next)).toEqual(['Luna']);
      expect(before.next?.canGoAt).toEqual(at('14:10'));
      expect(before.next?.shouldGoAt).toEqual(at('15:00'));
      // Mittens is ready by the time the person is called, so that one visit covers it.
      expect(before.after).toBeNull();

      const waiting = nextVisits(
        [
          view('Luna', 'awaiting_clear', { waitingSince: at('14:10') }),
          view('Mittens', 'awaiting_clear', { waitingSince: at('14:40') }),
        ],
        at('14:45'),
        hourly,
      );
      expect(names(waiting.next)).toEqual(['Luna', 'Mittens']);
      expect(waiting.next?.canGoAt).toEqual(at('14:45'));
      expect(waiting.next?.shouldGoAt).toEqual(at('15:00'));
    });

    it('plans the owner’s evening: go at 20:12 with all seven, called at 20:23', () => {
      const evening = (time: string) => new Date(`2026-10-26T${time}Z`);
      const now = evening('20:08:56');
      const waitingSince = ['20:07:05', '20:07:20', '20:07:40', '20:08:05', '20:08:30'];
      const plan = nextVisits(
        [
          ...['Mittens', 'Socks', 'Tiger', 'Luna', 'Nala'].map((name, i) =>
            view(name, 'awaiting_clear', { waitingSince: evening(waitingSince[i] as string) }),
          ),
          view('Ginger', 'printing', { remainingS: 225 }),
          view('Pumpkin', 'printing', { remainingS: 225 }),
        ],
        now,
        { toleranceS: 30 * MIN, intervalS: 15 * MIN, lastVisitAt: now },
      );
      expect(names(plan.next)).toEqual([
        'Mittens',
        'Socks',
        'Tiger',
        'Luna',
        'Nala',
        'Ginger',
        'Pumpkin',
      ]);
      expect(plan.next?.canGoAt).toEqual(evening('20:12:41'));
      expect(plan.next?.shouldGoAt).toEqual(evening('20:23:56'));
    });

    it('does not delay anything without a recorded visit', () => {
      const plan = nextVisits([view('Luna', 'awaiting_clear')], at('14:05'), {
        ...hourly,
        lastVisitAt: null,
      });
      expect(plan.next?.canGoAt).toEqual(at('14:05'));
      expect(plan.next?.shouldGoAt).toEqual(at('14:05'));
    });

    it('does not delay a visit once the interval has passed', () => {
      const plan = nextVisits([view('Luna', 'awaiting_clear')], at('15:20'), hourly);
      expect(plan.next?.shouldGoAt).toEqual(at('15:20'));
    });

    it('keeps the should-go time where it was once it has passed', () => {
      const plan = nextVisits(
        [view('Luna', 'awaiting_clear', { waitingSince: at('14:10') })],
        at('15:30'),
        hourly,
      );
      expect(plan.next?.canGoAt).toEqual(at('15:30'));
      expect(plan.next?.shouldGoAt).toEqual(at('15:00'));
    });

    it('keeps the interval between the next visit and the one after', () => {
      const plan = nextVisits(
        [view('Luna', 'awaiting_clear'), printing('Tiger', 30)],
        at('14:00'),
        { ...hourly, lastVisitAt: null },
      );
      expect(names(plan.next)).toEqual(['Luna']);
      expect(plan.next?.shouldGoAt).toEqual(at('14:00'));
      expect(names(plan.after)).toEqual(['Tiger']);
      expect(plan.after?.canGoAt).toEqual(at('14:30'));
      expect(plan.after?.shouldGoAt).toEqual(at('15:00'));
    });
  });

  describe('with an idle allowance', () => {
    const two = { ...tolerance, idleAllowance: 2 };
    const waiting = () => [
      view('Luna', 'awaiting_clear'),
      view('Nala', 'idle', { needsCheck: { reason: 'print_failed' } }),
    ];

    it('lets a person go for as many waiting printers as allowed, but calls nobody', () => {
      const plan = nextVisits([...waiting(), view('Smokey', 'idle')], now, two);
      expect(names(plan.next)).toEqual(['Luna', 'Nala']);
      expect(plan.next?.canGoAt).toEqual(now);
      expect(plan.next?.shouldGoAt).toBeNull();
      expect(plan.after).toBeNull();
      expect(plan.idleWithinAllowance.map((entry) => entry.printer.name)).toEqual(['Luna', 'Nala']);
      expect(plan.idleWithinAllowance[0]?.readyAt).toEqual(now);
    });

    it('calls once more than the allowance are ready within the tolerance', () => {
      const plan = nextVisits(
        [...waiting(), printing('Patches', 2), printing('Mittens', 9), printing('Tiger', 15)],
        now,
        two,
      );
      expect(names(plan.next)).toEqual(['Luna', 'Nala', 'Patches', 'Mittens', 'Tiger']);
      expect(plan.next?.canGoAt).toEqual(new Date('2026-10-26T23:58:00Z'));
      expect(plan.next?.shouldGoAt).toEqual(new Date('2026-10-26T23:58:00Z'));
      expect(plan.idleWithinAllowance).toEqual([]);
    });

    it('calls for a small group once the next group is ready, but lets a person go now', () => {
      // Luna and Nala alone are within the allowance; Tiger finishes past the tolerance and joins.
      const plan = nextVisits(
        [...waiting(), printing('Tiger', 72), printing('Oreo', 200)],
        now,
        two,
      );
      expect(names(plan.next)).toEqual(['Luna', 'Nala']);
      expect(plan.next?.canGoAt).toEqual(now);
      expect(plan.next?.shouldGoAt).toEqual(new Date('2026-10-27T00:55:00Z'));
      expect(plan.idleWithinAllowance).toEqual([]);
      // Oreo alone stays within the allowance: a person may go for it, nobody is called.
      expect(names(plan.after)).toEqual(['Oreo']);
      expect(plan.after?.canGoAt).toEqual(new Date('2026-10-27T03:03:00Z'));
      expect(plan.after?.shouldGoAt).toBeNull();
    });

    it('names everyone waiting when the merged group is due', () => {
      const plan = nextVisits(
        [
          view('Luna', 'awaiting_clear', { waitingSince: now }),
          view('Nala', 'awaiting_clear', { waitingSince: now }),
          view('Tiger', 'awaiting_clear', { waitingSince: new Date('2026-10-27T00:55:00Z') }),
        ],
        new Date('2026-10-27T00:55:00Z'),
        two,
      );
      expect(names(plan.next)).toEqual(['Luna', 'Nala', 'Tiger']);
      expect(plan.next?.shouldGoAt).toEqual(new Date('2026-10-27T00:55:00Z'));
    });

    it('keeps the minimum interval after a merged visit', () => {
      const plan = nextVisits(
        [
          ...waiting(),
          printing('Tiger', 72),
          printing('Oreo', 100),
          printing('Smokey', 105),
          printing('Pumpkin', 110),
        ],
        now,
        { ...two, intervalS: 60 * MIN },
      );
      expect(plan.next?.shouldGoAt).toEqual(new Date('2026-10-27T00:55:00Z'));
      // Ready by 01:33, but not called earlier than an hour after the merged visit.
      expect(names(plan.after)).toEqual(['Oreo', 'Smokey', 'Pumpkin']);
      expect(plan.after?.canGoAt).toEqual(new Date('2026-10-27T01:33:00Z'));
      expect(plan.after?.shouldGoAt).toEqual(new Date('2026-10-27T01:55:00Z'));
    });

    it('does not count printers out of service', () => {
      const plan = nextVisits(
        [...waiting(), view('Ginger', 'awaiting_clear', { mode: 'out_of_service' })],
        now,
        two,
      );
      expect(names(plan.next)).toEqual(['Luna', 'Nala']);
      expect(plan.next?.shouldGoAt).toBeNull();
      expect(plan.idleWithinAllowance.map((entry) => entry.printer.name)).toEqual(['Luna', 'Nala']);
    });
  });

  describe('with a shortest clearing time', () => {
    const minute = (count: number) => new Date(now.getTime() + count * MIN * 1000);
    const nine = [
      'Luna',
      'Nala',
      'Ginger',
      'Mittens',
      'Socks',
      'Tiger',
      'Oreo',
      'Biscuit',
      'Smokey',
    ];
    const nineWaiting = () =>
      nine.map((name) => view(name, 'awaiting_clear', { waitingSince: minute(-3) }));
    const oneMinute = { ...tolerance, clearMinS: 60 };

    it('lets a person go 9 minutes early to clear 9 waiting printers while the last one ends', () => {
      const plan = nextVisits([...nineWaiting(), printing('Pumpkin', 10)], now, oneMinute);
      expect(names(plan.next)).toEqual([...nine, 'Pumpkin']);
      expect(plan.next?.canGoAt).toEqual(minute(1));
      expect(plan.next?.shouldGoAt).toEqual(minute(1));
    });

    it('counts the printers that will be ready by then when none is ready yet', () => {
      // Ready at 5, 10 and 12 minutes: arriving at 10 clears the first two by 12.
      const plan = nextVisits(
        [printing('Luna', 5), printing('Nala', 10), printing('Ginger', 12)],
        now,
        oneMinute,
      );
      expect(plan.next?.canGoAt).toEqual(minute(10));
      expect(plan.next?.shouldGoAt).toEqual(minute(10));
    });

    it('does not send a person so early that they wait for a printer between the others', () => {
      // Socks and Tiger end at 9.5 minutes. Arriving at 7 would clear Luna and then stand idle;
      // arriving at 8.5 finishes all four at the same time without waiting.
      const plan = nextVisits(
        [
          view('Luna', 'awaiting_clear', { waitingSince: now }),
          view('Socks', 'printing', { remainingS: 9.5 * MIN }),
          view('Tiger', 'printing', { remainingS: 9.5 * MIN }),
          printing('Pumpkin', 10),
        ],
        now,
        oneMinute,
      );
      expect(plan.next?.canGoAt).toEqual(new Date(now.getTime() + 8.5 * MIN * 1000));
    });

    it('never says to go earlier than now', () => {
      const plan = nextVisits([...nineWaiting(), printing('Pumpkin', 10)], now, {
        ...tolerance,
        clearMinS: 2 * MIN,
      });
      expect(plan.next?.canGoAt).toEqual(now);
      // The call stays in the past, at the first ready time: 3 minutes ago.
      expect(plan.next?.shouldGoAt).toEqual(minute(-3));
    });

    it('never says to go before the first printer is ready', () => {
      const plan = nextVisits([printing('Luna', 2), printing('Nala', 10)], now, {
        ...tolerance,
        clearMinS: 10 * MIN,
      });
      expect(plan.next?.canGoAt).toEqual(minute(2));
      expect(plan.next?.shouldGoAt).toEqual(minute(2));
    });

    it('changes nothing when every printer of the visit already waits', () => {
      const plan = nextVisits([...nineWaiting(), printing('Pumpkin', 40)], now, oneMinute);
      expect(names(plan.next)).toEqual(nine);
      expect(plan.next?.canGoAt).toEqual(now);
      expect(plan.next?.shouldGoAt).toEqual(minute(-3));
      expect(plan.after?.canGoAt).toEqual(minute(40));
    });

    it('still calls no earlier than the minimum interval after the last visit', () => {
      const plan = nextVisits([...nineWaiting(), printing('Pumpkin', 10)], now, {
        ...oneMinute,
        intervalS: 15 * MIN,
        lastVisitAt: minute(-5),
      });
      expect(plan.next?.canGoAt).toEqual(minute(1));
      expect(plan.next?.shouldGoAt).toEqual(minute(10));
    });

    it('moves the call for a merged visit by the printers counted for it', () => {
      // Luna and Nala are within the allowance; Tiger, past the tolerance, joins them for the call.
      const plan = nextVisits(
        [view('Luna', 'awaiting_clear'), view('Nala', 'paused'), printing('Tiger', 72)],
        now,
        { ...oneMinute, idleAllowance: 2 },
      );
      expect(names(plan.next)).toEqual(['Luna', 'Nala']);
      expect(plan.next?.canGoAt).toEqual(now);
      expect(plan.next?.shouldGoAt).toEqual(minute(70));
    });

    it('plans exactly as without it when the shortest time is 0', () => {
      const scenarios: [PrinterView[], VisitOptions][] = [
        [[...nineWaiting(), printing('Pumpkin', 10)], tolerance],
        [[printing('Luna', 5), printing('Nala', 10), printing('Ginger', 72)], tolerance],
        [
          [view('Luna', 'awaiting_clear'), view('Nala', 'paused'), printing('Tiger', 72)],
          { ...tolerance, idleAllowance: 2, intervalS: 30 * MIN, lastVisitAt: minute(-10) },
        ],
      ];
      for (const [views, options] of scenarios) {
        expect(nextVisits(views, now, { ...options, clearMinS: 0 })).toEqual(
          nextVisits(views, now, options),
        );
      }
    });

    it('reminds once while the last print still runs, and the call stays when it ends', () => {
      const start = minute(0);
      const at = (count: number) => new Date(start.getTime() + count * MIN * 1000);
      const waiting = nine.map((name) => view(name, 'awaiting_clear', { waitingSince: start }));

      const early = nextVisits([...waiting, printing('Pumpkin', 9)], at(1), oneMinute);
      const due = dueReminder(early, at(1), null);
      expect(names(due)).toEqual(nine);
      expect(due?.shouldGoAt).toEqual(at(1));

      const done = view('Pumpkin', 'awaiting_clear', { waitingSince: at(10) });
      const later = nextVisits([...waiting, done], at(10), oneMinute);
      expect(dueReminder(later, at(10), null)?.shouldGoAt).toEqual(at(1));
    });
  });

  describe('with a cooling time', () => {
    const cooling = { ...tolerance, toleranceS: 0 };
    const at = (minutes: number) => new Date(now.getTime() + minutes * MIN * 1000);
    const cools = (printer: PrinterView, minutes = 15) => ({ ...printer, coolingS: minutes * MIN });

    it('counts a printer still printing as ready once its print has ended and cooled', () => {
      const plan = nextVisits([cools(printing('Luna', 10))], now, cooling);
      expect(plan.next?.printers[0]?.readyAt).toEqual(at(25));
      expect(plan.next?.canGoAt).toEqual(at(25));
    });

    it('cools each running print for its own printer’s time', () => {
      const plan = nextVisits(
        [cools(printing('Luna', 10), 30), cools(printing('Nala', 10), 0)],
        now,
        cooling,
      );
      expect(plan.next?.printers.map((entry) => [entry.printer.name, entry.readyAt])).toEqual([
        ['Nala', at(10)],
      ]);
      expect(plan.after?.printers[0]?.readyAt).toEqual(at(40));
    });

    it('counts a plate that cools as ready when cooling ends', () => {
      const luna = view('Luna', 'awaiting_clear', { waitingSince: at(-5), coolingUntil: at(10) });
      const plan = nextVisits([luna], now, cooling);
      expect(plan.next?.printers[0]?.readyAt).toEqual(at(10));
      expect(plan.next?.shouldGoAt).toEqual(at(10));
      expect(plan.idleWithinAllowance).toEqual([]);
    });

    it('counts a plate that has cooled as ready since cooling ended', () => {
      const luna = view('Luna', 'awaiting_clear', { waitingSince: at(-20), coolingUntil: at(-5) });
      expect(nextVisits([luna], now, cooling).next?.printers[0]?.readyAt).toEqual(at(-5));
    });

    it('keeps the wait when it began after cooling would have ended, as after a restart', () => {
      const luna = view('Luna', 'awaiting_clear', { waitingSince: at(-5), coolingUntil: at(-30) });
      expect(nextVisits([luna], now, cooling).next?.printers[0]?.readyAt).toEqual(at(-5));
    });

    it('reminds of a cooling printer only once it has cooled', () => {
      const views = [
        view('Luna', 'awaiting_clear', { waitingSince: at(-5), coolingUntil: at(10) }),
      ];
      expect(dueReminder(nextVisits(views, at(9), cooling), at(9), null)).toBeNull();
      expect(names(dueReminder(nextVisits(views, at(10), cooling), at(10), null))).toEqual([
        'Luna',
      ]);
    });

    it('plans exactly as without it when the cooling time is 0', () => {
      const views = [view('Luna', 'awaiting_clear', { waitingSince: at(-5) }), printing('Nala', 5)];
      expect(nextVisits(views, now, cooling)).toEqual(
        nextVisits(views, now, { ...tolerance, toleranceS: 0 }),
      );
    });
  });

  it('calls nobody during a clearing hold, but still says when a person can go', () => {
    const views = [view('Luna', 'awaiting_clear'), printing('Ginger', 30)];
    const plan = nextVisits(views, now, { ...tolerance, idleAllowance: 1, onHold: true });
    expect(names(plan.next)).toEqual(['Luna']);
    expect(plan.next?.canGoAt).toEqual(now);
    expect(plan.next?.shouldGoAt).toBeNull();
    expect(names(plan.after)).toEqual(['Ginger']);
    expect(plan.after?.shouldGoAt).toBeNull();
    expect(plan.idleWithinAllowance).toEqual([]);
    expect(dueReminder(plan, now, null)).toBeNull();
  });

  it('has nothing to plan for an empty farm', () => {
    expect(nextVisits([], now, tolerance)).toEqual({
      next: null,
      after: null,
      idleWithinAllowance: [],
      blocked: [],
    });
  });

  describe('under print blocks (spec 5.12)', () => {
    const at = (time: string) => new Date(`2026-10-27T${time}:00Z`);
    const nextDay = (time: string) => new Date(`2026-10-28T${time}:00Z`);
    const blockToSeven = { Luna: { until: nextDay('07:00') } };
    const luna = () => view('Luna', 'awaiting_clear', { waitingSince: at('22:30') });
    const nala = () => view('Nala', 'awaiting_clear', { waitingSince: at('23:00') });
    const blockedNames = (plan: { blocked: { printer: PrinterView }[] }) =>
      plan.blocked.map((entry) => entry.printer.name);

    it('Luna finished at 22:30 inside a block to 07:00 is listed as blocked and not counted with the setting off', () => {
      const plan = nextVisits([luna(), nala()], at('23:30'), {
        ...tolerance,
        blocks: blockToSeven,
      });
      expect(names(plan.next)).toEqual(['Nala']);
      expect(blockedNames(plan)).toEqual(['Luna']);
      expect(plan.blocked[0]?.readyAt).toEqual(at('22:30'));
      const alone = nextVisits([luna()], at('23:30'), { ...tolerance, blocks: blockToSeven });
      expect(alone.next).toBeNull();
      expect(blockedNames(alone)).toEqual(['Luna']);
    });

    it('with the setting on Luna counts from 22:30', () => {
      const plan = nextVisits([luna()], at('23:30'), {
        ...tolerance,
        blocks: blockToSeven,
        blockedPrintsCall: true,
      });
      expect(names(plan.next)).toEqual(['Luna']);
      expect(plan.next?.shouldGoAt).toEqual(at('22:30'));
      expect(plan.blocked).toEqual([]);
    });

    it('a printer waiting for a start confirmation counts like any ready printer', () => {
      const confirm = view('Mittens', 'awaiting_clear', { waitingSince: nextDay('05:00') });
      const plan = nextVisits([confirm, luna()], nextDay('06:00'), {
        ...tolerance,
        blocks: blockToSeven,
      });
      expect(names(plan.next)).toEqual(['Mittens']);
      expect(blockedNames(plan)).toEqual(['Luna']);
    });

    it('after the block ends Luna is ordinary', () => {
      const plan = nextVisits([luna()], nextDay('07:30'), { ...tolerance, blocks: blockToSeven });
      expect(names(plan.next)).toEqual(['Luna']);
      expect(plan.blocked).toEqual([]);
      const lifted = nextVisits([luna()], nextDay('07:00'), { ...tolerance, blocks: blockToSeven });
      expect(names(lifted.next)).toEqual(['Luna']);
    });

    it('Tiger paused for a spool inside a block still calls someone; a check waits like a plate', () => {
      // A paused print is running, and a block leaves running prints alone (spec 5.11).
      const tiger = view('Tiger', 'paused', { waitingSince: at('22:20') });
      const smokey = view('Smokey', 'idle', {
        needsCheck: { reason: 'print_failed' },
        waitingSince: at('22:40'),
      });
      const blocks = { Tiger: { until: nextDay('07:00') }, Smokey: { until: nextDay('07:00') } };
      const plan = nextVisits([tiger, smokey], at('23:00'), { ...tolerance, blocks });
      expect(names(plan.next)).toEqual(['Tiger']);
      expect(blockedNames(plan)).toEqual(['Smokey']);
    });

    it('holds a block with no end until it is lifted', () => {
      const plan = nextVisits([luna()], nextDay('06:00'), {
        ...tolerance,
        blocks: { Luna: { until: null } },
      });
      expect(plan.next).toBeNull();
      expect(blockedNames(plan)).toEqual(['Luna']);
    });
  });
});

describe('dueReminder', () => {
  const at = (time: string) => new Date(`2026-10-26T${time}:00Z`);
  const hourly = { toleranceS: 20 * MIN, intervalS: 60 * MIN, lastVisitAt: at('14:00') };
  const remind = (views: PrinterView[], time: string, options: VisitOptions = hourly) =>
    dueReminder(nextVisits(views, at(time), options), at(time), options.lastVisitAt);

  it('reminds of the next visit once its should-go time has come', () => {
    const views = [view('Luna', 'awaiting_clear', { waitingSince: at('14:10') })];
    expect(remind(views, '14:59')).toBeNull();
    const due = remind(views, '15:00');
    expect(names(due)).toEqual(['Luna']);
    expect(due?.shouldGoAt).toEqual(at('15:00'));
  });

  it('names only the printers that already wait', () => {
    const views = [
      view('Luna', 'awaiting_clear', { waitingSince: at('14:50') }),
      printing('Mittens', 5),
    ];
    // Mittens ends at 15:05, within the tolerance, so the call waits for it.
    expect(remind(views, '15:00')).toBeNull();
    const finished = [
      view('Luna', 'awaiting_clear', { waitingSince: at('14:50') }),
      view('Mittens', 'awaiting_clear', { waitingSince: at('15:05') }),
    ];
    expect(names(remind(finished, '15:05'))).toEqual(['Luna', 'Mittens']);
  });

  it('does not remind when nobody is called', () => {
    const views = [view('Luna', 'awaiting_clear'), view('Nala', 'paused')];
    expect(remind(views, '15:30', { ...hourly, idleAllowance: 2 })).toBeNull();
  });

  it('does not remind of printers a person just left waiting, without an interval', () => {
    const noLimit = { ...hourly, intervalS: 0, lastVisitAt: at('20:10') };
    const nala = view('Nala', 'awaiting_clear', { waitingSince: at('20:05') });
    expect(remind([nala], '20:11', noLimit)).toBeNull();
    // Tiger finishes after the visit, so nobody has seen it yet.
    const tiger = view('Tiger', 'awaiting_clear', { waitingSince: at('20:40') });
    expect(names(remind([nala, tiger], '20:41', noLimit))).toEqual(['Nala', 'Tiger']);
  });

  it('reminds of printers left waiting once the interval has passed', () => {
    const left = { ...hourly, lastVisitAt: at('20:10') };
    const nala = view('Nala', 'awaiting_clear', { waitingSince: at('20:05') });
    expect(remind([nala], '21:09', left)).toBeNull();
    expect(names(remind([nala], '21:10', left))).toEqual(['Nala']);
  });

  it('has nothing to remind of on a quiet farm', () => {
    expect(remind([], '15:00')).toBeNull();
  });
});

describe('readyEntriesOf', () => {
  it('names what each printer needs, in the order they become ready', () => {
    const { ready } = readyEntriesOf(
      [
        printing('Luna', 10),
        view('Ginger', 'awaiting_clear'),
        view('Nala', 'paused'),
        view('Smokey', 'idle', { needsCheck: { reason: 'print_cancelled' } }),
      ],
      now,
      {},
    );
    expect(ready.map((entry) => [entry.id, entry.action])).toEqual([
      ['Ginger', 'clear'],
      ['Nala', 'look'],
      ['Smokey', 'check'],
      ['Luna', 'clear'],
    ]);
  });

  it('leaves out a printer whose plate clears itself, unless it waits for a person', () => {
    const passes = {
      number: 2,
      planned: null,
      progress: 0.5,
      remainingS: 600,
      endsAt: null,
      printProgress: null,
      clearsItself: true,
    };
    const { ready } = readyEntriesOf(
      [
        { ...printing('Luna', 10), passes },
        { ...printing('Tiger', 10), passes: { ...passes, clearsItself: false } },
        view('Nala', 'paused', { passes }),
      ],
      now,
      {},
    );
    expect(ready.map((entry) => [entry.id, entry.action])).toEqual([
      ['Nala', 'look'],
      ['Tiger', 'clear'],
    ]);
  });

  it('keeps a printer under a print block apart', () => {
    const { ready, blocked } = readyEntriesOf([view('Ginger', 'awaiting_clear')], now, {
      blocks: { Ginger: { until: null } },
    });
    expect(ready).toEqual([]);
    expect(blocked.map((entry) => entry.id)).toEqual(['Ginger']);
  });
});

/** 26 October 2026 at `time`, `days` later; the helpers below read like the plan's examples. */
const at = (time: string, days = 0) =>
  new Date(
    Date.parse(`2026-10-26T${time.length === 5 ? `${time}:00` : time}Z`) + days * 86_400_000,
  );
const window = (from: string, to: string, days = 0): Span => ({
  from: at(from, days),
  to: at(to, days),
});
const entries = (...times: string[]): ReadyEntry[] =>
  times.map((time, index) => ({ id: `p${index}`, readyAt: at(time), action: 'clear' }));
const options = (extra: Partial<PlanOptions> = {}): PlanOptions => ({
  toleranceS: 20 * MIN,
  intervalS: 0,
  idleAllowance: 0,
  clearMinS: 0,
  clearMaxS: 0,
  lastVisitAt: null,
  now: at('00:00'),
  ...extra,
});
const ids = (visit: { printers: { id: string }[] } | undefined) =>
  visit?.printers.map((printer) => printer.id);

describe('planVisits', () => {
  it('plans two visits from four ready times with the tolerance and the interval, as nextVisits does', () => {
    const { visits } = planVisits(
      entries('20:00', '20:10', '21:30', '21:35'),
      options({ intervalS: 90 * MIN, lastVisitAt: at('19:00') }),
    );
    expect(visits.map((visit) => visit.canGoAt)).toEqual([at('20:10'), at('21:35')]);
    expect(visits.map((visit) => visit.shouldGoAt)).toEqual([at('20:30'), at('22:00')]);
  });

  it('a ready time outside every window waits for the next window start', () => {
    const { visits } = planVisits(
      entries('06:20'),
      options({ windows: [window('08:00', '17:00')] }),
    );
    expect(visits).toHaveLength(1);
    expect(visits[0]?.opensAt).toEqual(at('08:00'));
    expect(visits[0]?.canGoAt).toEqual(at('08:00'));
    expect(visits[0]?.printers[0]?.effectiveReadyAt).toEqual(at('08:00'));
    expect(visits[0]?.printers[0]?.doneAt).toEqual(at('08:00'));
  });

  it('the window end cuts the group (scheduler spec 4.4)', () => {
    const { visits } = planVisits(
      entries('22:50', '23:15'),
      options({ windows: [window('20:00', '23:00'), window('08:00', '17:00', 1)] }),
    );
    expect(visits.map((visit) => visit.canGoAt)).toEqual([at('22:50'), at('08:00', 1)]);
    expect(visits.map(ids)).toEqual([['p0'], ['p1']]);
  });

  const afternoon = {
    toleranceS: 45 * MIN,
    intervalS: 30 * MIN,
    clearMinS: 15,
    lastVisitAt: at('14:15'),
    now: at('16:00'),
  };

  it("the owner's afternoon: 16:19 and 17:01 make one visit called at 17:00:45", () => {
    const { visits } = planVisits(
      entries('16:19', '17:01'),
      options({ ...afternoon, windows: [window('08:00', '20:00')] }),
    );
    expect(visits).toHaveLength(1);
    expect(visits[0]?.opensAt).toEqual(at('16:19'));
    expect(visits[0]?.canGoAt).toEqual(at('17:00:45'));
    expect(visits[0]?.shouldGoAt).toEqual(at('17:00:45'));
    expect(ids(visits[0])).toEqual(['p0', 'p1']);
  });

  it('with the window ending at 17:00 the 17:01 printer goes to the next window', () => {
    const { visits } = planVisits(
      entries('16:19', '17:01'),
      options({ ...afternoon, windows: [window('08:00', '17:00'), window('08:00', '17:00', 1)] }),
    );
    expect(visits.map((visit) => visit.canGoAt)).toEqual([at('16:19'), at('08:00', 1)]);
  });

  it('a ready time at the window end is inside it', () => {
    const { visits } = planVisits(
      entries('17:00'),
      options({ windows: [window('08:00', '17:00'), window('08:00', '17:00', 1)] }),
    );
    expect(visits[0]?.canGoAt).toEqual(at('17:00'));
    expect(visits[0]?.windowEndsAt).toEqual(at('17:00'));
  });

  it('now outside every window: the engine waits, the personal plan does not', () => {
    const waiting = entries('02:00');
    const night = { now: at('03:00') };
    const engine = planVisits(waiting, options({ ...night, windows: [window('08:00', '17:00')] }));
    expect(engine.visits[0]?.canGoAt).toEqual(at('08:00'));
    const personal = planVisits(waiting, options(night));
    expect(personal.visits[0]?.canGoAt).toEqual(at('03:00'));
  });

  it('a print left waiting past a window goes to the window after it', () => {
    const { visits } = planVisits(
      entries('16:00'),
      options({
        now: at('09:00', 1),
        windows: [window('08:00', '17:00'), window('08:00', '17:00', 1)],
      }),
    );
    expect(visits[0]?.canGoAt).toEqual(at('09:00', 1));
    expect(visits[0]?.windowEndsAt).toEqual(at('17:00', 1));
  });

  it('the interval never pushes a visit past its window', () => {
    const { visits } = planVisits(
      entries('16:55'),
      options({
        now: at('16:51'),
        intervalS: 30 * MIN,
        lastVisitAt: at('16:50'),
        windows: [window('08:00', '17:00')],
      }),
    );
    expect(visits[0]?.shouldGoAt).toEqual(at('17:00'));
  });

  it('the interval counts only inside a window (scheduler spec 4.5, SQ15)', () => {
    const windows = [window('08:00', '21:30'), window('22:00', '22:20')];
    const { visits } = planVisits(
      entries('21:20', '21:50'),
      options({ intervalS: 90 * MIN, lastVisitAt: at('21:00'), windows }),
    );
    expect(visits.map((visit) => visit.shouldGoAt)).toEqual([at('21:30'), at('22:00')]);
  });

  it('a visit can take ready times up to the tolerance, the window end or its call time', () => {
    const windows = [window('08:00', '17:00')];
    const plan = (ready: string, extra: Partial<PlanOptions> = {}) =>
      planVisits(entries(ready), options({ windows, ...extra })).visits[0]?.latestAt;
    expect(plan('10:00')).toEqual(at('10:20'));
    expect(plan('16:50')).toEqual(at('17:00'));
    expect(plan('10:00', { intervalS: 60 * MIN, lastVisitAt: at('10:00') })).toEqual(at('11:00'));
  });

  it('the engine counts the interval from the call it expects, not from a time that passed', () => {
    const ready = entries('10:00', '11:40');
    const late = { now: at('11:00'), intervalS: 90 * MIN };
    const engine = planVisits(ready, options({ ...late, windows: [window('08:00', '17:00')] }));
    expect(engine.visits[1]?.shouldGoAt).toEqual(at('12:30'));
    expect(planVisits(ready, options(late)).visits[1]?.shouldGoAt).toEqual(at('11:40'));
  });

  it('a visit also takes a printer ready by its call time', () => {
    const { visits } = planVisits(
      entries('10:00', '10:35'),
      options({ intervalS: 60 * MIN, lastVisitAt: at('10:00') }),
    );
    expect(visits).toHaveLength(1);
    expect(visits[0]?.shouldGoAt).toEqual(at('11:00'));
    expect(ids(visits[0])).toEqual(['p0', 'p1']);
  });

  it('the first printer of a group is done at the call time plus the walk', () => {
    const { visits } = planVisits(
      entries('16:19', '17:01'),
      options({ ...afternoon, clearMaxS: 90, windows: [window('08:00', '20:00')] }),
    );
    expect(visits[0]?.printers.map((printer) => printer.doneAt)).toEqual([
      at('17:02:15'),
      at('17:03:45'),
    ]);
  });

  it('a walk starts from now when the call time has passed', () => {
    const { visits } = planVisits(entries('10:00'), options({ now: at('12:00'), clearMaxS: 90 }));
    expect(visits[0]?.shouldGoAt).toEqual(at('10:00'));
    expect(visits[0]?.printers[0]?.doneAt).toEqual(at('12:01:30'));
  });

  it('valuesAt gives each visit the values in force at its time', () => {
    const values = options();
    const { visits } = planVisits(
      entries('13:00', '13:30', '15:00', '15:50'),
      options({
        valuesAt: (time) => ({
          ...values,
          toleranceS: (time.getTime() < at('14:00').getTime() ? 20 : 60) * MIN,
        }),
      }),
    );
    expect(visits.map((visit) => visit.opensAt)).toEqual([at('13:00'), at('13:30'), at('15:00')]);
    expect(visits.map((visit) => visit.printers.length)).toEqual([1, 1, 2]);
  });

  it('windows null plans as without windows; an empty list reaches nothing', () => {
    const ready = entries('10:00');
    expect(planVisits(ready, options({ windows: null })).visits).toHaveLength(1);
    const nobody = planVisits(ready, options({ windows: [] }));
    expect(nobody.visits).toEqual([]);
    expect(nobody.unreached).toEqual(ready);
  });

  it('a ready time after the last window is unreached', () => {
    const { visits, unreached } = planVisits(
      entries('10:00', '18:00'),
      options({ windows: [window('08:00', '17:00')] }),
    );
    expect(visits.map(ids)).toEqual([['p0']]);
    expect(unreached.map((entry) => entry.id)).toEqual(['p1']);
  });

  it("a clearing hold calls nobody and clears nothing in the engine's eyes", () => {
    const { visits, idleWithinAllowance } = planVisits(
      entries('10:00', '12:00'),
      options({ onHold: true, clearMaxS: 90 }),
    );
    expect(visits.map((visit) => visit.shouldGoAt)).toEqual([null, null]);
    expect(visits[0]?.printers[0]?.doneAt).toEqual(at('10:01:30'));
    expect(idleWithinAllowance).toEqual([]);
  });

  it('the idle allowance counts no further than the window', () => {
    const { visits } = planVisits(
      entries('16:00', '16:00'),
      options({ idleAllowance: 2, windows: [window('08:00', '17:00')] }),
    );
    expect(visits[0]?.shouldGoAt).toBeNull();
    const across = planVisits(
      [...entries('16:50'), { id: 'late', readyAt: at('09:00', 1), action: 'clear' }],
      options({
        idleAllowance: 1,
        windows: [window('08:00', '17:00'), window('08:00', '17:00', 1)],
      }),
    );
    expect(across.visits[0]?.shouldGoAt).toBeNull();
  });
});

describe('nearMisses', () => {
  const windows = [window('08:00', '17:00'), window('08:00', '17:00', 1)];

  it("names a printer ready within the tolerance after a window's end", () => {
    expect(nearMisses(entries('17:01'), windows, 45 * MIN)).toEqual([
      { id: 'p0', readyAt: at('17:01'), leavesAt: at('17:00'), clearedAt: at('08:00', 1) },
    ]);
  });

  it('ignores a printer ready inside a window or long after one', () => {
    expect(nearMisses(entries('16:30', '19:00'), windows, 45 * MIN)).toEqual([]);
  });

  it('clearedAt is null past the last window', () => {
    const [miss] = nearMisses(entries('17:01'), [window('08:00', '17:00')], 45 * MIN);
    expect(miss?.clearedAt).toBeNull();
  });
});

describe('afterClearingHold (spec 4.2.15)', () => {
  const at = (minutes: number) => new Date(now.getTime() + minutes * 60_000);
  const ready: ReadyEntry[] = [
    { id: 'whiskers', action: 'clear', readyAt: at(10) },
    { id: 'mittens', action: 'clear', readyAt: at(90) },
    { id: 'tiger', action: 'check', readyAt: at(10) },
  ];

  it('a hold until an hour from now moves earlier plates to its end and leaves the rest', () => {
    expect(afterClearingHold(ready, at(60))).toEqual([
      { id: 'whiskers', action: 'clear', readyAt: at(60) },
      { id: 'mittens', action: 'clear', readyAt: at(90) },
      { id: 'tiger', action: 'check', readyAt: at(10) },
    ]);
  });

  it('a hold without an end leaves no plate for a visit to clear; a check stays', () => {
    expect(afterClearingHold(ready, null)).toEqual([
      { id: 'tiger', action: 'check', readyAt: at(10) },
    ]);
  });
});
