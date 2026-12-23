import type { ArchivedSpool } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import { PrinterDensities } from './printer-densities.ts';
import { spoolFarm } from './test-spool-farm.ts';
import { countedArchive } from './weighed-directory.ts';

const WHISKERS = 1.256 / 1.213;
const TOM = 1.219 / 1.213;

describe('SpoolWeights', () => {
  it('corrects a spool that stood on one printer before the farm kept its weight', async () => {
    const farm = spoolFarm();
    farm.add('57', { usedG: 2882 });
    farm.stands('57', 'whiskers');
    const left = await farm.left('57');
    expect(left.remainingG).toBeCloseTo(3000 - 2882 * WHISKERS, 3);
    expect(left).toMatchObject({
      spoolmanG: 118,
      usedG: 2882,
      correction: { printerId: 'whiskers', printerName: 'Whiskers', share: 0.0354 },
    });
    expect(farm.state.errors).toEqual([]);
  });

  it('corrects only what is used after a spool is loaded when its past is not known', async () => {
    const farm = spoolFarm();
    farm.add('57', { usedG: 1500 });
    farm.stoodOn('57', 'tom');
    farm.stoodOn('57', 'luna');
    await farm.look();
    await farm.load('whiskers', '57');
    await farm.print('whiskers', 400);
    expect((await farm.left('57')).remainingG).toBeCloseTo(1500 - 400 * WHISKERS, 3);
  });

  it('follows a spool from Whiskers over the shelf to Tom', async () => {
    const farm = spoolFarm();
    farm.add('57');
    await farm.look();
    await farm.load('whiskers', '57');
    await farm.print('whiskers', 1000);
    await farm.load('whiskers', null);
    await farm.look();
    await farm.load('tom', '57');
    await farm.print('tom', 1000);
    const left = await farm.left('57');
    expect(left.remainingG).toBeCloseTo(3000 - 1000 * WHISKERS - 1000 * TOM, 3);
    expect(left.correction).toEqual({ printerId: null, printerName: null, share: null });
  });

  it('counts the last grams Spoolman hears of after the spool left as the printer’s', async () => {
    const farm = spoolFarm();
    farm.add('57');
    await farm.look();
    await farm.load('whiskers', '57');
    await farm.print('whiskers', 1000);
    await farm.load('whiskers', null);
    farm.use('57', 12);
    await farm.look();
    expect((await farm.left('57')).remainingG).toBeCloseTo(3000 - 1012 * WHISKERS, 3);
  });

  it('starts from the weight last seen when Spoolman is silent as a spool is loaded', async () => {
    const farm = spoolFarm();
    farm.add('57');
    await farm.look();
    await farm.load('whiskers', '57');
    await farm.print('whiskers', 1000);
    await farm.load('whiskers', null);
    await farm.look();
    farm.state.down = true;
    await farm.load('tom', '57');
    farm.state.down = false;
    await farm.print('tom', 500);
    expect((await farm.left('57')).remainingG).toBeCloseTo(3000 - 1000 * WHISKERS - 500 * TOM, 3);
  });

  it('keeps Spoolman’s number until the densities are read, and works out every printer then', async () => {
    const farm = spoolFarm();
    farm.state.densities = null;
    farm.add('57');
    await farm.look();
    await farm.load('whiskers', '57');
    await farm.print('whiskers', 1000);
    await farm.load('tom', '57');
    await farm.print('tom', 1000);
    expect(await farm.left('57')).toMatchObject({
      remainingG: 1000,
      spoolmanG: 1000,
      correction: null,
    });
    farm.state.densities = { whiskers: 1.256, tom: 1.219 };
    await farm.look();
    expect((await farm.left('57')).remainingG).toBeCloseTo(3000 - 1000 * WHISKERS - 1000 * TOM, 3);
  });

  it('takes a rise after a restart in the middle of a print as use', async () => {
    const farm = spoolFarm();
    farm.add('57');
    await farm.look();
    await farm.load('whiskers', '57');
    await farm.print('whiskers', 1000);
    farm.restart();
    farm.use('57', 200);
    await farm.look();
    expect((await farm.left('57')).remainingG).toBeCloseTo(3000 - 1200 * WHISKERS, 3);
  });

  it('shows a weight a person set as it is, and corrects only the use after it', async () => {
    const farm = spoolFarm();
    farm.add('57');
    await farm.look();
    await farm.load('whiskers', '57');
    await farm.print('whiskers', 1000);
    await farm.look();
    await farm.look();
    // Weighed: 60 g less left than Spoolman said.
    farm.use('57', 60);
    await farm.look();
    expect(await farm.left('57')).toMatchObject({ remainingG: 1940, correction: null });
    // Filament loaded and purged on the idle printer is use, not a weight set by hand.
    farm.use('57', 3);
    await farm.look();
    await farm.print('whiskers', 100);
    expect((await farm.left('57')).remainingG).toBeCloseTo(1940 - 103 * WHISKERS, 3);
    // During a print a weight can only go down by hand.
    await farm.job('whiskers', 'printing');
    farm.use('57', -500);
    await farm.look();
    expect(await farm.left('57')).toMatchObject({ remainingG: 2337, correction: null });
    expect(farm.records.get('57')?.notPrintedG).toBeCloseTo(-440, 6);
  });

  it('a density the farm writes to Spoolman changes nothing of what is left', async () => {
    const farm = spoolFarm();
    farm.add('57');
    await farm.look();
    await farm.load('whiskers', '57');
    await farm.print('whiskers', 1000);
    const before = (await farm.left('57')).remainingG;
    await farm.raw.setFilamentDensity('7', 1.256);
    expect((await farm.left('57')).remainingG).toBeCloseTo(before ?? 0, 6);
    await farm.print('whiskers', 100);
    // Counted at 1.256 now, so a gram on Whiskers is a gram.
    expect((await farm.left('57')).remainingG).toBeCloseTo((before ?? 0) - 100, 3);
  });

  it('counts old use at the density of its time, and not at all when nobody can tell', async () => {
    const farm = spoolFarm();
    const day = (n: number) => new Date(Date.UTC(2026, 11, n));
    farm.state.corrections = [
      { filamentId: '7', fromDensity: 1.27, toDensity: 1.213, at: day(10) },
    ];
    farm.add('57', { usedG: 1000, firstUsedAt: day(11), lastUsedAt: day(12) });
    // Used up to the change of density, and across it.
    farm.add('58', { usedG: 1000, firstUsedAt: day(5), lastUsedAt: day(6) });
    farm.add('59', { usedG: 1000, firstUsedAt: day(5), lastUsedAt: day(12) });
    farm.stands('57', 'whiskers');
    farm.stoodOn('58', 'whiskers');
    farm.stoodOn('59', 'whiskers');
    expect((await farm.left('57')).remainingG).toBeCloseTo(3000 - 1000 * WHISKERS, 3);
    expect((await farm.left('58')).remainingG).toBeCloseTo(3000 - (1000 * 1.256) / 1.27, 3);
    expect(await farm.left('59')).toMatchObject({ remainingG: 2000, correction: null });
  });

  it('starts from nothing for a spool another Spoolman gave the same id', async () => {
    const farm = spoolFarm();
    farm.add('57');
    await farm.look();
    await farm.load('whiskers', '57');
    await farm.print('whiskers', 1000);
    // The same Spoolman read under a new address keeps what the farm knows.
    await farm.raw.reload();
    expect((await farm.left('57')).remainingG).toBeCloseTo(3000 - 1000 * WHISKERS, 3);
    farm.add('57', { usedG: 100, registeredAt: new Date('2026-12-19T08:00:00Z') });
    await farm.look();
    expect(farm.records.get('57')).toMatchObject({ seenUsedG: 100, notPrintedG: 0 });
    expect((await farm.left('57')).remainingG).toBeCloseTo(2900, 6);
  });

  it('answers a list once while nothing changes', async () => {
    const farm = spoolFarm();
    farm.add('57', { usedG: 10 });
    farm.stands('57', 'whiskers');
    expect(await farm.directory.spools()).toBe(await farm.directory.spools());
  });

  it('answers Spoolman’s numbers when the farm cannot read its own', async () => {
    const farm = spoolFarm();
    farm.add('57', { usedG: 2882 });
    farm.stands('57', 'whiskers');
    farm.store.all = async () => {
      throw new Error('no database');
    };
    expect((await farm.left('57')).remainingG).toBe(118);
    expect(farm.state.errors).toHaveLength(1);
  });
});

