import type { PrinterView } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import { SpoolHistoryFill } from './spool-history-fill.ts';

function setup(warnings: Array<{ condition: string }> = []) {
  const filled: Array<{ printerId: string; filaments: Array<string | null> }> = [];
  const fill = new SpoolHistoryFill({
    farm: { views: () => [{ id: 'tom', warnings } as unknown as PrinterView] },
    spoolHistory: {
      fillFromHistory: async (printerId, filamentOf) => {
        filled.push({ printerId, filaments: ['41', '52', '60'].map(filamentOf) });
        return 1;
      },
    },
    spoolman: {
      spools: async () => [{ id: '52', filamentId: '5' }],
      archivedSpools: async () => [{ id: '41', filamentId: '3' }],
    },
    onHookError: () => {},
  });
  return { fill, filled };
}

describe('SpoolHistoryFill', () => {
  it('names filaments from the farm’s Spoolman, archived spools included', async () => {
    const { fill, filled } = setup();
    await fill.fillAll();
    expect(filled).toEqual([{ printerId: 'tom', filaments: ['3', '5', null] }]);
  });

  it('builds nothing for a printer that uses another Spoolman', async () => {
    const { fill, filled } = setup([{ condition: 'spoolman_mismatch' }]);
    await fill.fill('tom');
    expect(filled).toEqual([]);
  });
});
