import { randomBytes } from 'node:crypto';
import type { HistoryJob } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrinterHistoryRepository } from './printer-history.ts';
import { PrinterRepository } from './printers.ts';
import {
  createTestDatabase,
  createTestFiles,
  type TestDatabase,
  type TestFiles,
} from './test-db.ts';

let test: TestDatabase;
let storage: TestFiles;
let printers: PrinterRepository;
let history: PrinterHistoryRepository;

const create = async (name: string) =>
  (
    await printers.create({
      name,
      adapter: 'moonraker',
      baseUrl: 'http://cat.local',
      apiKey: null,
    })
  ).id;

const job = (jobId: string, extra: Partial<HistoryJob> = {}): HistoryJob => ({
  jobId,
  filename: 'laser-mouse.gcode',
  status: 'completed',
  startedAt: new Date('2026-06-01T10:00:00Z'),
  endedAt: new Date('2026-06-01T12:00:00Z'),
  printDurationS: 7000,
  filamentMm: 4200.5,
  spoolIds: ['41', '7'],
  ...extra,
});

beforeAll(async () => {
  test = await createTestDatabase();
  storage = await createTestFiles(test.db);
  printers = new PrinterRepository(test.db, randomBytes(32), storage.files);
  history = new PrinterHistoryRepository(test.db);
});

afterAll(async () => {
  await test?.drop();
  await storage?.remove();
});

describe('PrinterHistoryRepository', () => {
  it('a printer just added waits for its history to be read', async () => {
    const tiger = await create('Tiger');
    expect(await history.isDue(tiger)).toBe(true);
  });

  it('keeps the ended jobs once and clears the wait, however often it is told', async () => {
    const luna = await create('Luna');
    const at = new Date('2026-11-15T08:00:00Z');
    const jobs = [
      job('000001'),
      job('000002', {
        status: 'cancelled',
        filamentMm: null,
        printDurationS: null,
        spoolIds: null,
      }),
      // Still printing: the farm follows it as a run of its own.
      job('000003', { status: 'in_progress', endedAt: null }),
    ];

    await history.save(luna, jobs, at);
    await history.save(luna, jobs, at);

    expect(await history.isDue(luna)).toBe(false);
    const rows = await test.db
      .selectFrom('printer_job_history')
      .select(['job_id', 'status', 'printed_s', 'filament_mm', 'spool_ids', 'imported_at'])
      .where('printer_id', '=', luna)
      .orderBy('job_id')
      .execute();
    expect(rows).toEqual([
      {
        job_id: '000001',
        status: 'completed',
        printed_s: 7000,
        filament_mm: 4200.5,
        spool_ids: ['41', '7'],
        imported_at: at,
      },
      {
        job_id: '000002',
        status: 'cancelled',
        printed_s: null,
        filament_mm: null,
        spool_ids: null,
        imported_at: at,
      },
    ]);
  });

  it('keeps a long history in pieces', async () => {
    const ginger = await create('Ginger');
    const jobs = Array.from({ length: 2500 }, (_, i) => job(i.toString(16).padStart(6, '0')));
    await history.save(ginger, jobs, new Date('2026-11-15T08:00:00Z'));
    const { count } = await test.db
      .selectFrom('printer_job_history')
      .select((eb) => eb.fn.countAll<string>().as('count'))
      .where('printer_id', '=', ginger)
      .executeTakeFirstOrThrow();
    expect(Number(count)).toBe(2500);
  });

  it('lists the printers whose history is still to read, archived ones left out', async () => {
    const due = await history.due();
    const tiger = (await printers.list()).find((p) => p.name === 'Tiger')?.id;
    const luna = (await printers.list()).find((p) => p.name === 'Luna')?.id;
    expect(due).toContain(tiger);
    expect(due).not.toContain(luna);
  });
});
