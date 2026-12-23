import { FakeClock, type PrinterView } from '@plastic-barrel/core';
import type { PastRun } from '@plastic-barrel/db';
import { describe, expect, it } from 'vitest';
import { type LocationHistoryDeps, locationHistory } from './location-history.ts';

const CAT_ROOM = 'cat-room';
const day = (date: number, time: string) =>
  new Date(`2026-11-${String(date).padStart(2, '0')}T${time}:00Z`);

function run(id: string, change: Partial<PastRun> = {}): PastRun {
  return {
    id,
    printerId: 'whiskers',
    rowId: null,
    path: 'cats/wand-handles.gcode',
    plateName: null,
    slicedS: 3600,
    startedAt: day(10, '08:00'),
    printed: true,
    endedAt: day(10, '10:00'),
    outcome: 'complete',
    reason: null,
    yielded: 4,
    rejected: 0,
    counted: true,
    settledAt: day(10, '11:00'),
    waiting: false,
    spoolChanges: [],
    loop: null,
    ...change,
  };
}

type Stretch = Awaited<ReturnType<LocationHistoryDeps['printerLog']['stretches']>>[number];
type LogEvent = Awaited<ReturnType<LocationHistoryDeps['printerLog']['events']>>[number];

function stretch(change: Partial<Stretch>): Stretch {
  return {
    printerId: 'whiskers',
    condition: 'needs_check',
    subject: null,
    from: day(10, '10:00'),
    to: day(10, '12:00'),
    ...change,
  };
}

function event(condition: LogEvent['condition'], at: Date, subject: string | null = null) {
  return { printerId: 'whiskers', condition, subject, at };
}

/** The history of 10 November, seen from the 20th. */
function history(
  has: {
    runs?: PastRun[];
    stretches?: Stretch[];
    events?: LogEvent[];
    clears?: Map<string, { at: Date; by: string | null }>;
    confirmed?: Array<{ printerId: string; at: Date; by: string | null }>;
    open?: Array<{ printerId: string; createdAt: Date }>;
  },
  range: { from?: Date; to?: Date } = {},
) {
  const asked: { stretches: Date[]; events: Date[] } = { stretches: [], events: [] };
  const result = locationHistory(
    {
      clock: new FakeClock(day(20, '12:00')),
      locations: { get: async () => ({ id: CAT_ROOM }) as never },
      farm: {
        views: () =>
          [
            { id: 'whiskers', location: { id: CAT_ROOM } },
            { id: 'mittens', location: { id: 'attic' } },
          ] as unknown as PrinterView[],
      },
      runs: {
        past: async (ids) => (has.runs ?? []).filter((one) => ids.includes(one.printerId)),
        oldestAt: async () => day(1, '09:00'),
        openRuns: async () => (has.open ?? []) as never,
      },
      printerLog: {
        stretches: async (_ids, from, to) => {
          asked.stretches = [from, to];
          return has.stretches ?? [];
        },
        events: async (_ids, _conditions, from, to) => {
          asked.events = [from, to];
          return has.events ?? [];
        },
      },
      farmActions: {
        clearsOf: async () => has.clears ?? new Map(),
        checksConfirmed: async () => has.confirmed ?? [],
      },
      presenceAt: async () => [
        { locationId: CAT_ROOM, userId: 'ann', from: day(10, '08:00'), to: day(10, '12:00') },
        { locationId: CAT_ROOM, userId: 'bob', from: day(10, '11:00'), to: day(10, '18:00') },
      ],
    },
    CAT_ROOM,
    range.from ?? day(10, '00:00'),
    range.to ?? day(11, '00:00'),
  );
  return result.then((value) => {
    if (value === null) throw new Error('No history');
    return { ...value, asked };
  });
}

