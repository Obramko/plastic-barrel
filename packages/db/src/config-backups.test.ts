import { randomBytes } from 'node:crypto';
import { type ConfigFileVersion, sha256Hex } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ConfigBackupRepository } from './config-backups.ts';
import { migrateTo, migrateToLatest } from './migrations.ts';
import { PrinterLogRepository } from './printer-log.ts';
import { PrinterRepository } from './printers.ts';
import { createTestDatabase, type TestDatabase } from './test-db.ts';

let test: TestDatabase;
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

async function blobCount(): Promise<number> {
  const row = await test.db
    .selectFrom('config_blobs')
    .select((eb) => eb.fn.countAll<number>().as('n'))
    .executeTakeFirstOrThrow();
  return Number(row.n);
}

beforeAll(async () => {
  test = await createTestDatabase();
  backups = new ConfigBackupRepository(test.db);
  printers = new PrinterRepository(test.db, randomBytes(32));
  log = new PrinterLogRepository(test.db);
});

afterAll(async () => {
  await test?.drop();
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
    const before = await blobCount();
    await backups.save(socks, at('08:00'), [await version('a.cfg', 'purr\n')], 50);
    await backups.save(socks, at('09:00'), [await version('b.cfg', 'purr\n')], 50);
    expect(await blobCount()).toBe(before + 1);

    const id = (await backups.files(socks))[0]?.versions[0]?.id ?? 0;
    expect(await backups.version(tiger, id)).toBeNull();
    expect(await backups.version(socks, 999_999)).toBeNull();
  });

  it('keeps the newest versions of each file and drops content nothing uses', async () => {
    const lynx = await printer('Lynx');
    for (const [hour, content] of ['a', 'b', 'c', 'd'].entries()) {
      await backups.save(lynx, at(`1${hour}:00`), [await version('printer.cfg', content)], 50);
    }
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
    const hashes = await test.db
      .selectFrom('config_blobs')
      .select('sha256')
      .where('printer_id', '=', lynx)
      .execute();
    expect(hashes).toHaveLength(3);
  });

  it('deletes the copies with their printer', async () => {
    const tom = await printer('Tom');
    await backups.save(tom, at('08:00'), [await version('printer.cfg', 'tom\n')], 50);
    await printers.delete(tom);
    expect(await backups.files(tom)).toEqual([]);
    const left = await test.db
      .selectFrom('config_blobs')
      .select('sha256')
      .where('printer_id', '=', tom)
      .execute();
    expect(left).toEqual([]);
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
      },
    ]);
    expect((await log.open()).map((entry) => entry.id)).not.toContain(id);
  });
});

describe('migration 0018', () => {
  it('migrates down and up again, dropping the log events the old log cannot hold', async () => {
    const own = await createTestDatabase();
    try {
      const ownPrinters = new PrinterRepository(own.db, randomBytes(32));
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
      expect(await new ConfigBackupRepository(own.db).files(id)).toEqual([]);
    } finally {
      await own.drop();
    }
  });
});
