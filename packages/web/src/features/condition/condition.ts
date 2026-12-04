import { CONDITION_COLUMNS, type ConditionColumn, type SortDirection } from '@plastic-barrel/core';
import type { PrinterProfile, PrinterView } from '../../app/api.ts';
import type { PrinterStats } from './queries.ts';

/** One printer as the condition table sees it: its live view, what it did, and its model's setup. */
export interface ConditionRow {
  printer: PrinterView;
  stats: PrinterStats;
  profile: PrinterProfile | null;
}

/** A share of rejected parts from here on is marked in the table and counts as needing attention. */
export const REJECT_SHARE_MARK = 0.05;
/** A share of failed runs from here on is marked. */
export const FAILED_SHARE_MARK = 0.1;

/** Rejected parts over parts made in the period; null when nothing was made. */
export function rejectShare(stats: PrinterStats): number | null {
  return stats.parts === 0 ? null : stats.rejected / stats.parts;
}

/** Failed runs over runs that ended in the period; null when none ended. */
export function failedShare(stats: PrinterStats): number | null {
  return stats.ended === 0 ? null : stats.failed / stats.ended;
}

/**
 * The share of the period the printer could have printed and did not, its waits for a person
 * included; null when no time was counted.
 */
export function idleShare(stats: PrinterStats): number | null {
  const { periodS, waitingS, idleS } = stats.time;
  return periodS === 0 ? null : (waitingS + idleS) / periodS;
}

/** The newest bed value: the controlled measurement, else the quick mesh. */
export function latestBed(printer: PrinterView) {
  return printer.bedLevel.latest.controlled ?? printer.bedLevel.latest.quick;
}

export function bedOverLimit(printer: PrinterView): boolean {
  const bed = latestBed(printer);
  return bed !== null && bed.deviationMm > bed.limitMm;
}

/**
 * How badly a printer needs a person, for "worst first": a check outweighs everything, then out of
 * service, then each open warning, then a bed over its limit, then the shares of rejects and failures.
 */
export function concern({ printer, stats }: ConditionRow): number {
  let score = 0;
  if (printer.needsCheck !== null) score += 1000;
  if (printer.mode === 'out_of_service') score += 500;
  score += printer.warnings.length * 100;
  if (bedOverLimit(printer)) score += 50;
  score += (rejectShare(stats) ?? 0) * 100 + (failedShare(stats) ?? 0) * 100;
  return score;
}

/** Whether a printer belongs under "Need attention". */
export function needsAttention(row: ConditionRow): boolean {
  const { printer, stats } = row;
  return (
    printer.needsCheck !== null ||
    printer.mode === 'out_of_service' ||
    printer.warnings.length > 0 ||
    bedOverLimit(printer) ||
    (rejectShare(stats) ?? 0) >= REJECT_SHARE_MARK ||
    (failedShare(stats) ?? 0) >= FAILED_SHARE_MARK
  );
}

const byName = (a: ConditionRow, b: ConditionRow) => a.printer.name.localeCompare(b.printer.name);

/** The worst first, then by name. */
export function worstFirst(a: ConditionRow, b: ConditionRow): number {
  return concern(b) - concern(a) || byName(a, b);
}

/** Rows by a column's value either way, ties by name. */
export function sortRows(
  rows: ConditionRow[],
  value: (row: ConditionRow) => number | string,
  direction: SortDirection,
): ConditionRow[] {
  return rows.toSorted((a, b) => {
    const x = value(a);
    const y = value(b);
    const order = x < y ? -1 : x > y ? 1 : 0;
    return (direction === 'asc' ? order : -order) || byName(a, b);
  });
}

/** The chosen columns from the setting, known ones only, `state` always. */
export function columnsFrom(setting: string): ConditionColumn[] {
  const chosen = setting
    .split(',')
    .filter((column): column is ConditionColumn =>
      (CONDITION_COLUMNS as readonly string[]).includes(column),
    );
  return chosen.includes('state') ? chosen : ['state', ...chosen];
}

/** The setting for a set of columns, in the table's own order. */
export function columnsText(columns: readonly ConditionColumn[]): string {
  return CONDITION_COLUMNS.filter((column) => columns.includes(column)).join(',');
}
