import { describe, expect, it } from 'vitest';
import type { BedMeasurementKind } from './bed-level.ts';
import { type BedWarningAction, bedWarningMessage, stepBedWarning } from './bed-warning.ts';

const LIMIT = 0.5;
const over = (kind: BedMeasurementKind) => ({ kind, deviationMm: 0.67, limitMm: LIMIT });
const within = (kind: BedMeasurementKind) => ({ kind, deviationMm: 0.3, limitMm: LIMIT });

describe('stepBedWarning', () => {
  type Row = [string, BedMeasurementKind | null, BedMeasurementKind, boolean, BedWarningAction];
  // [name, origin of the open warning, measurement kind, over the limit, expected action]
  const table: Row[] = [
    ['no warning, quick over', null, 'quick', true, 'open'],
    ['no warning, quick within', null, 'quick', false, 'none'],
    ['no warning, controlled over', null, 'controlled', true, 'open'],
    ['no warning, controlled within', null, 'controlled', false, 'none'],
    ['quick warning, quick within', 'quick', 'quick', false, 'close'],
    ['quick warning, controlled within', 'quick', 'controlled', false, 'close'],
    ['quick warning, controlled over', 'quick', 'controlled', true, 'upgrade'],
    ['quick warning, quick over', 'quick', 'quick', true, 'none'],
    ['controlled warning, controlled within', 'controlled', 'controlled', false, 'close'],
    ['controlled warning, quick within', 'controlled', 'quick', false, 'none'],
    ['controlled warning, controlled over', 'controlled', 'controlled', true, 'none'],
    ['controlled warning, quick over', 'controlled', 'quick', true, 'none'],
  ];

  it.each(table)('%s', (_name, origin, kind, isOver, expected) => {
    const open = origin === null ? null : { origin };
    const measurement = isOver ? over(kind) : within(kind);
    expect(stepBedWarning(open, measurement)).toBe(expected);
  });

  it('treats a deviation exactly at the limit as within it', () => {
    const atLimit = { kind: 'controlled', deviationMm: 0.5, limitMm: 0.5 } as const;
    expect(stepBedWarning(null, atLimit)).toBe('none');
    expect(stepBedWarning({ origin: 'controlled' }, atLimit)).toBe('close');
  });

  it('judges each measurement against its own limit', () => {
    // A quick mesh has twice the limit: 0.8 mm is within 1 mm but a controlled one would be over 0.5 mm.
    expect(stepBedWarning(null, { kind: 'quick', deviationMm: 0.8, limitMm: 1 })).toBe('none');
    expect(stepBedWarning(null, { kind: 'controlled', deviationMm: 0.8, limitMm: 0.5 })).toBe(
      'open',
    );
    expect(
      stepBedWarning({ origin: 'quick' }, { kind: 'quick', deviationMm: 0.8, limitMm: 1 }),
    ).toBe('close');
  });
});

describe('bedWarningMessage', () => {
  it('writes the deviation with two decimals and the limit without trailing zeros', () => {
    expect(bedWarningMessage(0.67, 0.5)).toBe('0.67 mm over 0.5 mm');
    expect(bedWarningMessage(1.2, 1)).toBe('1.20 mm over 1 mm');
    expect(bedWarningMessage(0.504, 0.5)).toBe('0.50 mm over 0.5 mm');
    expect(bedWarningMessage(2.1, 1.25)).toBe('2.10 mm over 1.25 mm');
  });
});
