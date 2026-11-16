import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { copyFileRecords, PrinterFileRepository } from './printer-files.ts';
import { PrinterRepository } from './printers.ts';
import { createTestDatabase, createTestFiles, type TestDatabase } from './test-db.ts';

let database: TestDatabase;
let storage: Awaited<ReturnType<typeof createTestFiles>>;
let repository: PrinterFileRepository;
let printers: PrinterRepository;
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

async function add(name: string): Promise<string> {
  const printer = await printers.create({
    name,
    adapter: 'moonraker',
    baseUrl: 'http://127.0.0.1:1',
    apiKey: null,
  });
  return printer.id;
}

beforeAll(async () => {
  database = await createTestDatabase();
  repository = new PrinterFileRepository(database.db);
  storage = await createTestFiles(database.db);
  printers = new PrinterRepository(database.db, randomBytes(32), storage.files);
  luna = await add('Luna');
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

  it('records the one-off upload a file holds and hands it on with the folder', async () => {
    const upload = await database.db
      .insertInto('plate_uploads')
      .values({
        original_name: 'Keychain cat.gcode',
        source: 'browser',
        sent_by: null,
        slicer_endpoint_id: null,
        source_printer_id: null,
        source_path: null,
        sha256: 'b'.repeat(64),
        thumbnail_sha256: null,
        analysis: '{}',
        proposal: '{}',
        reasons: [],
        version_id: null,
        decided_at: null,
        decided_by: null,
        slicer_plate: null,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const oneOff = { ...file('One-off/Keychain cat.gcode'), uploadId: upload.id };
    await repository.record(luna, oneOff, when);
    expect(await repository.forPrinter(luna)).toContainEqual(oneOff);
    expect(await repository.forPrinter(luna)).toContainEqual({
      ...file('Cat Café/wand.gcode'),
      sizeBytes: 456,
    });
    const tiger = await add('Tiger');
    await copyFileRecords(database.db, luna, tiger);
    expect(await repository.forPrinter(tiger)).toContainEqual(oneOff);
    await repository.record(luna, { ...oneOff, uploadId: null }, when);
    expect(
      (await repository.forPrinter(luna)).find((r) => r.path === oneOff.path)?.uploadId,
    ).toBeUndefined();
  });

  it("keeps a printer's files apart", async () => {
    expect(await repository.forPrinter('00000000-0000-4000-8000-000000000000')).toEqual([]);
  });

  it('a printer sharing a folder reads and writes the records of its owner', async () => {
    const whiskers = await add('Whiskers');
    const tom = await add('Tom');
    await printers.update(tom, { filesFromPrinterId: whiskers });
    await repository.record(tom, file('wand.gcode'), when);
    expect(await repository.forPrinter(whiskers)).toEqual([file('wand.gcode')]);
    expect(await repository.forPrinter(tom)).toEqual([file('wand.gcode')]);
    expect(await repository.paths(tom)).toEqual(new Set(['wand.gcode']));
    await repository.forget(tom, 'wand.gcode');
    expect(await repository.forPrinter(whiskers)).toEqual([]);
  });

  it('the owner learns what a printer knew before it shared the folder', async () => {
    const whiskers = await add('Felix');
    const tom = await add('Socks');
    const later = new Date('2026-11-05T10:00:00.000Z');
    await repository.record(whiskers, file('both.gcode'), when);
    await repository.record(whiskers, file('owner.gcode'), when);
    await repository.record(tom, { ...file('both.gcode'), modifiedAt: later, sizeBytes: 9 }, when);
    await repository.record(tom, file('tom.gcode'), when);
    await printers.update(tom, { filesFromPrinterId: whiskers });
    expect(await repository.forPrinter(tom)).toEqual([
      { ...file('both.gcode'), modifiedAt: later, sizeBytes: 9 },
      file('owner.gcode'),
      file('tom.gcode'),
    ]);
  });

  it('a printer that stops sharing has its own records again', async () => {
    const whiskers = await add('Pumpkin');
    const tom = await add('Oscar');
    await repository.record(tom, file('tom.gcode'), when);
    await printers.update(tom, { filesFromPrinterId: whiskers });
    await repository.record(tom, file('shared.gcode'), when);
    await printers.update(tom, { filesFromPrinterId: null });
    expect(await repository.paths(tom)).toEqual(new Set(['tom.gcode']));
    expect(await repository.paths(whiskers)).toEqual(new Set(['shared.gcode', 'tom.gcode']));
  });
});
