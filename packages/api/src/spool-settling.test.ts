import type { RunoutCheck } from '@plastic-barrel/core';
import type { PrinterLogEventEntry } from '@plastic-barrel/db';
import { describe, expect, it } from 'vitest';
import { SpoolSettling } from './spool-settling.ts';
import { spoolFarm } from './test-spool-farm.ts';
import { countedArchive } from './weighed-directory.ts';

const WHISKERS = 1.256 / 1.213;
const TOM = 1.219 / 1.213;

/** The spool farm with what settles its spools; both settings are on unless told otherwise. */
function setup(settings: { archive?: boolean; write?: boolean } = {}) {
  const farm = spoolFarm();
  const on = { archive: settings.archive ?? true, write: settings.write ?? true };
  const log: Array<[string, PrinterLogEventEntry]> = [];
  const warnings: string[] = [];
  const checks: RunoutCheck[] = [];
  const newSettling = () =>
    new SpoolSettling({
      weights: farm.weights,
      history: farm.history,
      spoolman: farm.raw,
      densities: farm.densities,
      runoutChecks: async () => checks,
      settings: async () => on,
      record: async (printerId, event) => {
        log.push([printerId, event]);
      },
      clock: farm.clock,
      warn: (message) => warnings.push(message),
    });
  let settling = newSettling();
  return {
    farm,
    on,
    log,
    warnings,
    /** The next round, a minute and a bit on. */
    async settle() {
      farm.clock.advance(61_000);
      await settling.settleDue();
    },
    restart() {
      farm.restart();
      settling = newSettling();
    },
    /** A spool of 3000 g of which Spoolman counts `usedG` on Whiskers, taken off just now. */
    async leaves(id: string, usedG: number) {
      farm.add(id);
      await farm.look();
      await farm.load('whiskers', id);
      if (usedG > 0) await farm.print('whiskers', usedG);
      await farm.load('whiskers', null);
    },
  };
}

