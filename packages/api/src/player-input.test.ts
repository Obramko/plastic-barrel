import { describe, expect, it } from 'vitest';
import { decideSpool } from './player-input.ts';

describe('the spool a decision names (rethink spec 7.5)', () => {
  const names = new Map([['filament-7', 'white']]);

  it('a Spoolman spool takes the farm’s name for its filament’s colour', () => {
    expect(
      decideSpool(
        { source: 'spoolman', filamentId: 'filament-7', colour: 'ffffff', material: 'PLA' },
        names,
      ),
    ).toEqual({ material: 'PLA', colour: 'white' });
  });

  it('a hand-entered filament keeps the words a person typed; a colour without a name stays out', () => {
    expect(
      decideSpool(
        { source: 'manual', filamentId: null, colour: 'ginger', material: 'PETG' },
        names,
      ),
    ).toEqual({ material: 'PETG', colour: 'ginger' });
    expect(
      decideSpool(
        { source: 'spoolman', filamentId: 'filament-9', colour: '1a1a1a', material: 'PLA' },
        names,
      ),
    ).toEqual({ material: 'PLA', colour: null });
    expect(decideSpool(null, names)).toBeNull();
  });
});
