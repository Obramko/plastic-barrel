import type { SpoolsUnloaded } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import { archiveEmptySpools, type EmptySpoolArchiveDeps } from './empty-spool-archive.ts';

const at = new Date('2026-11-13T10:00:00Z');

/** A farm whose Spoolman holds these spools: grams left, and whether each is archived already. */
function farm(
  spools: Record<string, { remainingG: number | null; archived?: boolean }>,
  options: { on?: boolean; loaded?: string[]; down?: boolean } = {},
) {
  const archived: string[] = [];
  const logged: Array<{ printerId: string; spoolId: string; at: Date }> = [];
  const warnings: string[] = [];
  const deps: EmptySpoolArchiveDeps = {
    enabled: async () => options.on ?? true,
    isLoaded: async (spoolId) => options.loaded?.includes(spoolId) ?? false,
    spoolman: {
      async spool(spoolId) {
        if (options.down === true) throw new Error('Spoolman answered 503');
        const spool = spools[spoolId];
        if (spool === undefined) throw new Error('Spoolman answered 404');
        return { remainingG: spool.remainingG, archived: spool.archived ?? false };
      },
      async archiveSpool(spoolId) {
        archived.push(spoolId);
      },
    },
    record: async (printerId, spoolId, when) => {
      logged.push({ printerId, spoolId, at: when });
    },
    warn: (message) => warnings.push(message),
  };
  return { deps, archived, logged, warnings };
}

const change = (spoolIds: string[], cause: SpoolsUnloaded['cause'] = 'replaced') => ({
  printerId: 'mittens',
  spoolIds,
  cause,
  at,
});

describe('archiveEmptySpools', () => {
  it('archives a spool with nothing left on it and records it in the printer log', async () => {
    const { deps, archived, logged } = farm({ '7': { remainingG: 0 }, '8': { remainingG: -12 } });
    await archiveEmptySpools(change(['7', '8']), deps);
    expect(archived).toEqual(['7', '8']);
    expect(logged).toEqual([
      { printerId: 'mittens', spoolId: '7', at },
      { printerId: 'mittens', spoolId: '8', at },
    ]);
  });

  it('leaves a spool with filament left, or one whose weight Spoolman does not know', async () => {
    const { deps, archived, logged } = farm({
      '7': { remainingG: 0.5 },
      '8': { remainingG: null },
    });
    await archiveEmptySpools(change(['7', '8']), deps);
    expect(archived).toEqual([]);
    expect(logged).toEqual([]);
  });

  it('does nothing while the setting is off', async () => {
    const { deps, archived } = farm({ '7': { remainingG: 0 } }, { on: false });
    await archiveEmptySpools(change(['7']), deps);
    expect(archived).toEqual([]);
  });

  it('leaves a spool that is still on another printer or tool', async () => {
    const { deps, archived } = farm({ '7': { remainingG: 0 } }, { loaded: ['7'] });
    await archiveEmptySpools(change(['7']), deps);
    expect(archived).toEqual([]);
  });

  it('leaves a spool taken to another printer, and one Spoolman archived already', async () => {
    const taken = farm({ '7': { remainingG: 0 } });
    await archiveEmptySpools(change(['7'], 'taken'), taken.deps);
    expect(taken.archived).toEqual([]);
    const done = farm({ '7': { remainingG: 0, archived: true } });
    await archiveEmptySpools(change(['7']), done.deps);
    expect(done.archived).toEqual([]);
  });

  it('a Spoolman that cannot be read is logged and the next spool is still tried', async () => {
    const { deps, archived, warnings } = farm({ '8': { remainingG: 0 } });
    await archiveEmptySpools(change(['7', '8']), deps);
    expect(archived).toEqual(['8']);
    expect(warnings).toEqual([expect.stringContaining('spool 7')]);
    const down = farm({ '7': { remainingG: 0 } }, { down: true });
    await expect(archiveEmptySpools(change(['7']), down.deps)).resolves.toBeUndefined();
    expect(down.warnings).toHaveLength(1);
  });
});
