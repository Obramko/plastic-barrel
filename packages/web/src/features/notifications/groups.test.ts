import { describe, expect, it } from 'vitest';
import { notification } from '../../test/fixtures.ts';
import { groupByDay, groupRepeats } from './groups.ts';

const MITTENS = '00000000-0000-4000-8000-000000000001';
const LUNA = '00000000-0000-4000-8000-000000000002';

function at(id: string, createdAt: string, overrides: Parameters<typeof notification>[0] = {}) {
  return notification({ id, createdAt, ...overrides });
}

/** The day in UTC, as the app's zone-aware helper gives it. */
const utcDay = (date: Date) => date.toISOString().slice(0, 10);

describe('groupByDay', () => {
  it('collapses repeats of one kind for one printer within a day, newest first', () => {
    const days = groupByDay(
      [
        at('n5', '2026-10-26T12:25:00Z', { kind: 'print_failed', printerId: MITTENS }),
        at('n4', '2026-10-26T12:24:00Z', { kind: 'print_failed', printerId: LUNA }),
        at('n3', '2026-10-26T12:21:00Z', { kind: 'print_finished', printerId: MITTENS }),
        at('n2', '2026-10-26T12:20:00Z', { kind: 'print_failed', printerId: MITTENS }),
        at('n1', '2026-10-25T23:59:00Z', { kind: 'print_failed', printerId: MITTENS }),
      ],
      utcDay,
    );
    expect(
      days.map((day) => ({
        day: day.day,
        rows: day.rows.map((row) => [row.latest.id, row.ids]),
      })),
    ).toEqual([
      {
        day: '2026-10-26',
        rows: [
          ['n5', ['n5', 'n2']],
          ['n4', ['n4']],
          ['n3', ['n3']],
        ],
      },
      { day: '2026-10-25', rows: [['n1', ['n1']]] },
    ]);
  });

  it('marks a collapsed row new while any of its notifications is unread', () => {
    const [day] = groupByDay(
      [
        at('n2', '2026-10-26T12:25:00Z', { readAt: '2026-10-26T12:30:00Z' }),
        at('n1', '2026-10-26T12:20:00Z'),
      ],
      utcDay,
    );
    expect(day?.rows.map((row) => [row.count, row.unread])).toEqual([[2, true]]);
  });

  it('keeps checks for different reasons on separate lines', () => {
    const [day] = groupByDay(
      [
        at('n3', '2026-10-26T12:25:00Z', { kind: 'needs_check', reason: 'emergency_stop' }),
        at('n2', '2026-10-26T12:21:00Z', { kind: 'needs_check', reason: 'first_connection' }),
        at('n1', '2026-10-26T12:20:00Z', { kind: 'needs_check', reason: 'emergency_stop' }),
      ],
      utcDay,
    );
    expect(day?.rows.map((row) => row.ids)).toEqual([['n3', 'n1'], ['n2']]);
  });

  it('keeps a closed notification apart from an open one of the same printer, kind and reason', () => {
    const closed = { closedAt: '2026-10-26T12:30:00Z', closedReason: 'plate_cleared' } as const;
    const [day] = groupByDay(
      [
        at('n3', '2026-10-26T12:25:00Z', { kind: 'print_finished', printerId: MITTENS }),
        at('n2', '2026-10-26T12:21:00Z', { kind: 'print_finished', printerId: MITTENS, ...closed }),
        at('n1', '2026-10-26T12:20:00Z', { kind: 'print_finished', printerId: MITTENS, ...closed }),
      ],
      utcDay,
    );
    expect(day?.rows.map((row) => row.ids)).toEqual([['n3'], ['n2', 'n1']]);
  });

  it('keeps closed notifications with different closing reasons apart', () => {
    const [day] = groupByDay(
      [
        at('n2', '2026-10-26T12:25:00Z', {
          printerId: MITTENS,
          closedAt: '2026-10-26T12:30:00Z',
          closedReason: 'plate_cleared',
        }),
        at('n1', '2026-10-26T12:20:00Z', {
          printerId: MITTENS,
          closedAt: '2026-10-26T12:31:00Z',
          closedReason: 'print_started',
        }),
      ],
      utcDay,
    );
    expect(day?.rows).toHaveLength(2);
  });

  it('keeps notifications of deleted printers apart by name', () => {
    const [day] = groupByDay(
      [
        at('n2', '2026-10-26T12:25:00Z', { printerId: null, printerName: 'Tiger' }),
        at('n1', '2026-10-26T12:20:00Z', { printerId: null, printerName: 'Socks' }),
      ],
      utcDay,
    );
    expect(day?.rows).toHaveLength(2);
  });
});

describe('groupRepeats', () => {
  it('collapses repeats across days, newest first, and keeps reasons apart', () => {
    const rows = groupRepeats([
      at('n4', '2026-10-26T12:25:00Z', { kind: 'print_failed', printerId: MITTENS }),
      at('n3', '2026-10-26T12:21:00Z', { kind: 'needs_check', reason: 'emergency_stop' }),
      at('n2', '2026-10-20T08:00:00Z', { kind: 'needs_check', reason: 'first_connection' }),
      at('n1', '2026-10-19T08:00:00Z', { kind: 'print_failed', printerId: MITTENS }),
    ]);
    expect(rows.map((row) => [row.latest.id, row.ids])).toEqual([
      ['n4', ['n4', 'n1']],
      ['n3', ['n3']],
      ['n2', ['n2']],
    ]);
  });
});