describe('SpoolWeights around a spool that changes hands', () => {
  it('counts a few grams reported between two printers as the first one’s', async () => {
    const farm = spoolFarm();
    farm.add('57');
    await farm.look();
    await farm.load('whiskers', '57');
    await farm.print('whiskers', 1000);
    await farm.look();
    await farm.look();
    // The history has closed the stretch, and nothing that hears of it has run yet.
    farm.leavesHistory('whiskers');
    farm.use('57', 2);
    await farm.look();
    await farm.load('tom', '57');
    await farm.print('tom', 100);
    expect((await farm.left('57')).remainingG).toBeCloseTo(3000 - 1002 * WHISKERS - 100 * TOM, 3);
    expect(farm.records.get('57')?.notPrintedG).toBe(0);
  });

  it('takes a weight entered on the shelf while the manager was down as set by hand', async () => {
    const farm = spoolFarm();
    farm.add('57');
    await farm.look();
    await farm.load('whiskers', '57');
    await farm.print('whiskers', 1000);
    await farm.load('whiskers', null);
    await farm.look();
    await farm.weights.update('57', (record) => ({ ...record, dueAt: null }));
    farm.use('57', 100);
    farm.restart();
    await farm.look();
    expect(await farm.left('57')).toMatchObject({ remainingG: 1900, correction: null });
  });

  it('overlooks a weight read before a newer list arrived', async () => {
    const farm = spoolFarm();
    farm.add('57');
    await farm.look();
    await farm.load('whiskers', '57');
    await farm.print('whiskers', 1000);
    await farm.look();
    const read = farm.client.spool;
    farm.client.spool = async (id) => {
      const old = await read(id);
      farm.use('57', 1);
      await farm.look();
      return old;
    };
    await farm.load('tom', '57');
    farm.client.spool = read;
    expect((await farm.left('57')).remainingG).toBeCloseTo(3000 - 1001 * WHISKERS, 3);
  });

  it('names nobody for a runout pause that was there when the manager started', async () => {
    const farm = spoolFarm();
    farm.add('57', { usedG: 1000 });
    farm.stands('57', 'whiskers');
    await farm.look();
    farm.restart();
    await farm.disconnected('whiskers');
    await farm.job('whiskers', 'paused', 'runout');
    expect(farm.records.get('57')?.runoutAt).toBeNull();
  });
});

