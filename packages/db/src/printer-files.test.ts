import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrinterFileRepository } from './printer-files.ts';
import { PrinterRepository } from './printers.ts';
import { createTestDatabase, createTestFiles, type TestDatabase } from './test-db.ts';

let database: TestDatabase;
let storage: Awaited<ReturnType<typeof createTestFiles>>;
let repository: PrinterFileRepository;
let luna: string;

const when = new Date('2026-11-05T09:00:00.000Z');

function file(path: string) {
  return {
    path,
    versionId: null,
    plateId: null,
    sha256: 'a'.repeat(64),
    sizeBytes: 123,
    modifiedAt: when,
    origin: 'uploaded' as const,
  };
}

beforeAll(async () => {
  database = await createTestDatabase();
  repository = new PrinterFileRepository(database.db);
  storage = await createTestFiles(database.db);
  const printers = new PrinterRepository(database.db, randomBytes(32), storage.files);
  luna = (
    await printers.create({
      name: 'Luna',
      adapter: 'moonraker',
      baseUrl: 'http://127.0.0.1:1',
      apiKey: null,
    })
  ).id;
});

afterAll(async () => {
  await storage.remove();
  await database.drop();
});

describe('PrinterFileRepository', () => {
  it('records a file and replaces the row at that path', async () => {
    await repository.record(luna, file('Cat Café/wand.gcode'), when);
    await repository.record(luna, { ...file('Cat Café/wand.gcode'), sizeBytes: 456 }, when);
    expect(await repository.forPrinter(luna)).toEqual([
      { ...file('Cat Café/wand.gcode'), sizeBytes: 456 },
    ]);
    expect(await repository.paths(luna)).toEqual(new Set(['Cat Café/wand.gcode']));
  });

  it("keeps a printer's files apart", async () => {
    expect(await repository.forPrinter('00000000-0000-4000-8000-000000000000')).toEqual([]);
  });
});
