import { randomBytes } from 'node:crypto';
import { FakeClock } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrinterHistoryRepository } from './printer-history.ts';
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
let jobHistory: PrinterHistoryRepository;

beforeAll(async () => {
  test = await createTestDatabase();
  storage = await createTestFiles(test.db, {
    clock: new FakeClock(new Date('2026-11-12T09:00:00Z')),
  });
  printers = new PrinterRepository(test.db, randomBytes(32), storage.files);
  history = new SpoolHistoryRepository(test.db);
  jobHistory = new PrinterHistoryRepository(test.db);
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
const byHand = (material: string, colour: string) => ({ material, colour });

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
        manual: null,
        untracked: null,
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
        manual: null,
        untracked: null,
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
    const spools = (stretches: Array<{ spoolId: string | null }>) =>
      stretches.map((s) => s.spoolId);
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
    ).toEqual({ unloaded: [], loaded: ['50'] });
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
    ).toEqual({ unloaded: ['50'], loaded: ['52', '50'] });
    expect(await history.isLoaded('50')).toBe(true);
    const holders = await history.holders();
    expect(holders.get('50')).toEqual([felix]);
    expect(holders.get('51')).toEqual([salem]);
    expect(
      await history.record(salem, [{ tool: null, spool: null }], at('11:00'), 'printer'),
    ).toEqual({ unloaded: ['51'], loaded: [] });
    expect(await history.isLoaded('51')).toBe(false);
    expect((await history.holders()).has('51')).toBe(false);
    expect((await history.holders(at('10:59'))).get('51')).toEqual([salem]);
    expect((await history.holders(at('11:00'))).has('51')).toBe(false);
    expect(await history.isLoaded('999')).toBe(false);
  });
  it('keeps a filament entered by hand as a stretch without a spool, by its material and colour', async () => {
    const id = await newPrinter('Ginger');
    expect(
      await history.record(
        id,
        [{ tool: null, spool: byHand('PETG', 'black') }],
        at('09:00'),
        'picked',
      ),
    ).toEqual({ unloaded: [], loaded: [] });
    // The same material and colour again, as when only the weight changed, is no change.
    await history.record(
      id,
      [{ tool: null, spool: byHand('PETG', 'black') }],
      at('09:30'),
      'picked',
    );
    await history.record(
      id,
      [{ tool: null, spool: byHand('PLA', 'ginger') }],
      at('10:00'),
      'picked',
    );
    // A spool after it ends it; the stretch it ends names no spool to the caller.
    expect(
      await history.record(id, [{ tool: null, spool: spool('60') }], at('11:00'), 'picked'),
    ).toEqual({ unloaded: [], loaded: ['60'] });
    expect(await history.list({ printerId: id })).toEqual([
      {
        id: expect.any(String),
        printerId: id,
        tool: null,
        spoolId: null,
        filamentId: null,
        manual: { material: 'PETG', colour: 'black' },
        untracked: null,
        loadedAt: at('09:00'),
        loadedBy: 'picked',
        unloadedAt: at('10:00'),
        unloadedBy: 'picked',
      },
      {
        id: expect.any(String),
        printerId: id,
        tool: null,
        spoolId: null,
        filamentId: null,
        manual: { material: 'PLA', colour: 'ginger' },
        untracked: null,
        loadedAt: at('10:00'),
        loadedBy: 'picked',
        unloadedAt: at('11:00'),
        unloadedBy: 'picked',
      },
      {
        id: expect.any(String),
        printerId: id,
        tool: null,
        spoolId: '60',
        filamentId: '3',
        manual: null,
        untracked: null,
        loadedAt: at('11:00'),
        loadedBy: 'picked',
        unloadedAt: null,
        unloadedBy: null,
      },
    ]);
  });

  it('keeps filament without tracking as a stretch of its own, updated in place', async () => {
    const id = await newPrinter('Biscuit');
    const white = [{ filamentProfileId: 'profile-pla', namedColourIds: ['white'] }];
    const any = [{ filamentProfileId: 'profile-pla', namedColourIds: [] }];
    await history.record(id, [{ tool: null, spool: spool('70') }], at('09:00'), 'picked');
    expect(
      await history.record(
        id,
        [{ tool: null, spool: { untracked: white } }],
        at('10:00'),
        'unlinked',
      ),
    ).toEqual({ unloaded: ['70'], loaded: [] });
    // A new list while tracking stays off changes the open line; no new one starts.
    expect(
      await history.record(
        id,
        [{ tool: null, spool: { untracked: any } }],
        at('10:30'),
        'unlinked',
      ),
    ).toEqual({ unloaded: [], loaded: [] });
    await history.record(id, [{ tool: null, spool: spool('71') }], at('11:00'), 'picked');
    const base = { id: expect.any(String), printerId: id, tool: null };
    expect(await history.list({ printerId: id })).toEqual([
      {
        ...base,
        spoolId: '70',
        filamentId: '3',
        manual: null,
        untracked: null,
        loadedAt: at('09:00'),
        loadedBy: 'picked',
        unloadedAt: at('10:00'),
        unloadedBy: 'unlinked',
      },
      {
        ...base,
        spoolId: null,
        filamentId: null,
        manual: null,
        untracked: any,
        loadedAt: at('10:00'),
        loadedBy: 'unlinked',
        unloadedAt: at('11:00'),
        unloadedBy: 'picked',
      },
      {
        ...base,
        spoolId: '71',
        filamentId: '3',
        manual: null,
        untracked: null,
        loadedAt: at('11:00'),
        loadedBy: 'picked',
        unloadedAt: null,
        unloadedBy: null,
      },
    ]);
  });
});