describe('countedArchive', () => {
  it('gives the learning what the printers counted, whatever the farm or a person wrote', async () => {
    const farm = spoolFarm();
    const registeredAt = new Date('2026-12-01T08:00:00Z');
    const usedUp = (id: string, usedG: number) => ({
      id,
      filamentId: '7',
      initialG: 3000,
      usedG,
      firstUsedAt: null,
      lastUsedAt: null,
      registeredAt,
    });
    // Whiskers counted 2897 g of each spool; the farm corrected both to the whole weight.
    farm.add('1', { usedG: 2897 });
    await farm.look();
    const seen = farm.records.get('1');
    if (seen === undefined) throw new Error('The spool has no record');
    const written = { ...seen, seenUsedG: 3000, notPrintedG: 103 };
    await farm.store.put([written, { ...written, spoolId: '2' }]);
    const densities = (archivedSpools: () => Promise<ArchivedSpool[] | null>) =>
      new PrinterDensities({
        spoolman: { filaments: async () => farm.filaments, archivedSpools },
        corrections: { list: async () => [] },
        history: {
          printersBySpool: async () =>
            new Map([
              ['1', ['whiskers']],
              ['2', ['whiskers']],
            ]),
        },
      });
    const uncorrected = densities(async () => [usedUp('1', 2897), usedUp('2', 2897)]);
    const now = { archivedSpools: async () => [usedUp('1', 3000), usedUp('2', 3000)] };
    const corrected = densities(countedArchive(now, farm.store));
    expect((await uncorrected.densityOf())?.('whiskers', '7')).toBe(1.256);
    expect((await corrected.densityOf())?.('whiskers', '7')).toBe(1.256);
  });
});
