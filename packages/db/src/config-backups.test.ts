import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import {
  CONFIG_FILE_MAX_BYTES,
  type ConfigFileVersion,
  FakeClock,
  sha256Hex,
} from '@plastic-barrel/core';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CONFIG_KIND, ConfigBackupRepository } from './config-backups.ts';
import { FILE_GRACE_MS, FileStorageError } from './files/index.ts';
import { migrateTo, migrateToLatest } from './migrations.ts';
import { PrinterLogRepository } from './printer-log.ts';
import { PrinterRepository } from './printers.ts';
import {
  createTestDatabase,
  createTestFiles,
  type TestDatabase,
  type TestFiles,
} from './test-db.ts';

const now = new Date('2026-10-26T12:00:00Z');

let test: TestDatabase;
let storage: TestFiles;
const clock = new FakeClock(new Date('2026-10-27T00:00:00Z'));
let backups: ConfigBackupRepository;
let printers: PrinterRepository;
let log: PrinterLogRepository;

const at = (time: string) => new Date(`2026-10-27T${time}:00Z`);
const modified = new Date('2026-10-26T07:33:20Z');

async function version(path: string, content: string | null): Promise<ConfigFileVersion> {
  return content === null
    ? { path, sha256: null, content: null, sizeBytes: null, modifiedAt: null }
    : {
        path,
        sha256: await sha256Hex(content),
        content,
        sizeBytes: Buffer.byteLength(content),
        modifiedAt: modified,
      };
}

async function printer(name: string): Promise<string> {
  const created = await printers.create({
    name,
    adapter: 'moonraker',
    baseUrl: 'http://cat.local',
    apiKey: null,
  });
  return created.id;
}

async function fileCount(): Promise<number> {
  const row = await test.db
    .selectFrom('stored_files')
    .select((eb) => eb.fn.countAll<number>().as('n'))
    .executeTakeFirstOrThrow();
  return Number(row.n);
}

/** The files the printer's versions hold, by hash. */
async function heldBy(printerId: string): Promise<string[]> {
  const rows = await sql<{ sha256: string }>`
    select distinct u.sha256 from file_usage u
    join config_versions v on u.ref_id = v.id::text
    where u.consumer = 'config_version' and u.role = 'content' and v.printer_id = ${printerId}
    order by u.sha256`.execute(test.db);
  return rows.rows.map((row) => row.sha256);
}

async function stored(sha256: string): Promise<boolean> {
  return (await storage.files.stat(sha256)) !== null;
}

beforeAll(async () => {
  test = await createTestDatabase();
  storage = await createTestFiles(test.db, { clock });
  backups = new ConfigBackupRepository(test.db, storage.files);
  printers = new PrinterRepository(test.db, randomBytes(32), storage.files);
  log = new PrinterLogRepository(test.db);
});

afterAll(async () => {
  await test?.drop();
  await storage?.remove();
});

