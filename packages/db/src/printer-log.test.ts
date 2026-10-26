import { randomBytes } from 'node:crypto';
import type { PrinterWarning } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrinterLogRepository } from './printer-log.ts';
import { PrinterRepository } from './printers.ts';
import { createTestDatabase, type TestDatabase } from './test-db.ts';

let test: TestDatabase;
let log: PrinterLogRepository;
let printers: PrinterRepository;
let mittens: string;
let socks: string;

const at = (time: string) => new Date(`2026-10-27T${time}:00Z`);

const hotDriver: PrinterWarning = {
  condition: 'driver_overheating',
  subject: 'stepper_x',
  severity: 'warning',
  message: null,
  value: null,
};

beforeAll(async () => {
  test = await createTestDatabase();
  log = new PrinterLogRepository(test.db);
  printers = new PrinterRepository(test.db, randomBytes(32));
  const create = (name: string) =>
    printers.create({ name, adapter: 'moonraker', baseUrl: 'http://cat.local', apiKey: null });
  mittens = (await create('Mittens')).id;
  socks = (await create('Socks')).id;
});

afterAll(async () => {
  await test?.drop();
});

describe('PrinterLogRepository', () => {
  it('records warnings, lists them newest first and pages through them', async () => {
    const first = await log.add(mittens, hotDriver, at('10:00'));
    const second = await log.add(
      mittens,
      {
        condition: 'klipper_shutdown',
        subject: null,
        severity: 'critical',
        message: "MCU 'mcu' shutdown: Timer too close",
        value: null,
      },
      at('11:00'),
    );
    await log.add(
      socks,
      { ...hotDriver, condition: 'host_overheating', subject: null, value: 82.5 },
      at('10:30'),
    );

    const listed = await log.list(mittens, { limit: 10 });
    expect(listed.map((entry) => entry.id)).toEqual([second, first]);
    expect(listed[1]).toEqual({
      ...hotDriver,
      id: first,
      printerId: mittens,
      raisedAt: at('10:00'),
      clearedAt: null,
    });
    expect((await log.list(mittens, { limit: 1, before: second })).map((e) => e.id)).toEqual([
      first,
    ]);
    expect((await log.list(socks, { limit: 10 }))[0]?.value).toBe(82.5);
  });

  it('clears an entry once and lists only open ones as open', async () => {
    const id = await log.add(socks, hotDriver, at('12:00'));
    await log.clear(id, at('12:10'));
    await log.clear(id, at('12:20'));
    const entry = (await log.list(socks, { limit: 10 })).find((candidate) => candidate.id === id);
    expect(entry?.clearedAt).toEqual(at('12:10'));
    expect((await log.open()).map((open) => open.id)).not.toContain(id);
    expect((await log.open()).every((open) => open.clearedAt === null)).toBe(true);
  });

  it('forgets the log of a deleted printer', async () => {
    await printers.delete(socks);
    expect(await log.list(socks, { limit: 10 })).toEqual([]);
    expect((await log.open()).every((open) => open.printerId === mittens)).toBe(true);
  });
});
