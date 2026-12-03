import { describe, expect, it } from 'vitest';
import { REPAIR_NOTE_MAX, REPAIR_REASONS, repairDetails } from './repair.ts';

describe('repairDetails', () => {
  it('keeps the reasons in list order, once each, and the note when other is ticked', () => {
    expect(repairDetails(['other', 'clogged_nozzle', 'other'], '  cracked fan duct  ')).toEqual({
      reasons: ['clogged_nozzle', 'other'],
      note: 'cracked fan duct',
    });
  });

  it('drops a note when other is not ticked, and an empty one', () => {
    expect(repairDetails(['adhesion'], 'bed was dusty')).toEqual({
      reasons: ['adhesion'],
      note: null,
    });
    expect(repairDetails(['other'], '   ')).toEqual({ reasons: ['other'], note: null });
  });

  it('takes no reasons at all', () => {
    expect(repairDetails([], undefined)).toEqual({ reasons: [], note: null });
  });

  it('refuses a key that is not in the list and a note that is too long', () => {
    expect(() => repairDetails(['hairball'], undefined)).toThrow(/hairball/);
    expect(() => repairDetails(['other'], 'x'.repeat(REPAIR_NOTE_MAX + 1))).toThrow(/note/);
  });

  it('lists the reasons in the order the spec gives', () => {
    expect(REPAIR_REASONS).toEqual([
      'clogged_nozzle',
      'adhesion',
      'extruder',
      'mechanical',
      'heating',
      'sensor_or_probe',
      'other',
    ]);
  });
});