describe('ConfigBackupRepository', () => {
  it('stores versions, lists them per file newest first and reads one back', async () => {
    const mittens = await printer('Mittens');
    expect(await backups.latest(mittens)).toEqual(new Map());

    await backups.save(
      mittens,
      at('08:00'),
      [await version('printer.cfg', 'a\n'), await version('macros.cfg', 'm\n')],
      50,
    );
    await backups.save(
      mittens,
      at('09:00'),
      [await version('printer.cfg', 'b\n'), await version('macros.cfg', null)],
      50,
    );

    expect(await backups.latest(mittens)).toEqual(
      new Map([
        ['printer.cfg', await sha256Hex('b\n')],
        ['macros.cfg', null],
      ]),
    );
    const files = await backups.files(mittens);
    expect(files.map((file) => file.path)).toEqual(['macros.cfg', 'printer.cfg']);
    const printerCfg = files[1]?.versions ?? [];
    expect(printerCfg.map((entry) => entry.takenAt)).toEqual([at('09:00'), at('08:00')]);
    expect(printerCfg[0]).toEqual({
      id: expect.any(Number),
      path: 'printer.cfg',
      takenAt: at('09:00'),
      removed: false,
      sizeBytes: 2,
      modifiedAt: modified,
    });
    expect(files[0]?.versions[0]).toMatchObject({ removed: true, sizeBytes: null });

    const latest = printerCfg[0]?.id ?? 0;
    expect(await backups.version(mittens, latest)).toMatchObject({
      path: 'printer.cfg',
      content: 'b\n',
    });
    expect(await backups.version(mittens, files[0]?.versions[0]?.id ?? 0)).toMatchObject({
      removed: true,
      content: null,
    });
  });

  it('keeps one copy of the same content and never shows a version to another printer', async () => {
    const socks = await printer('Socks');
    const tiger = await printer('Tiger');
    const before = await fileCount();
    await backups.save(socks, at('08:00'), [await version('a.cfg', 'purr\n')], 50);
    await backups.save(socks, at('09:00'), [await version('b.cfg', 'purr\n')], 50);
    expect(await fileCount()).toBe(before + 1);

    const id = (await backups.files(socks))[0]?.versions[0]?.id ?? 0;
    expect(await backups.version(tiger, id)).toBeNull();
    expect(await backups.version(socks, 999_999)).toBeNull();
  });

  it('keeps the newest versions of each file and releases content nothing uses', async () => {
    const lynx = await printer('Lynx');
    for (const [hour, content] of ['a', 'b', 'c', 'd'].entries()) {
      await backups.save(lynx, at(`1${hour}:00`), [await version('printer.cfg', content)], 50);
    }
    clock.advance(FILE_GRACE_MS + 1000);
    await backups.save(lynx, at('15:00'), [await version('other.cfg', 'x')], 2);
    const files = await backups.files(lynx);
    expect(files.map((file) => [file.path, file.versions.length])).toEqual([
      ['other.cfg', 1],
      ['printer.cfg', 2],
    ]);
    const kept = await Promise.all(
      (files[1]?.versions ?? []).map((entry) => backups.version(lynx, entry.id)),
    );
    expect(kept.map((entry) => entry?.content)).toEqual(['d', 'c']);
    expect(await heldBy(lynx)).toHaveLength(3);
    expect(await stored(await sha256Hex('a'))).toBe(false);
    expect(await stored(await sha256Hex('b'))).toBe(false);
    expect(await stored(await sha256Hex('c'))).toBe(true);
  });

  it('keeps content that another printer still uses', async () => {
    const kit = await printer('Kit');
    const kat = await printer('Kat');
    await backups.save(kit, at('08:00'), [await version('printer.cfg', 'shared\n')], 50);
    await backups.save(kat, at('08:00'), [await version('printer.cfg', 'shared\n')], 50);
    clock.advance(FILE_GRACE_MS + 1000);
    await backups.save(kit, at('09:00'), [await version('printer.cfg', 'own\n')], 1);
    expect(await stored(await sha256Hex('shared\n'))).toBe(true);
    const katVersion = (await backups.files(kat))[0]?.versions[0]?.id ?? 0;
    expect((await backups.version(kat, katVersion))?.content).toBe('shared\n');
  });

  it('deletes the files of a printer with it and nothing else', async () => {
    const tom = await printer('Tom');
    const jerry = await printer('Jerry');
    await backups.save(
      tom,
      at('08:00'),
      [await version('printer.cfg', 'tom\n'), await version('shared.cfg', 'shared tom\n')],
      50,
    );
    await backups.save(jerry, at('08:00'), [await version('shared.cfg', 'shared tom\n')], 50);
    const keeper = await storage.files.put(Readable.from([Buffer.from('keeper')]), CONFIG_KIND);
    clock.advance(FILE_GRACE_MS + 1000);
    const photo = await storage.files.put(Readable.from([Buffer.from('photo')]), CONFIG_KIND);
    await test.db.transaction().execute((trx) =>
      storage.files.attach(trx, {
        sha256: photo.sha256,
        consumer: 'printer',
        refId: tom,
        role: 'photo',
      }),
    );
    clock.advance(FILE_GRACE_MS + 1000);

    await printers.archive(tom, { at: now });
    await printers.deleteArchived(tom, now);

    expect(await backups.files(tom)).toEqual([]);
    expect(await stored(await sha256Hex('tom\n'))).toBe(false);
    expect(await stored(photo.sha256)).toBe(false);
    // Another printer's use keeps its content; a file with no use at all is not this delete's to take.
    expect(await stored(await sha256Hex('shared tom\n'))).toBe(true);
    expect(await stored(keeper.sha256)).toBe(true);
    expect(await heldBy(tom)).toEqual([]);
  });

  it('writes nothing when the file store refuses a content', async () => {
    const own = await createTestFiles(test.db, {
      freeBytes: 0,
      policy: { backendFor: async () => 'disk' },
    });
    try {
      const full = new ConfigBackupRepository(test.db, own.files);
      const felix = await printer('Felix the Full');
      const before = await fileCount();
      const refused = await full
        .save(
          felix,
          at('08:00'),
          [await version('a.cfg', 'meow\n'), await version('b.cfg', 'purr\n')],
          50,
        )
        .catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(FileStorageError);
      expect((refused as FileStorageError).code).toBe('storage_full');
      expect(await backups.files(felix)).toEqual([]);
      expect(await fileCount()).toBe(before);
    } finally {
      await own.remove();
    }
  });

  it('raises file_missing when the bytes of a version are gone', async () => {
    {
      const gone = backups;
      const nala = await printer('Nala');
      await gone.save(nala, at('08:00'), [await version('printer.cfg', 'lost\n')], 50);
      const id = (await gone.files(nala))[0]?.versions[0]?.id ?? 0;
      expect((await gone.version(nala, id))?.content).toBe('lost\n');
      await test.db
        .deleteFrom('stored_file_bytes')
        .where('sha256', '=', await sha256Hex('lost\n'))
        .execute();
      await expect(gone.version(nala, id)).rejects.toMatchObject({ code: 'file_missing' });
    }
  });

  it('stores a file of the largest size read whose bad bytes became replacement characters', async () => {
    const mittens = await printer('Marmalade');
    // Every byte of a Latin-1 file is invalid UTF-8; each turns into three bytes once decoded.
    const content = '\uFFFD'.repeat(CONFIG_FILE_MAX_BYTES);
    await backups.save(mittens, at('08:00'), [await version('macros.cfg', content)], 50);
    const [file] = await backups.files(mittens);
    expect((await backups.version(mittens, file?.versions[0]?.id ?? 0))?.content).toBe(content);
  });

  it('accepts only text for a configuration file', () => {
    expect(CONFIG_KIND.detect(Buffer.from('[stepper_x]\n'))).toBe('text/plain; charset=utf-8');
    expect(CONFIG_KIND.detect(Buffer.from([0x61, 0x00, 0x62]))).toBeNull();
    expect(CONFIG_KIND.detect(Buffer.from([0xff, 0xfe, 0x41]))).toBeNull();
  });
});

