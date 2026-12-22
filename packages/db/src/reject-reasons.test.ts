import { randomBytes } from 'node:crypto';
import { rejectStats } from '@plastic-barrel/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PrintRunRepository } from './print-runs.ts';
import { PrinterRepository } from './printers.ts';
import { RejectReasonRepository } from './reject-reasons.ts';
import {
  createTestDatabase,
  createTestFiles,
  type SeededCatalog,
  seedCatalog,
  type TestDatabase,
  type TestFiles,
} from './test-db.ts';

let test: TestDatabase;
let storage: TestFiles;
let reasons: RejectReasonRepository;
let runs: PrintRunRepository;
let seeded: SeededCatalog;
let versionId: string;
let ginger: string;
const at = new Date('2026-12-20T10:00:00Z');

beforeAll(async () => {
  test = await createTestDatabase();
  storage = await createTestFiles(test.db);
  reasons = new RejectReasonRepository(test.db);
  runs = new PrintRunRepository(test.db);
  seeded = await seedCatalog(test.db, storage.files);
  const version = await test.db
    .selectFrom('plate_versions')
    .select('id')
    .where('plate_id', '=', seeded.plates.handles)
    .executeTakeFirstOrThrow();
  versionId = version.id;
  const printers = new PrinterRepository(test.db, randomBytes(32), storage.files);
  ginger = (
    await printers.create({
      name: 'Ginger',
      adapter: 'moonraker',
      baseUrl: 'http://127.0.0.1:1',
      apiKey: null,
    })
  ).id;
});

afterAll(async () => {
  await storage?.remove();
  await test?.drop();
});

beforeEach(async () => {
  await test.db.deleteFrom('print_runs').execute();
});

async function settled(
  rejects: Record<string, number>,
  { filamentIds = ['7'], day = at }: { filamentIds?: string[]; day?: Date } = {},
): Promise<string> {
  const run = await runs.create({
    printerId: ginger,
    printerName: 'Ginger',
    versionId,
    source: 'manager',
    startedBy: null,
    path: 'wand.gcode',
    state: 'ended',
    yields: { [seeded.parts.handle]: 4 },
    allocation: [],
    slots: filamentIds.map((filamentId, slot) => ({
      slot,
      spoolId: null,
      filamentId,
      manual: null,
    })),
    overrides: { block: null, overBudget: false },
    at: day,
    ended: { outcome: 'complete', at: day },
  });
  await runs.settle(run.id, day, { rejects });
  return run.id;
}

describe('RejectReasonRepository', () => {
  it('starts with five reasons that show their translated names', async () => {
    const list = await reasons.list();
    expect(list.map(({ key }) => key)).toEqual([
      'off_bed',
      'stringing',
      'layer_shift',
      'wrong_colour',
      'other',
    ]);
    expect(list.every(({ name, archived }) => name === null && !archived)).toBe(true);
  });

  it('renames, adds, reorders and takes off in one change, and can put one back', async () => {
    const [bed, stringing, shift, colour, other] = await reasons.list();
    if (!bed || !stringing || !shift || !colour || !other) throw new Error('five reasons');
    const changed = await reasons.replace(
      [
        { id: other.id, name: null },
        { name: 'Chewed by a cat' },
        { id: bed.id, name: 'Fell off the bed' },
      ],
      at,
    );
    expect(changed.filter(({ archived }) => !archived).map(({ name, key }) => name ?? key)).toEqual(
      ['other', 'Chewed by a cat', 'Fell off the bed'],
    );
    expect(await reasons.offers(stringing.id)).toBe(false);
    expect(await reasons.offers(bed.id)).toBe(true);

    await reasons.replace(
      [bed, stringing, shift, colour, other].map(({ id }) => ({ id, name: null })),
      at,
    );
    expect(await reasons.offers(stringing.id)).toBe(true);
    const chewed = (await reasons.list()).find(({ name }) => name === 'Chewed by a cat');
    expect(chewed?.archived).toBe(true);
  });

  it('refuses a reason without a name, an unknown one and one listed twice, changing nothing', async () => {
    const before = await reasons.list();
    const id = before[0]?.id ?? '';
    await expect(reasons.replace([{ name: null }], at)).rejects.toMatchObject({ code: 'nameless' });
    await expect(
      reasons.replace([{ id: '00000000-0000-4000-8000-000000000000', name: 'x' }], at),
    ).rejects.toMatchObject({ code: 'unknown' });
    await expect(
      reasons.replace(
        [
          { id, name: null },
          { id, name: null },
        ],
        at,
      ),
    ).rejects.toMatchObject({ code: 'repeated' });
    expect(await reasons.list()).toEqual(before);
  });
});

describe('the reason on a run', () => {
  it('is kept, read back and taken off', async () => {
    const id = await settled({ [seeded.parts.handle]: 4 });
    expect((await runs.get(id))?.rejectReasonId).toBeUndefined();
    const reasonId = (await reasons.list())[0]?.id ?? '';
    await runs.setRejectReason(id, reasonId);
    expect((await runs.get(id))?.rejectReasonId).toBe(reasonId);
    await runs.setRejectReason(id, null);
    expect((await runs.get(id))?.rejectReasonId).toBeUndefined();
  });

  it('lists only the runs with rejects', async () => {
    await settled({});
    const id = await settled({ [seeded.parts.handle]: 1 });
    const listed = await runs.list({ rejected: true, limit: 10 });
    expect(listed.map((run) => run.id)).toEqual([id]);
  });

  it('reads the settled runs of the period with their plate and filaments', async () => {
    await settled({}, { day: new Date('2026-10-01T10:00:00Z') });
    await settled({ [seeded.parts.handle]: 3 }, { filamentIds: ['7', '9'] });
    const stats = rejectStats(await runs.rejectRuns(new Date('2026-12-01T00:00:00Z')));
    expect(stats).toMatchObject({ prints: 1, parts: 4, rejected: 3 });
    expect(stats.printers[0]?.id).toBe(ginger);
    expect(stats.plates[0]?.id).toBe(seeded.plates.handles);
    expect(stats.filaments.map(({ id }) => id)).toEqual(['7', '9']);
  });
});
