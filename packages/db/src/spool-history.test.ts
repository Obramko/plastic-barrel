import { randomBytes } from 'node:crypto';
import { FakeClock } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrinterRepository } from './printers.ts';
import { SpoolHistoryRepository } from './spool-history.ts';
import {
  createTestDatabase,
  createTestFiles,
  type TestDatabase,
  type TestFiles,
} from './test-db.ts';

let test: TestDatabase;
let storage: TestFiles;
let printers: PrinterRepository;
let history: SpoolHistoryRepository;

beforeAll(async () => {
  test = await createTestDatabase();
  storage = await createTestFiles(test.db, {
    clock: new FakeClock(new Date('2026-11-12T09:00:00Z')),
  });
  printers = new PrinterRepository(test.db, randomBytes(32), storage.files);
  history = new SpoolHistoryRepository(test.db);
});

afterAll(async () => {
  await test?.drop();
  await storage?.remove();
});

async function newPrinter(name: string): Promise<string> {
  const created = await printers.create({
    adapter: 'moonraker',
    name,
    baseUrl: `http://${name.toLowerCase()}.local`,
    apiKey: null,
  });
  return created.id;
}

const at = (time: string) => new Date(`2026-11-12T${time}:00Z`);
const spool = (id: string, filamentId: string | null = '3') => ({ id, filamentId });

describe('SpoolHistoryRepository', () => {
  it('opens a stretch for a new spool, keeps it for the same one, closes it for another or none', async () => {
    const id = await newPrinter('Mittens');
    await history.record(id, [{ tool: null, spool: spool('7') }], at('09:00'), 'printer');
    // The same spool seen again, as after a reconnect, is no change.
    await history.record(id, [{ tool: null, spool: spool('7') }], at('09:30'), 'printer');
    await history.record(id, [{ tool: null, spool: spool('12', '5') }], at('10:00'), 'picked');
    await history.record(id, [{ tool: null, spool: null }], at('11:00'), 'taken');
    await history.record(id, [{ tool: null, spool: null }], at('11:30'), 'printer');
    expect(await history.list({ printerId: id })).toEqual([
      {
        id: expect.any(String),
        printerId: id,
        tool: null,
        spoolId: '7',
        filamentId: '3',
        loadedAt: at('09:00'),
        loadedBy: 'printer',
        unloadedAt: at('10:00'),
        unloadedBy: 'picked',
      },
      {
        id: expect.any(String),
        printerId: id,
        tool: null,
        spoolId: '12',
        filamentId: '5',
        loadedAt: at('10:00'),
        loadedBy: 'picked',
        unloadedAt: at('11:00'),
        unloadedBy: 'taken',
      },
    ]);
  });

  it('keeps each tool apart', async () => {
    const id = await newPrinter('Whiskers');
    await history.record(
      id,
      [
        { tool: 0, spool: spool('7') },
        { tool: 1, spool: spool('8') },
      ],
      at('09:00'),
      'printer',
    );
    await history.record(
      id,
      [
        { tool: 0, spool: spool('7') },
        { tool: 1, spool: spool('9') },
      ],
      at('10:00'),
      'printer',
    );
    const stretches = await history.list({ printerId: id });
    expect(
      stretches.map(({ tool, spoolId, unloadedAt }) => ({ tool, spoolId, unloadedAt })),
    ).toEqual([
      { tool: 0, spoolId: '7', unloadedAt: null },
      { tool: 1, spoolId: '8', unloadedAt: at('10:00') },
      { tool: 1, spoolId: '9', unloadedAt: null },
    ]);
  });

  it('lists the stretches that overlap a time window, of every printer or one', async () => {
    const tabby = await newPrinter('Tabby');
    const luna = await newPrinter('Luna');
    await history.record(tabby, [{ tool: null, spool: spool('20') }], at('08:00'), 'printer');
    await history.record(tabby, [{ tool: null, spool: spool('21') }], at('09:00'), 'printer');
    await history.record(tabby, [{ tool: null, spool: spool('22') }], at('12:00'), 'printer');
    await history.record(luna, [{ tool: null, spool: spool('30') }], at('10:00'), 'printer');
    const window = { from: at('09:30'), to: at('11:00') };
    const spools = (stretches: Array<{ spoolId: string }>) => stretches.map((s) => s.spoolId);
    expect(spools(await history.list({ printerId: tabby, ...window }))).toEqual(['21']);
    expect(spools(await history.list({ ...window }))).toContain('30');
    expect(spools(await history.list({ printerId: tabby, from: at('12:00') }))).toEqual(['22']);
    expect(spools(await history.list({ printerId: tabby, to: at('09:00') }))).toEqual(['20']);
  });

  it('closes what an archived printer held', async () => {
    const id = await newPrinter('Patches');
    await history.record(id, [{ tool: 0, spool: spool('40') }], at('09:00'), 'printer');
    await printers.archive(id, { at: at('10:00') });
    expect(await history.list({ printerId: id })).toMatchObject([
      { spoolId: '40', unloadedAt: at('10:00'), unloadedBy: 'archived' },
    ]);
  });

  it('returns the spools a record took off a tool, and says whether a spool is on any tool', async () => {
    const felix = await newPrinter('Felix');
    const salem = await newPrinter('Salem');
    expect(
      await history.record(felix, [{ tool: 0, spool: spool('50') }], at('09:00'), 'printer'),
    ).toEqual([]);
    await history.record(salem, [{ tool: null, spool: spool('51') }], at('09:00'), 'printer');
    // Spool 50 moves to tool 1 and 52 goes on tool 0: 50 left tool 0, yet it is still loaded.
    expect(
      await history.record(
        felix,
        [
          { tool: 0, spool: spool('52') },
          { tool: 1, spool: spool('50') },
        ],
        at('10:00'),
        'replaced',
      ),
    ).toEqual(['50']);
    expect(await history.isLoaded('50')).toBe(true);
    expect(
      await history.record(salem, [{ tool: null, spool: null }], at('11:00'), 'printer'),
    ).toEqual(['51']);
    expect(await history.isLoaded('51')).toBe(false);
    expect(await history.isLoaded('999')).toBe(false);
  });
});