describe('PrinterLogRepository.addEvent', () => {
  it('logs a configuration change as a moment that never counts as open', async () => {
    const felix = await printer('Felix');
    const id = await log.addEvent(
      felix,
      { condition: 'config_changed', subject: 'printer.cfg, macros.cfg' },
      at('10:00'),
    );
    expect(await log.list(felix, { limit: 10 })).toEqual([
      {
        id,
        printerId: felix,
        condition: 'config_changed',
        subject: 'printer.cfg, macros.cfg',
        severity: 'info',
        message: null,
        value: null,
        raisedAt: at('10:00'),
        clearedAt: at('10:00'),
        via: null,
        failed: false,
      },
    ]);
    expect((await log.open()).map((entry) => entry.id)).not.toContain(id);
  });
});

describe('migration 0018', () => {
  it('migrates down and up again, dropping the log events the old log cannot hold', async () => {
    const own = await createTestDatabase();
    try {
      const ownFiles = await createTestFiles(own.db);
      const ownPrinters = new PrinterRepository(own.db, randomBytes(32), ownFiles.files);
      const id = (
        await ownPrinters.create({
          name: 'Simba',
          adapter: 'moonraker',
          baseUrl: 'http://cat.local',
          apiKey: null,
        })
      ).id;
      await new PrinterLogRepository(own.db).addEvent(
        id,
        { condition: 'config_changed', subject: 'printer.cfg' },
        at('10:00'),
      );
      await migrateTo(own.db, '0016-on-my-way');
      expect(await own.db.selectFrom('printer_log').selectAll().execute()).toEqual([]);
      await migrateToLatest(own.db);
      expect(await new ConfigBackupRepository(own.db, ownFiles.files).files(id)).toEqual([]);
      await ownFiles.remove();
    } finally {
      await own.drop();
    }
  });
});
