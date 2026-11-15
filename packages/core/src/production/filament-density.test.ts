import { describe, expect, it } from 'vitest';
import {
  type ArchivedSpool,
  type DensityCorrection,
  filamentDensityHistory,
  printerDensities,
} from './filament-density.ts';

const at = (iso: string) => new Date(iso);

/** A used-up spool of Cat PLA Black: 1000 g on it, `usedG` recorded by Spoolman. */
const spool = (id: string, usedG: number, extra: Partial<ArchivedSpool> = {}): ArchivedSpool => ({
  id,
  filamentId: '1',
  initialG: 1000,
  usedG,
  firstUsedAt: at('2026-10-01T08:00:00Z'),
  lastUsedAt: at('2026-10-10T08:00:00Z'),
  ...extra,
});

describe('filamentDensityHistory', () => {
  it('takes the density each spool really had: initial weight × density at use ÷ used weight', () => {
    // Spoolman counted 950 g at 1.24 for a 1000 g spool: the filament is denser than it says.
    const history = filamentDensityHistory(1.24, [spool('a', 950), spool('b', 950)], []);
    expect(history).toEqual({ density: 1.305, spools: 2, discarded: 0, correctable: true });
  });

  it('combines the spools by their median, so one spool archived early pulls nothing', () => {
    const history = filamentDensityHistory(
      1.24,
      [spool('a', 950), spool('b', 955), spool('c', 900)],
      [],
    );
    // 1.305, 1.298 and 1.378: a mean would say 1.327.
    expect(history.density).toBe(1.305);
    expect(history.spools).toBe(3);
  });

  it('leaves out a spool more than 15 % away from the current density', () => {
    // 500 g used of 1000 g means 2.48: the spool was archived half full.
    const history = filamentDensityHistory(
      1.24,
      [spool('a', 950), spool('b', 950), spool('c', 500)],
      [],
    );
    expect(history).toEqual({ density: 1.305, spools: 2, discarded: 1, correctable: true });
  });

  it('keeps a spool exactly 15 % away', () => {
    // 1000 × 1.25 ÷ 869.565… = 1.4375, 15 % above 1.25.
    const history = filamentDensityHistory(1.25, [spool('a', 1000 / 1.15)], []);
    expect(history.spools).toBe(1);
  });

  it('offers no correction from one spool', () => {
    const history = filamentDensityHistory(1.24, [spool('a', 950)], []);
    expect(history).toEqual({ density: 1.305, spools: 1, discarded: 0, correctable: false });
  });

  it('offers no correction under 2 % apart, and one at 2 %', () => {
    const near = filamentDensityHistory(1.25, [spool('a', 985), spool('b', 985)], []);
    expect(near.density).toBe(1.269);
    expect(near.correctable).toBe(false);
    const two = filamentDensityHistory(
      1.25,
      [spool('a', 1000 / 1.02), spool('b', 1000 / 1.02)],
      [],
    );
    expect(two.density).toBe(1.275);
    expect(two.correctable).toBe(true);
  });

  it('has no density without spools, and leaves out a spool with no weight or no use', () => {
    const history = filamentDensityHistory(
      1.24,
      [spool('a', 0), spool('b', 950, { initialG: null })],
      [],
    );
    expect(history).toEqual({ density: null, spools: 0, discarded: 2, correctable: false });
  });

  it('has no density for a filament without one in Spoolman', () => {
    const history = filamentDensityHistory(null, [spool('a', 950), spool('b', 950)], []);
    expect(history).toEqual({ density: null, spools: 0, discarded: 2, correctable: false });
  });

  describe('after the farm corrected the density', () => {
    const corrected: DensityCorrection = {
      filamentId: '1',
      fromDensity: 1.24,
      toDensity: 1.305,
      at: at('2026-11-01T08:00:00Z'),
    };

    it('reads spools used before it at the old density, so the history stays put', () => {
      const history = filamentDensityHistory(
        1.305,
        [spool('a', 950), spool('b', 950)],
        [corrected],
      );
      expect(history).toEqual({ density: 1.305, spools: 2, discarded: 0, correctable: false });
    });

    it('reads spools used after it at the new density', () => {
      const later = {
        firstUsedAt: at('2026-11-02T08:00:00Z'),
        lastUsedAt: at('2026-11-09T08:00:00Z'),
      };
      // 1000 g recorded at 1.305 for a 1000 g spool: right this time.
      const history = filamentDensityHistory(
        1.305,
        [spool('a', 1000, later), spool('b', 1000, later)],
        [corrected],
      );
      expect(history).toEqual({ density: 1.305, spools: 2, discarded: 0, correctable: false });
    });

    it('leaves out a spool in use while it changed, or one without dates', () => {
      const across = {
        firstUsedAt: at('2026-10-30T08:00:00Z'),
        lastUsedAt: at('2026-11-03T08:00:00Z'),
      };
      const history = filamentDensityHistory(
        1.305,
        [spool('a', 975, across), spool('b', 950, { lastUsedAt: null })],
        [corrected],
      );
      expect(history).toEqual({ density: null, spools: 0, discarded: 2, correctable: false });
    });

    it('ignores corrections of other filaments', () => {
      const history = filamentDensityHistory(
        1.24,
        [spool('a', 950), spool('b', 950)],
        [{ ...corrected, filamentId: '2', at: at('2026-10-05T08:00:00Z') }],
      );
      expect(history.density).toBe(1.305);
      expect(history.spools).toBe(2);
    });
  });
});

