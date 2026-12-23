import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SystemStateRepository } from './system.ts';
import { createTestDatabase, type TestDatabase } from './test-db.ts';

let test: TestDatabase;
let system: SystemStateRepository;

beforeAll(async () => {
  test = await createTestDatabase();
  system = new SystemStateRepository(test.db);
});

afterAll(async () => {
  await test?.drop();
});

describe('SystemStateRepository', () => {
  it('reports an unclean previous run', async () => {
    expect(await system.markRunning()).toBe(false);
    expect(await system.markRunning()).toBe(true);
    await system.markStopped({ at: new Date('2026-11-27T09:57:00Z'), printers: {} });
    expect(await system.markRunning()).toBe(false);
  });

  it('keeps what a clean stop saw until the next start takes it', async () => {
    const whiskers = {
      connection: 'online' as const,
      klippy: 'ready' as const,
      job: { state: 'complete' as const, filename: 'cat-wand-handle.gcode' },
      health: { host: { bootedAtS: 1_790_000_000 } },
    };
    const mittens = {
      ...whiskers,
      job: { state: 'standby' as const, filename: null },
      health: { host: null },
      trail: { lastJobId: '0002A1', klipperSent: 5_000, config: 'c1' },
      preparation: {
        at: new Date('2026-11-27T09:55:00Z'),
        targets: { extruder: 150, heater_bed: 50 },
      },
    };
    const socks = { ...whiskers, trail: null };
    const stop = { at: new Date('2026-11-27T09:57:00Z'), printers: { whiskers, mittens, socks } };
    await system.markStopped(stop);
    expect(await system.takeLastStop()).toEqual(stop);
    expect(await system.takeLastStop()).toBeNull();
  });

  it('drops a kept printer it cannot read back', async () => {
    const seen = {
      connection: 'online',
      klippy: 'ready',
      job: { state: 'complete', filename: 'laser-mouse.gcode' },
      health: { host: null },
    };
    await test.db
      .insertInto('system_state')
      .values({
        key: 'last_stop',
        value: JSON.stringify({
          at: '2026-11-27T09:57:00.000Z',
          printers: {
            whiskers: { connection: 'online', klippy: 'ready' },
            mittens: { ...seen, trail: { lastJobId: 7 }, preparation: { at: 'a nap ago' } },
          },
        }),
      })
      .execute();
    expect(await system.takeLastStop()).toEqual({
      at: new Date('2026-11-27T09:57:00Z'),
      printers: { mittens: { ...seen, trail: null } },
    });
  });

  it('remembers per printer that its print times were read back from its history', async () => {
    expect(await system.printTimesBackfilled('luna')).toBe(false);
    await system.markPrintTimesBackfilled('luna');
    await system.markPrintTimesBackfilled('luna');
    expect(await system.printTimesBackfilled('luna')).toBe(true);
    expect(await system.printTimesBackfilled('mittens')).toBe(false);
  });

  it('keeps the debug log categories, none at first', async () => {
    expect(await system.debugCategories()).toEqual([]);
    await system.setDebugCategories(['printer-link', 'scheduler']);
    expect(await system.debugCategories()).toEqual(['printer-link', 'scheduler']);
    await system.setDebugCategories([]);
    expect(await system.debugCategories()).toEqual([]);
  });

  it('reads the database size and its largest tables', async () => {
    const size = await system.databaseSize(3);
    expect(size.bytes).toBeGreaterThan(0);
    expect(size.tables).toHaveLength(3);
    const [first, second] = size.tables;
    expect(first?.bytes).toBeGreaterThanOrEqual(second?.bytes ?? 0);
    expect(typeof first?.name).toBe('string');
  });
});