describe('the runs of a location’s history', () => {
  it('a failed print says its reason, who cleared it and how many parts were good', async () => {
    const { runs } = await history({
      runs: [
        run('run-1', {
          plateName: 'Laser mouse shell',
          outcome: 'error',
          reason: 'Move out of range',
          rejected: 4,
        }),
      ],
      clears: new Map([['run-1', { at: day(10, '10:50'), by: 'barsik' }]]),
    });
    expect(runs).toEqual([
      expect.objectContaining({
        plateName: 'Laser mouse shell',
        outcome: 'error',
        reason: 'Move out of range',
        cancelledBy: null,
        clearedAt: day(10, '10:50'),
        clearedBy: 'barsik',
        parts: { good: 0, total: 4 },
      }),
    ]);
  });

  it('a cancelled print names who cancelled it, and takes no name from another print', async () => {
    const { runs } = await history({
      runs: [
        run('run-1', { outcome: 'cancelled', endedAt: day(10, '09:00') }),
        run('run-2', {
          outcome: 'cancelled',
          startedAt: day(10, '12:00'),
          endedAt: day(10, '13:00'),
        }),
      ],
      events: [event('print_cancelled', day(10, '08:59'), 'bob')],
    });
    expect(runs.map((one) => one.cancelledBy)).toEqual(['bob', null]);
  });

  it('counts no parts before a person did, nor for a file of no known parts', async () => {
    const { runs } = await history({
      runs: [
        run('waits', { counted: false, settledAt: null, waiting: true }),
        run('unknown', { yielded: 0 }),
      ],
    });
    expect(runs.map((one) => [one.plateName, one.parts, one.clearedAt])).toEqual([
      ['wand-handles.gcode', null, null],
      ['wand-handles.gcode', null, day(10, '11:00')],
    ]);
  });

  it('holds the pauses inside each print, also those before the range', async () => {
    const { runs, asked } = await history({
      runs: [run('run-1', { startedAt: day(9, '20:00') })],
      stretches: [
        stretch({
          condition: 'paused',
          subject: 'runout',
          from: day(9, '21:00'),
          to: day(9, '21:30'),
        }),
        stretch({ condition: 'paused', from: day(10, '15:00'), to: day(10, '15:10') }),
      ],
    });
    expect(asked.stretches[0]).toEqual(day(9, '20:00'));
    expect(runs[0]?.pauses).toEqual([
      { from: day(9, '21:00'), to: day(9, '21:30'), cause: 'runout' },
    ]);
  });
});

describe('what kept a printer idle', () => {
  it('a check says its reason and who confirmed it', async () => {
    const { checks, offline } = await history({
      stretches: [
        stretch({ subject: 'print_failed' }),
        stretch({ condition: 'offline', from: day(10, '14:00'), to: day(10, '15:00') }),
        stretch({ subject: 'restart', from: day(9, '10:00'), to: day(9, '11:00') }),
      ],
      confirmed: [
        { printerId: 'mittens', at: day(10, '12:00'), by: 'ann' },
        { printerId: 'whiskers', at: day(10, '12:00'), by: 'barsik' },
      ],
    });
    expect(checks).toEqual([
      {
        printerId: 'whiskers',
        from: day(10, '10:00'),
        to: day(10, '12:00'),
        reason: 'print_failed',
        by: 'barsik',
      },
    ]);
    expect(offline).toEqual([
      { printerId: 'whiskers', from: day(10, '14:00'), to: day(10, '15:00') },
    ]);
  });

  it('a restart a person sent is one restart, with their name', async () => {
    const { restarts, asked } = await history({
      events: [
        // Sent just before the range: Klipper came back inside it.
        event('klipper_restart', day(9, '23:59'), 'ann'),
        event('klipper_restarted', day(10, '00:00')),
        event('firmware_restart', day(10, '09:00'), 'bob'),
        event('klipper_restarted', day(10, '09:01')),
        event('klipper_restarted', day(10, '16:00')),
      ],
    });
    expect(asked.events[0]).toEqual(day(9, '23:58'));
    expect(restarts).toEqual([
      { printerId: 'whiskers', at: day(10, '09:00'), by: 'bob' },
      { printerId: 'whiskers', at: day(10, '16:00'), by: null },
    ]);
  });

  it('merges the presence of people into windows', async () => {
    expect((await history({})).presence).toEqual([
      { from: day(10, '08:00'), to: day(10, '18:00') },
    ]);
  });
});

describe('a settled range', () => {
  it('is one where nothing will change', async () => {
    const settled = async (...args: Parameters<typeof history>) => (await history(...args)).settled;
    expect(await settled({ runs: [run('run-1')], stretches: [stretch({})] })).toBe(true);
    expect(await settled({ runs: [run('run-1', { settledAt: null, waiting: true })] })).toBe(false);
    expect(await settled({ stretches: [stretch({ to: null })] })).toBe(false);
    expect(await settled({ open: [{ printerId: 'whiskers', createdAt: day(10, '20:00') }] })).toBe(
      false,
    );
    expect(await settled({ open: [{ printerId: 'whiskers', createdAt: day(12, '20:00') }] })).toBe(
      true,
    );
    expect(await settled({}, { from: day(20, '00:00'), to: day(20, '11:30') })).toBe(false);
  });
});