describe('SpoolHistoryRepository.fillFromHistory', () => {
  const day = (d: number, hour: number) => new Date(Date.UTC(2026, 10, d, hour));
  const job = (id: string, d: number, spoolIds: string[] | null) => ({
    jobId: id,
    filename: 'laser-mouse.gcode',
    status: 'completed' as const,
    startedAt: day(d, 8),
    endedAt: day(d, 12),
    printDurationS: 14_400,
    filamentMm: 5000,
    spoolIds,
  });
  const filamentOf = (spoolId: string) => (spoolId === '41' ? '3' : null);

  it('builds the past from the job history once, before the first live stretch', async () => {
    const id = await newPrinter('Smokey');
    await jobHistory.save(
      id,
      [job('1', 2, ['41']), job('2', 3, ['41']), job('3', 6, ['52']), job('4', 13, ['52'])],
      day(14, 0),
    );
    await history.record(id, [{ tool: null, spool: spool('52') }], day(12, 9), 'printer');
    expect(await history.fillFromHistory(id, filamentOf)).toBe(2);
    expect(await history.fillFromHistory(id, filamentOf)).toBe(0);
    expect(await history.list({ printerId: id })).toEqual([
      {
        id: expect.any(String),
        printerId: id,
        tool: null,
        spoolId: '41',
        filamentId: '3',
        manual: null,
        untracked: null,
        loadedAt: day(2, 8),
        loadedBy: 'history',
        unloadedAt: day(3, 12),
        unloadedBy: 'history',
      },
      {
        id: expect.any(String),
        printerId: id,
        tool: null,
        spoolId: '52',
        filamentId: null,
        manual: null,
        untracked: null,
        loadedAt: day(6, 8),
        loadedBy: 'history',
        unloadedAt: day(6, 12),
        unloadedBy: 'history',
      },
      expect.objectContaining({ spoolId: '52', loadedBy: 'printer', unloadedAt: null }),
    ]);
  });

  it('builds nothing before the job history is read, or for an archived printer', async () => {
    const unread = await newPrinter('Shadow');
    expect(await history.fillFromHistory(unread, filamentOf)).toBe(0);
    const archived = await newPrinter('Pumpkin');
    await jobHistory.save(archived, [job('1', 2, ['41'])], day(14, 0));
    await printers.archive(archived, { at: day(14, 1) });
    expect(await history.fillFromHistory(archived, filamentOf)).toBe(0);
    expect(await history.list({ printerId: archived })).toEqual([]);
  });
});

describe('SpoolHistoryRepository.printersBySpool', () => {
  it('names the printers each Spoolman spool stood on, each once', async () => {
    const fluff = await newPrinter('Fluff');
    const pounce = await newPrinter('Pounce');
    await history.record(fluff, [{ tool: null, spool: spool('901') }], at('09:00'), 'printer');
    await history.record(fluff, [{ tool: null, spool: spool('902') }], at('10:00'), 'picked');
    await history.record(fluff, [{ tool: null, spool: spool('901') }], at('11:00'), 'picked');
    await history.record(pounce, [{ tool: null, spool: spool('902') }], at('12:00'), 'taken');
    await history.record(
      pounce,
      [{ tool: null, spool: byHand('PLA', '#00ff00') }],
      at('13:00'),
      'picked',
    );
    const stood = await history.printersBySpool();
    expect(stood.get('901')).toEqual([fluff]);
    expect(stood.get('902')?.toSorted()).toEqual([fluff, pounce].toSorted());
  });
});