describe('printerDensities', () => {
  // 1000 g counted as 976 g at 1.24 gives 1.270 on Whiskers; 1000 g counted as 1000 g gives 1.24 on Tom.
  const printersOf = (stood: Record<string, string[]>) => (spoolId: string) => stood[spoolId] ?? [];

  it('takes the median of the spools that stood on one printer only, from two spools on', () => {
    const densities = printerDensities(
      1.24,
      [spool('a', 976), spool('b', 977), spool('c', 975), spool('d', 1000), spool('e', 1000)],
      [],
      printersOf({
        a: ['whiskers'],
        b: ['whiskers'],
        c: ['whiskers'],
        d: ['tom'],
        e: ['tom'],
      }),
    );
    expect(densities).toEqual([
      { printerId: 'tom', density: 1.24, spools: 2 },
      { printerId: 'whiskers', density: 1.27, spools: 3 },
    ]);
  });

  it('leaves out a printer with one spool, a spool of two printers and one the history does not know', () => {
    const densities = printerDensities(
      1.24,
      [spool('a', 976), spool('b', 977), spool('c', 975), spool('d', 1000)],
      [],
      printersOf({ a: ['whiskers'], b: ['whiskers', 'tom'], d: ['tom'] }),
    );
    expect(densities).toEqual([]);
  });

  it('applies the rules of the filament: a spool too far off or without use is left out', () => {
    const densities = printerDensities(
      1.24,
      [spool('a', 976), spool('b', 500), spool('c', 0), spool('d', 977)],
      [],
      printersOf({ a: ['whiskers'], b: ['whiskers'], c: ['whiskers'], d: ['whiskers'] }),
    );
    expect(densities).toEqual([{ printerId: 'whiskers', density: 1.27, spools: 2 }]);
  });

  it('reads each spool at the density it was counted at, after the farm corrected it', () => {
    const correction: DensityCorrection = {
      filamentId: '1',
      fromDensity: 1.24,
      toDensity: 1.25,
      at: at('2026-09-01T00:00:00Z'),
    };
    // Counted at 1.25: 1000 × 1.25 ÷ 984 = 1.270.
    const densities = printerDensities(
      1.25,
      [spool('a', 984), spool('b', 984)],
      [correction],
      printersOf({ a: ['whiskers'], b: ['whiskers'] }),
    );
    expect(densities).toEqual([{ printerId: 'whiskers', density: 1.27, spools: 2 }]);
  });

  it('gives nothing without a density in Spoolman', () => {
    expect(
      printerDensities(
        null,
        [spool('a', 976), spool('b', 976)],
        [],
        printersOf({ a: ['whiskers'], b: ['whiskers'] }),
      ),
    ).toEqual([]);
  });
});
