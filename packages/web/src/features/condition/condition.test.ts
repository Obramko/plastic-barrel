import { describe, expect, it } from 'vitest';
import { printer } from '../../test/fixtures.ts';
import {
  type ConditionRow,
  columnsFrom,
  columnsText,
  failedShare,
  needsAttention,
  rejectShare,
  sortRows,
  worstFirst,
} from './condition.ts';

const none = {
  printerId: '',
  ended: 0,
  failed: 0,
  parts: 0,
  rejected: 0,
  prints: 0,
  printedS: 0,
  filamentMm: 0,
  lastCheckedAt: null,
  configChangedAt: null,
  time: { periodS: 0, printingS: 0, waitingS: 0, unavailableS: 0, idleS: 0 },
  bed: { measureS: null, firstMm: null, lastMm: null },
};

function row(name: string, view: Partial<ConditionRow['printer']> = {}, stats = {}): ConditionRow {
  return { printer: printer({ name, ...view }), stats: { ...none, ...stats }, profile: null };
}

const calm = row('Luna');
const failing = row('Ginger', { needsCheck: { reason: 'print_failed' } });
const rejecting = row('Tiger', {}, { parts: 100, rejected: 7 });
const broken = row('Smokey', { mode: 'out_of_service' });
const warned = row('Mittens', {
  warnings: [
    {
      condition: 'software_warning',
      subject: null,
      severity: 'warning',
      message: 'purr',
      value: null,
      raisedAt: '2026-11-14T10:00:00Z',
    },
  ] as ConditionRow['printer']['warnings'],
});

describe('printer condition', () => {
  it('counts rejects and failed runs as shares, and nothing without a run', () => {
    expect(rejectShare(rejecting.stats)).toBeCloseTo(0.07);
    expect(rejectShare(calm.stats)).toBeNull();
    expect(failedShare({ ...none, ended: 20, failed: 3 })).toBeCloseTo(0.15);
    expect(failedShare(none)).toBeNull();
  });

  it('says who needs attention: a check, out of service, a warning, a bed over its limit, many rejects', () => {
    expect(needsAttention(calm)).toBe(false);
    for (const one of [failing, rejecting, broken, warned])
      expect(needsAttention(one), one.printer.name).toBe(true);
  });

  it('puts the worst first: a check, then out of service, then warnings, then the numbers', () => {
    const order = [calm, rejecting, warned, broken, failing]
      .toSorted(worstFirst)
      .map((one) => one.printer.name);
    expect(order).toEqual(['Ginger', 'Smokey', 'Mittens', 'Tiger', 'Luna']);
  });

  it('sorts by a column either way, then by name', () => {
    const rows = [calm, rejecting, failing];
    const byRejects = (one: ConditionRow) => rejectShare(one.stats) ?? -1;
    expect(sortRows(rows, byRejects, 'desc').map((one) => one.printer.name)).toEqual([
      'Tiger',
      'Ginger',
      'Luna',
    ]);
    expect(sortRows(rows, byRejects, 'asc').map((one) => one.printer.name)).toEqual([
      'Ginger',
      'Luna',
      'Tiger',
    ]);
  });

  it('reads the chosen columns and writes them back in the table’s order', () => {
    expect(columnsFrom('state,rejects,bed')).toEqual(['state', 'rejects', 'bed']);
    expect(columnsFrom('state,whiskers')).toEqual(['state']);
    expect(columnsText(['rejects', 'state', 'bed'])).toBe('state,bed,rejects');
  });
});
