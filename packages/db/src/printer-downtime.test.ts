import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrinterDowntimeRepository } from './printer-downtime.ts';
import { PrinterRepository } from './printers.ts';
import {
  createTestDatabase,
  createTestFiles,
  type TestDatabase,
  type TestFiles,
} from './test-db.ts';

let test: TestDatabase;
let storage: TestFiles;
let downtime: PrinterDowntimeRepository;
let tiger: string;
let luna: string;

beforeAll(async () => {
  test = await createTestDatabase();
  storage = await createTestFiles(test.db);
  downtime = new PrinterDowntimeRepository(test.db);
  const printers = new PrinterRepository(test.db, randomBytes(32), storage.files);
  const create = async (name: string) =>
    (
      await printers.create({
        name,
        adapter: 'moonraker',
        baseUrl: 'http://cat.local',
        apiKey: null,
      })
    ).id;
  tiger = await create('Tiger');
  luna = await create('Luna');
});

afterAll(async () => {
  await test?.drop();
  await storage?.remove();
});

describe('PrinterDowntimeRepository', () => {
  it('opens a span once per printer and kind, and closes it', async () => {
    await downtime.begin(tiger, 'offline', new Date('2026-12-01T10:00:00Z'));
    // A second begin of the same open span changes nothing.
    await downtime.begin(tiger, 'offline', new Date('2026-12-01T10:05:00Z'));
    await downtime.begin(tiger, 'out_of_service', new Date('2026-12-01T10:10:00Z'));
    await downtime.begin(luna, 'error', new Date('2026-12-01T11:00:00Z'));

    expect(
      (await downtime.open()).toSorted((a, b) => a.started.getTime() - b.started.getTime()),
    ).toEqual([
      { printerId: tiger, kind: 'offline', started: new Date('2026-12-01T10:00:00Z') },
      { printerId: tiger, kind: 'out_of_service', started: new Date('2026-12-01T10:10:00Z') },
      { printerId: luna, kind: 'error', started: new Date('2026-12-01T11:00:00Z') },
    ]);

    await downtime.end(tiger, 'offline', new Date('2026-12-01T12:00:00Z'));
    // Ending a span that is not open changes nothing.
    await downtime.end(luna, 'offline', new Date('2026-12-01T12:00:00Z'));
    expect((await downtime.open()).map((span) => [span.printerId, span.kind])).toEqual(
      expect.arrayContaining([
        [tiger, 'out_of_service'],
        [luna, 'error'],
      ]),
    );
    expect(await downtime.open()).toHaveLength(2);

    // After the first span ended, the same kind opens a new one.
    await downtime.begin(tiger, 'offline', new Date('2026-12-02T08:00:00Z'));
    const spans = await test.db
      .selectFrom('printer_downtime')
      .select(['kind', 'started_at', 'ended_at'])
      .where('printer_id', '=', tiger)
      .where('kind', '=', 'offline')
      .orderBy('started_at')
      .execute();
    expect(spans).toEqual([
      {
        kind: 'offline',
        started_at: new Date('2026-12-01T10:00:00Z'),
        ended_at: new Date('2026-12-01T12:00:00Z'),
      },
      { kind: 'offline', started_at: new Date('2026-12-02T08:00:00Z'), ended_at: null },
    ]);
  });
});
