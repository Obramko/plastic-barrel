import { describe, expect, it } from 'vitest';
import type { QuietWindow } from './quiet-hours.ts';
import {
  DEFAULT_QUIET_MODES,
  eveningReport,
  morningReport,
  quietFromStaffed,
  quietModesOf,
  quietSound,
  type ReportNotification,
  type ReportPrinter,
  reportMoments,
} from './quiet-modes.ts';

const ZONE = 'Europe/Paris';
const NIGHTS: QuietWindow[] = [1, 2, 3, 4, 5, 6, 7].map((day) => ({
  day: day as QuietWindow['day'],
  from: '23:00',
  to: '08:00',
}));

describe('quietSound', () => {
  const quiet = { inStretch: true, modes: { ...DEFAULT_QUIET_MODES }, dangerRings: true };
  const failed = { kind: 'print_failed', reason: null, shelf: 'now' };
  const hot = { kind: 'printer_warning', reason: 'paused_hot_nozzle', shelf: 'now' };

  // Review focus 1: the default modes keep what quiet hours did before them.
  it.each([
    ['a failure in quiet hours', quiet, failed, 'silent'],
    [
      'a finished print in quiet hours',
      quiet,
      { ...failed, kind: 'print_finished', shelf: 'visit' },
      'silent',
    ],
    [
      'a dispatcher notice in quiet hours',
      quiet,
      { ...failed, kind: 'printer_offline', shelf: 'dispatcher' },
      'silent',
    ],
    ['danger that still rings', quiet, hot, 'ring'],
    ['danger with the switch off', { ...quiet, dangerRings: false }, hot, 'silent'],
    ['anything outside quiet hours', { ...quiet, inStretch: false }, failed, 'day'],
  ] as const)('%s', (_name, state, notification, expected) => {
    expect(quietSound(state, notification)).toBe(expected);
  });

  it('follows the mode of the shelf', () => {
    const modes = { now: 'as_day', visit: 'report', dispatcher: 'silent' } as const;
    expect(quietSound({ ...quiet, modes }, failed)).toBe('day');
    expect(
      quietSound({ ...quiet, modes }, { ...failed, kind: 'print_finished', shelf: 'visit' }),
    ).toBe('report');
    // Danger the person lets ring still rings from a shelf that waits for the report.
    expect(quietSound({ ...quiet, modes: { ...modes, now: 'report' } }, hot)).toBe('ring');
  });

  it('reads stored modes with a default for what is missing or wrong', () => {
    expect(quietModesOf({ visit: 'report', now: 'loud' })).toEqual({
      now: 'silent',
      visit: 'report',
      dispatcher: 'silent',
    });
    expect(quietModesOf(null)).toEqual(DEFAULT_QUIET_MODES);
  });
});

describe('reportMoments', () => {
  it('has the evening report at 23:00 and the morning one at 08:00 across midnight', () => {
    const moments = reportMoments(
      NIGHTS,
      ZONE,
      new Date('2026-06-10T12:00:00Z'),
      new Date('2026-06-11T12:00:00Z'),
    );
    expect(moments.map((m) => [m.kind, m.at.toISOString()])).toEqual([
      ['evening', '2026-06-10T21:00:00.000Z'],
      ['morning', '2026-06-11T06:00:00.000Z'],
    ]);
  });

  // Review focus 4: summer time ends at 03:00 on 25 October 2026 in this zone.
  it('sends the morning report once, at 08:00 local, on the night summer time ends', () => {
    const moments = reportMoments(
      NIGHTS,
      ZONE,
      new Date('2026-10-24T12:00:00Z'),
      new Date('2026-10-25T12:00:00Z'),
    );
    expect(moments.map((m) => [m.kind, m.at.toISOString()])).toEqual([
      ['evening', '2026-10-24T21:00:00.000Z'],
      ['morning', '2026-10-25T07:00:00.000Z'],
    ]);
  });

  it('keeps 08:00 local on the night summer time begins', () => {
    const morning = reportMoments(
      NIGHTS,
      ZONE,
      new Date('2026-03-28T12:00:00Z'),
      new Date('2026-03-29T12:00:00Z'),
      ['morning'],
    );
    expect(morning.map((m) => m.at.toISOString())).toEqual(['2026-03-29T06:00:00.000Z']);
  });

  it('has none without a week of windows', () => {
    expect(
      reportMoments([], ZONE, new Date('2026-06-10T00:00:00Z'), new Date('2026-06-12T00:00:00Z')),
    ).toEqual([]);
  });
});

