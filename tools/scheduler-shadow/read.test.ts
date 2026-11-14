import { randomBytes } from 'node:crypto';
import {
  PlateRepository,
  PrinterRepository,
  PrintRunRepository,
  SchedulerDecisionLogRepository,
} from '@plastic-barrel/db';
import {
  createTestDatabase,
  createTestFiles,
  seedCatalog,
  type TestDatabase,
  type TestFiles,
} from '@plastic-barrel/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compareStarts, renderReport } from './compare.ts';
import { readShadow } from './read.ts';

let test: TestDatabase;
let storage: TestFiles;

beforeAll(async () => {
  test = await createTestDatabase();
  storage = await createTestFiles(test.db);
});

afterAll(async () => {
  await storage?.remove();
  await test?.drop();
});

const at = (time: string) => new Date(`2026-11-15T${time}Z`);

describe('readShadow', () => {
  it('reads the starts, the decisions before them and the names, on a synthetic farm', async () => {
    const seeded = await seedCatalog(test.db, storage.files);
    const plate = await new PlateRepository(test.db).get(seeded.plates.handles);
    const versionId = plate?.versions[0]?.id as string;
    const printers = new PrinterRepository(test.db, randomBytes(32), storage.files);
    const printer = async (name: string) =>
      (
        await printers.create({
          adapter: 'moonraker',
          name,
          baseUrl: `http://${name.toLowerCase()}.local`,
          apiKey: null,
        })
      ).id;
    const luna = await printer('Luna');
    const tiger = await printer('Tiger');
    await new SchedulerDecisionLogRepository(test.db).append([
      {
        printerId: luna,
        decidedAt: at('09:55:00'),
        mode: 'shadow',
        kind: 'start',
        reason: 'only_option',
        plateId: seeded.plates.handles,
        versionId,
        orderId: null,
        heatAt: at('10:00:00'),
        printAt: at('10:10:00'),
        endsAt: at('12:10:00'),
        awaitsConfirmation: false,
        explanation: ['Luna: wand handles, pre-heat at 10:00'],
      },
    ]);
    const runs = new PrintRunRepository(test.db);
    // Tiger's start lies after the range.
    for (const [printerId, printerName, time] of [
      [luna, 'Luna', '10:30:00'],
      [tiger, 'Tiger', '23:30:00'],
    ] as const) {
      await runs.create({
        printerId,
        printerName,
        versionId,
        source: 'manager',
        startedBy: null,
        path: null,
        state: 'printing',
        yields: {},
        allocation: [],
        slots: [],
        overrides: { block: null, overBudget: false },
        at: at(time),
      });
    }

    const data = await readShadow(test.db, { from: at('00:00:00'), to: at('12:00:00') });
    expect(data.starts).toEqual([
      expect.objectContaining({
        printerId: luna,
        printerName: 'Luna',
        at: at('10:30:00'),
        plateId: seeded.plates.handles,
        versionId,
      }),
    ]);
    expect(data.entries).toHaveLength(1);
    expect(data.names.plates.get(seeded.plates.handles)).toBe(plate?.name);
    const report = renderReport(
      compareStarts(data.starts, data.entries),
      data.names,
      (time) => time.toISOString(),
      { from: at('00:00:00'), to: at('12:00:00') },
    );
    expect(report).toContain('| same plate | 1 |');
  });
});
