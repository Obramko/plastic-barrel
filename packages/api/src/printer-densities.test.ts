import type { ArchivedSpool, SpoolmanFilament } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import { PrinterDensities } from './printer-densities.ts';

const pla = { id: '7', name: 'Cat PLA Pink', density: 1.24 } as SpoolmanFilament;

/** A used-up spool of pink PLA: 1000 g, 976 g counted at 1.24, so 1.270 on its printer. */
const usedUp = (id: string): ArchivedSpool => ({
  id,
  filamentId: '7',
  initialG: 1000,
  usedG: 976,
  firstUsedAt: new Date('2026-10-01T08:00:00Z'),
  lastUsedAt: new Date('2026-10-10T08:00:00Z'),
});

function densities(stood: Record<string, string[]>) {
  return new PrinterDensities({
    spoolman: {
      filaments: async () => [pla],
      archivedSpools: async () => [usedUp('1'), usedUp('2')],
    },
    corrections: { list: async () => [] },
    history: { printersBySpool: async () => new Map(Object.entries(stood)) },
  });
}

describe('PrinterDensities.forSpool', () => {
  const stood = {
    '1': ['whiskers'],
    '2': ['whiskers'],
    '40': ['whiskers'],
    '41': ['tom', 'whiskers'],
  };

  it('gives the density on the printer for a spool that stood there alone or nowhere yet', async () => {
    const farm = densities(stood);
    expect(await farm.forSpool('whiskers', { id: '40', filamentId: '7' })).toBe(1.27);
    expect(await farm.forSpool('whiskers', { id: '99', filamentId: '7' })).toBe(1.27);
  });

  it('gives none for a spool that stood on another printer too, or a printer without a density', async () => {
    const farm = densities(stood);
    expect(await farm.forSpool('whiskers', { id: '41', filamentId: '7' })).toBeNull();
    expect(await farm.forSpool('tom', { id: '99', filamentId: '7' })).toBeNull();
    expect(await farm.forSpool('whiskers', { id: '99', filamentId: '8' })).toBeNull();
  });
});

describe('PrinterDensities', () => {
  it('tells densities that were not read from a filament that has none', async () => {
    const unread = new PrinterDensities({
      spoolman: { filaments: async () => [pla], archivedSpools: async () => null },
      corrections: { list: async () => [] },
      history: { printersBySpool: async () => new Map() },
    });
    expect(await unread.densityOf()).toBeNull();
    expect((await densities({}).densityOf())?.('whiskers', '7')).toBeNull();
    expect((await unread.on())('whiskers', '7')).toBe(1.24);
  });

  it('counts on a printer with its own density, else with Spoolman’s', async () => {
    const on = await densities({ '1': ['whiskers'], '2': ['whiskers'] }).on();
    expect(on('whiskers', '7')).toBe(1.27);
    expect(on('tom', '7')).toBe(1.24);
    expect(on('whiskers', '8')).toBeNull();
    expect(on('whiskers', null)).toBeNull();
  });
});