describe('SpoolSettling', () => {
  it('writes the weight really used a minute after the spool left', async () => {
    const { farm, log, settle, leaves } = setup();
    await leaves('57', 1499);
    const before = (await farm.left('57')).remainingG;
    await settle();
    const usedG = Math.round(1499 * WHISKERS * 100) / 100;
    expect(farm.state.writes).toEqual([['57', usedG]]);
    expect(log).toEqual([
      [
        'whiskers',
        {
          condition: 'spool_corrected',
          subject: '57',
          message: '1501',
          value: Math.round(3000 - usedG),
        },
      ],
    ]);
    const after = await farm.left('57');
    expect(after.remainingG).toBeCloseTo(before ?? 0, 1);
    expect(after.correction).toBeNull();
    // Nothing is due any more.
    await settle();
    expect(farm.state.writes).toHaveLength(1);
  });

  it('does not touch the spool before the minute is over', async () => {
    const { farm, leaves } = setup();
    await leaves('57', 1499);
    farm.clock.advance(59_000);
    expect(await farm.weights.due(farm.clock.now())).toEqual([]);
    farm.clock.advance(1_000);
    expect(await farm.weights.due(farm.clock.now())).toHaveLength(1);
  });

  it('writes nothing while the setting is off, and the grams are as right without it', async () => {
    const grams: number[] = [];
    for (const write of [false, true]) {
      const { farm, log, settle, leaves } = setup({ write });
      await leaves('57', 1000);
      await settle();
      await farm.load('tom', '57');
      await farm.print('tom', 1000);
      await farm.load('tom', null);
      await settle();
      expect(farm.state.writes).toHaveLength(write ? 2 : 0);
      expect(log).toHaveLength(write ? 2 : 0);
      grams.push((await farm.left('57')).remainingG ?? 0);
    }
    expect(grams[0]).toBeCloseTo(3000 - 1000 * WHISKERS - 1000 * TOM, 3);
    expect(grams[1]).toBeCloseTo(grams[0] ?? 0, 1);
  });

  it('leaves a difference under a gram alone', async () => {
    const { farm, settle, leaves } = setup();
    await leaves('57', 20);
    await settle();
    expect(farm.state.writes).toEqual([]);
    expect(await farm.weights.due(farm.clock.now())).toEqual([]);
  });

  it('does not apply a write twice that Spoolman took and the farm did not hear of', async () => {
    const { farm, log, settle, leaves } = setup();
    await leaves('57', 1500);
    farm.state.loseAnswer = true;
    await settle();
    expect(log).toEqual([]);
    await settle();
    expect(farm.state.writes).toHaveLength(1);
    expect(log).toHaveLength(1);
    expect((await farm.left('57')).remainingG).toBeCloseTo(3000 - 1500 * WHISKERS, 1);
    expect(farm.records.get('57')?.write).toBeNull();
  });

  it('writes again when Spoolman did not take it, over a restart too', async () => {
    const { farm, settle, leaves, restart, warnings } = setup();
    await leaves('57', 1500);
    const take = farm.client.setSpoolUsed;
    farm.client.setSpoolUsed = async () => {
      throw new Error('Spoolman did not answer in time');
    };
    await settle();
    await settle();
    expect(warnings).toHaveLength(1);
    farm.client.setSpoolUsed = take;
    restart();
    await settle();
    expect(farm.state.writes).toEqual([['57', Math.round(1500 * WHISKERS * 100) / 100]]);
  });

  it('a weight a person sets between the two tries wins', async () => {
    const { farm, settle, leaves } = setup();
    await leaves('57', 1500);
    const take = farm.client.setSpoolUsed;
    farm.client.setSpoolUsed = async () => {
      throw new Error('Spoolman did not answer in time');
    };
    await settle();
    farm.client.setSpoolUsed = take;
    farm.use('57', 300);
    await settle();
    expect(farm.state.writes).toEqual([]);
    expect(await farm.left('57')).toMatchObject({ remainingG: 1200, correction: null });
  });

  it('loaded again with a write under way, the spool is not written and its grams are right', async () => {
    for (const taken of [true, false]) {
      const { farm, settle, leaves } = setup();
      await leaves('57', 1500);
      const take = farm.client.setSpoolUsed;
      if (taken) farm.state.loseAnswer = true;
      else {
        farm.client.setSpoolUsed = async () => {
          throw new Error('Spoolman did not answer in time');
        };
      }
      await settle();
      farm.client.setSpoolUsed = take;
      await farm.load('tom', '57');
      await settle();
      expect(farm.state.writes).toHaveLength(taken ? 1 : 0);
      await farm.print('tom', 500);
      expect((await farm.left('57')).remainingG).toBeCloseTo(3000 - 1500 * WHISKERS - 500 * TOM, 1);
    }
  });

  it('keeps a weight a person enters just after taking the spool off an idle printer', async () => {
    const { farm, settle } = setup();
    farm.add('57');
    await farm.look();
    await farm.load('whiskers', '57');
    await farm.print('whiskers', 1000);
    await farm.look();
    await farm.look();
    await farm.load('whiskers', null);
    // Weighed: 1900 g left, not 2000 g.
    farm.use('57', 100);
    await settle();
    expect(farm.state.writes).toEqual([]);
    expect(await farm.left('57')).toMatchObject({ remainingG: 1900, correction: null });
  });

  it('a spool loaded while its write is on the way gets it once', async () => {
    const { farm, settle, leaves } = setup();
    await leaves('57', 1500);
    const write = farm.client.setSpoolUsed;
    let loading: Promise<void> | null = null;
    farm.client.setSpoolUsed = async (id, usedG) => {
      loading = farm.load('tom', '57');
      await new Promise((resolve) => setTimeout(resolve, 5));
      return write(id, usedG);
    };
    await settle();
    await loading;
    farm.client.setSpoolUsed = write;
    await farm.print('tom', 500);
    expect(farm.state.writes).toHaveLength(1);
    expect((await farm.left('57')).remainingG).toBeCloseTo(3000 - 1500 * WHISKERS - 500 * TOM, 1);
  });

  it('knows its own write when the spool is loaded and used before Spoolman answers again', async () => {
    const { farm, settle, leaves } = setup();
    await leaves('57', 1500);
    farm.state.loseAnswer = true;
    await settle();
    farm.state.down = true;
    await farm.load('tom', '57');
    farm.state.down = false;
    await farm.print('tom', 200);
    expect((await farm.left('57')).remainingG).toBeCloseTo(3000 - 1500 * WHISKERS - 200 * TOM, 1);
    expect(farm.records.get('57')?.notPrintedG).toBeCloseTo(1500 * (WHISKERS - 1), 1);
  });

  it('learns the same density of a printer whether its spools were written or not', async () => {
    for (const write of [true, false]) {
      const { farm, settle } = setup({ archive: false, write });
      for (const id of ['1', '2']) {
        farm.add(id);
        await farm.look();
        await farm.load('whiskers', id);
        await farm.print('whiskers', 1000);
        await farm.load('whiskers', null);
        await settle();
        await farm.load('whiskers', id);
        await farm.print('whiskers', 1897);
        await farm.load('whiskers', null);
        await settle();
      }
      expect(farm.state.writes).toHaveLength(write ? 4 : 0);
      const archived = await countedArchive(
        {
          archivedSpools: async () =>
            [...farm.spools].map(([id, spool]) => ({ id, ...spool, initialG: 3000 })),
        },
        farm.store,
      )();
      expect(archived?.map(({ usedG }) => Math.round(usedG))).toEqual([2897, 2897]);
    }
  });

  it('settles a spool once Spoolman is back', async () => {
    const { farm, settle, leaves } = setup();
    await leaves('57', 1500);
    farm.state.down = true;
    await settle();
    await settle();
    farm.state.down = false;
    await settle();
    expect(farm.state.writes).toHaveLength(1);
  });

  it('settles a spool that left just before the manager restarted', async () => {
    const { farm, settle, leaves, restart } = setup();
    await leaves('57', 1500);
    restart();
    await settle();
    expect(farm.state.writes).toHaveLength(1);
  });

  it('leaves alone a spool that is on a printer again within the minute', async () => {
    const { farm, settle, leaves } = setup();
    await leaves('57', 1500);
    await farm.load('whiskers', '57');
    await settle();
    expect(farm.state.writes).toEqual([]);
  });

  it('archives a spool with nothing left by the corrected grams, and does not write it', async () => {
    const { farm, log, settle, leaves } = setup();
    // Spoolman still counts 98 g left.
    await leaves('57', 2902);
    await settle();
    expect(farm.state.archivedNow).toEqual(['57']);
    expect(farm.state.writes).toEqual([]);
    expect(log).toEqual([['whiskers', { condition: 'spool_archived', subject: '57' }]]);
  });

  it('archives by the measuring error only after a runout', async () => {
    const usedFor = (leftG: number) => (3000 - leftG) / WHISKERS;
    const run = async (leftG: number, runout: boolean, kept = false) => {
      const { farm, settle } = setup({ write: false });
      farm.add('57');
      await farm.look();
      await farm.load('whiskers', '57');
      await farm.job('whiskers', 'printing');
      farm.use('57', usedFor(leftG));
      await farm.look();
      if (runout) await farm.job('whiskers', 'paused', 'runout');
      if (kept) {
        await farm.hooks.notificationClosed.promise({
          printerId: 'whiskers',
          closedReason: 'spool_kept',
        } as never);
      }
      await farm.job('whiskers', 'complete');
      await farm.load('whiskers', null);
      await settle();
      return farm.state.archivedNow;
    };
    expect(await run(14, true)).toEqual(['57']);
    expect(await run(14, false)).toEqual([]);
    expect(await run(200, true)).toEqual([]);
    // "No" to "Spool replaced?" forgets the runout.
    expect(await run(14, true, true)).toEqual([]);
  });

  it('a new spool put on during the runout pause is not the one that ran out', async () => {
    const { farm, settle } = setup();
    farm.add('57');
    farm.add('58');
    await farm.look();
    await farm.load('whiskers', '57');
    await farm.job('whiskers', 'printing');
    farm.use('57', 2880);
    await farm.look();
    await farm.job('whiskers', 'paused', 'runout');
    await farm.load('whiskers', '58');
    await farm.job('whiskers', 'paused', 'runout');
    expect(farm.records.get('57')?.runoutAt).not.toBeNull();
    expect(farm.records.get('58')?.runoutAt).toBeNull();
    await settle();
    expect(farm.state.archivedNow).toEqual(['57']);
  });

  it('archives nothing while that setting is off', async () => {
    const { farm, settle, leaves } = setup({ archive: false, write: false });
    await leaves('57', 3000);
    await settle();
    expect(farm.state.archivedNow).toEqual([]);
  });

  it('does not write a spool that somebody archived', async () => {
    const { farm, settle, leaves } = setup();
    await leaves('57', 1500);
    const spool = farm.spools.get('57');
    if (spool !== undefined) spool.archived = true;
    await settle();
    expect(farm.state.writes).toEqual([]);
    expect(farm.state.archivedNow).toEqual([]);
  });

  it('waits for the densities rather than settle by a wrong number', async () => {
    const { farm, settle, leaves } = setup();
    farm.state.densities = null;
    await leaves('57', 1500);
    await settle();
    expect(farm.state.writes).toEqual([]);
    farm.state.densities = { whiskers: 1.256 };
    await settle();
    expect(farm.state.writes).toHaveLength(1);
  });

  it('a spool deleted in Spoolman holds up no other and is given up after a day', async () => {
    const { farm, settle, leaves, warnings } = setup();
    await leaves('57', 1500);
    farm.spools.delete('57');
    await leaves('58', 1500);
    await settle();
    expect(farm.state.writes.map(([id]) => id)).toEqual(['58']);
    expect(warnings).toHaveLength(1);
    expect(await farm.weights.due(farm.clock.now())).toHaveLength(1);
    farm.clock.advance(24 * 3600_000);
    await settle();
    expect(await farm.weights.due(farm.clock.now())).toEqual([]);
  });
});