describe('quietFromStaffed', () => {
  it('is quiet from the end of a staffed day until the next one starts', () => {
    const staffed = [1, 2, 3, 4, 5].map((day) => ({
      day: day as QuietWindow['day'],
      from: '09:00',
      to: '18:00',
    }));
    expect(quietFromStaffed(staffed)).toEqual([
      { day: 1, from: '18:00', to: '09:00' },
      { day: 2, from: '18:00', to: '09:00' },
      { day: 3, from: '18:00', to: '09:00' },
      { day: 4, from: '18:00', to: '09:00' },
      { day: 5, from: '18:00', to: '09:00' },
    ]);
  });

  it('takes the latest end and the next morning’s earliest start', () => {
    expect(
      quietFromStaffed([
        { day: 1, from: '08:00', to: '12:00' },
        { day: 1, from: '14:00', to: '20:30' },
        { day: 2, from: '07:30', to: '16:00' },
      ]),
    ).toEqual([
      { day: 1, from: '20:30', to: '07:30' },
      { day: 2, from: '16:00', to: '07:30' },
    ]);
  });

  it('leaves no window after a stretch that runs into the next morning', () => {
    expect(
      quietFromStaffed([
        { day: 1, from: '08:00', to: '08:00' },
        { day: 2, from: '08:00', to: '18:00' },
      ]),
    ).toEqual([{ day: 2, from: '18:00', to: '08:00' }]);
  });
});

const printer = (name: string, extra: Partial<ReportPrinter> = {}): ReportPrinter => ({
  id: name,
  name,
  state: 'idle',
  locationId: 'cattery',
  needsCheck: false,
  endsAt: null,
  ...extra,
});

describe('eveningReport', () => {
  it('splits the prints by the morning and lists the free printers', () => {
    const morningAt = new Date('2026-06-11T05:00:00Z');
    const report = eveningReport(
      [
        printer('Whiskers-2', { state: 'printing', endsAt: new Date('2026-06-11T09:00:00Z') }),
        printer('Mittens-1', { state: 'printing', endsAt: new Date('2026-06-11T01:10:00Z') }),
        printer('Tom-3'),
        printer('Tom-4', { needsCheck: true }),
        printer('Felix-5', { state: 'awaiting_clear' }),
      ],
      morningAt,
    );
    expect(report).toEqual({
      kind: 'evening',
      morningAt,
      through: [{ name: 'Whiskers-2', endsAt: new Date('2026-06-11T09:00:00Z') }],
      beforeMorning: [{ name: 'Mittens-1', endsAt: new Date('2026-06-11T01:10:00Z') }],
      free: ['Tom-3'],
    });
  });
});

describe('morningReport', () => {
  const stretch = { from: new Date('2026-06-10T20:00:00Z'), to: new Date('2026-06-11T05:00:00Z') };
  const note = (kind: string, at: string, extra: Partial<ReportNotification> = {}) => ({
    kind,
    printerId: 'Whiskers-37',
    printerName: 'Whiskers-37',
    reason: null,
    detail: null,
    shelf: 'now',
    createdAt: new Date(at),
    ...extra,
  });

  it('counts the night and keeps what the shelves put into the report', () => {
    const report = morningReport({
      stretch,
      notifications: [
        note('print_finished', '2026-06-10T22:00:00Z', { shelf: 'visit' }),
        note('print_finished', '2026-06-11T02:00:00Z', { shelf: 'visit' }),
        note('print_failed', '2026-06-11T03:00:00Z', { detail: 'detached from the bed' }),
        note('printer_offline', '2026-06-11T04:00:00Z', { shelf: 'dispatcher' }),
        // Before the stretch: not the night's.
        note('print_finished', '2026-06-10T19:00:00Z', { shelf: 'visit' }),
      ],
      printers: [printer('Tom-1', { state: 'awaiting_clear' }), printer('Tom-2')],
      firstVisitAt: new Date('2026-06-11T06:30:00Z'),
      modes: { now: 'silent', visit: 'report', dispatcher: 'report' },
      dangerRings: true,
    });
    expect(report.finished).toBe(2);
    expect(report.failed).toEqual([
      { name: 'Whiskers-37', reason: null, detail: 'detached from the bed' },
    ]);
    expect(report.waitingToClear).toBe(1);
    expect(report.held.map((n) => n.kind)).toEqual(['printer_offline']);
  });
});
