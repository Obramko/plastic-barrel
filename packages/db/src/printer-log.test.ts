import { randomBytes } from 'node:crypto';
import type { PrinterWarning } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AccountRepository } from './accounts.ts';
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
  storage = await createTestFiles(test.db);
  printers = new PrinterRepository(test.db, randomBytes(32), storage.files);
  const create = (name: string) =>
    printers.create({ name, adapter: 'moonraker', baseUrl: 'http://cat.local', apiKey: null });
  mittens = (await create('Mittens')).id;
  socks = (await create('Socks')).id;
});

afterAll(async () => {
  await test?.drop();
  await storage?.remove();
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
      via: null,
      failed: false,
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

  it('clearing a warning clears its open twins: the same printer, condition and subject', async () => {
    // A measurement recorded twice opened the same bed warning twice; closing the one the farm
    // tracks must not leave the other open, to come back after a restart.
    const bed: PrinterWarning = {
      condition: 'bed_out_of_level',
      subject: 'quick',
      severity: 'warning',
      message: '1.22 mm over 1 mm',
      value: 1.22,
    };
    const first = await log.add(mittens, bed, at('08:37'));
    const twin = await log.add(mittens, bed, at('08:37'));
    const controlled = await log.add(mittens, { ...bed, subject: 'controlled' }, at('08:40'));
    const onSocks = await log.add(socks, bed, at('08:37'));
    await log.clear(twin, at('11:36'));
    const entries = await log.list(mittens, { limit: 50 });
    expect(entries.find((entry) => entry.id === first)?.clearedAt).toEqual(at('11:36'));
    expect(entries.find((entry) => entry.id === twin)?.clearedAt).toEqual(at('11:36'));
    const open = (await log.open()).map((entry) => entry.id);
    expect(open).toContain(controlled);
    expect(open).toContain(onSocks);
    expect(open).not.toContain(first);
    await log.clear(controlled, at('11:40'));
    await log.clear(onSocks, at('11:40'));
  });

  it('revises an open entry and leaves a closed one alone', async () => {
    const bed: PrinterWarning = {
      condition: 'bed_out_of_level',
      subject: 'quick',
      severity: 'warning',
      message: '0.67 mm over 0.5 mm',
      value: 0.67,
    };
    const open = await log.add(mittens, bed, at('13:00'));
    await log.revise(open, { subject: 'controlled', message: '0.67 mm over 0.6 mm' });
    const closed = await log.add(mittens, bed, at('13:10'));
    await log.clear(closed, at('13:20'));
    await log.revise(closed, { subject: 'controlled' });
    const entries = await log.list(mittens, { limit: 50 });
    expect(entries.find((entry) => entry.id === open)).toMatchObject({
      subject: 'controlled',
      message: '0.67 mm over 0.6 mm',
      value: 0.67,
      clearedAt: null,
    });
    expect(entries.find((entry) => entry.id === closed)?.subject).toBe('quick');
    expect((await log.open()).find((entry) => entry.id === open)?.subject).toBe('controlled');
    await log.clear(open, at('13:30'));
  });

  it('writes an event that lasted from one time to another', async () => {
    const id = await log.addEvent(
      mittens,
      { condition: 'paused', subject: 'runout' },
      at('14:20'),
      at('14:35'),
    );
    const entries = await log.list(mittens, { limit: 50 });
    expect(entries.find((entry) => entry.id === id)).toMatchObject({
      condition: 'paused',
      subject: 'runout',
      severity: 'info',
      raisedAt: at('14:20'),
      clearedAt: at('14:35'),
    });
    expect((await log.open()).map((entry) => entry.id)).not.toContain(id);
  });

  it('pauses lists the ended pauses of some printers since a moment, oldest first', async () => {
    const day = (time: string) => new Date(`2026-10-29T${time}:00Z`);
    await log.addEvent(mittens, { condition: 'paused', subject: null }, day('05:00'), day('05:10'));
    await log.addEvent(socks, { condition: 'paused', subject: 'jam' }, day('07:00'), day('07:15'));
    await log.addEvent(
      mittens,
      { condition: 'paused', subject: 'runout' },
      day('06:27'),
      day('06:48'),
    );
    await log.addEvent(mittens, { condition: 'homed', subject: null }, day('06:30'));
    expect(await log.pauses([mittens, socks], day('06:00'))).toEqual([
      { printerId: mittens, from: day('06:27'), to: day('06:48'), cause: 'runout' },
      { printerId: socks, from: day('07:00'), to: day('07:15'), cause: 'jam' },
    ]);
    expect(await log.pauses([], day('06:00'))).toEqual([]);
  });

  it('an event keeps a message apart from its subject', async () => {
    const id = await log.addEvent(
      mittens,
      {
        condition: 'light_command',
        subject: 'Head off (idle; held by nobody): failed',
        message: 'Mittens is not responding',
      },
      at('15:00'),
    );
    const entry = (await log.list(mittens, { limit: 50 })).find((e) => e.id === id);
    expect(entry).toMatchObject({
      subject: 'Head off (idle; held by nobody): failed',
      message: 'Mittens is not responding',
    });
  });

  it('an event without a message stores null', async () => {
    const id = await log.addEvent(
      mittens,
      { condition: 'light_command', subject: 'Head off (idle; held by nobody): done' },
      at('15:05'),
    );
    const entry = (await log.list(mittens, { limit: 50 })).find((e) => e.id === id);
    expect(entry?.message).toBeNull();
  });

  it('forgets the log of a deleted printer', async () => {
    await printers.archive(socks, { at: now });
    expect(await printers.deleteArchived(socks, now)).toBe('deleted');
    expect(await log.list(socks, { limit: 10 })).toEqual([]);
    expect((await log.open()).every((open) => open.printerId === mittens)).toBe(true);
  });

  it('open() skips warnings of archived printers', async () => {
    const tabby = (
      await printers.create({
        name: 'Tabby',
        adapter: 'moonraker',
        baseUrl: 'http://tabby.local',
        apiKey: null,
      })
    ).id;
    const id = await log.add(tabby, hotDriver, at('15:00'));
    expect((await log.open()).map((entry) => entry.id)).toContain(id);
    await test.db
      .updateTable('printers')
      .set({ archived_at: at('15:30') })
      .where('id', '=', tabby)
      .execute();
    expect((await log.open()).map((entry) => entry.id)).not.toContain(id);
  });
  it("keeps a person's action with where it came from, and extends repeated presses", async () => {
    const bob = (await new AccountRepository(test.db, () => []).createUser('bob', 'hash', [])).id;
    const by = { userId: bob, via: 'kiosk' as const };
    const first = await log.addEvent(
      mittens,
      { condition: 'moved', subject: 'bob', message: 'X +10', by },
      at('15:00'),
    );
    await log.addEvent(
      mittens,
      { condition: 'macro', subject: 'bob', message: 'Unknown command', by, failed: true },
      at('15:00'),
    );
    expect(await log.recentByPerson(mittens, 'moved', bob, at('14:59'))).toEqual({
      id: first,
      message: 'X +10',
      value: null,
    });
    expect(await log.recentByPerson(mittens, 'moved', bob, at('15:01'))).toBeNull();
    expect(await log.recentByPerson(mittens, 'macro', bob, at('14:59'))).toBeNull();
    await log.extendEvent(first, { message: 'X +20', value: null }, at('15:01'));
    const entries = await log.list(mittens, { limit: 10 });
    expect(entries.find((entry) => entry.id === first)).toMatchObject({
      message: 'X +20',
      via: 'kiosk',
      failed: false,
      clearedAt: at('15:01'),
    });
    expect(entries.find((entry) => entry.condition === 'macro')).toMatchObject({ failed: true });
  });

  it('lists only the entries of one event, and only those that did not fail', async () => {
    const by = { userId: null, via: 'web' as const };
    const event = (message: string, failed: boolean) => ({
      condition: 'screws_measured' as const,
      subject: 'bob',
      message,
      by,
      failed,
    });
    await log.addEvent(mittens, event('all level within 0.05 mm', false), at('16:00'));
    await log.addEvent(mittens, event('Must home axis first', true), at('16:05'));
    await log.addEvent(mittens, { condition: 'homed', subject: 'bob', by }, at('16:06'));
    const measured = await log.list(mittens, {
      limit: 1,
      condition: 'screws_measured',
      failed: false,
    });
    expect(measured.map((entry) => entry.message)).toEqual(['all level within 0.05 mm']);
    const any = await log.list(mittens, { limit: 5, condition: 'screws_measured' });
    expect(any.map((entry) => entry.failed)).toEqual([true, false]);
  });

  it('gives one entry of a printer, and the stops between two times', async () => {
    const [luna, tiger] = (await Promise.all(
      ['Luna', 'Tiger'].map(
        async (name) =>
          (
            await printers.create({
              name,
              adapter: 'moonraker',
              baseUrl: 'http://cat.local',
              apiKey: null,
            })
          ).id,
      ),
    )) as [string, string];
    const stop = (condition: 'klipper_shutdown' | 'klipper_error', message: string | null) => ({
      condition,
      subject: null,
      severity: 'critical' as const,
      message,
      value: null,
    });
    // Closed at once: an open warning of one kind stands once per printer.
    const add = async (printerId: string, warning: PrinterWarning, time: string) => {
      const id = await log.add(printerId, warning, at(time));
      await log.clear(id, at(time));
      return id;
    };
    const first = await add(luna, stop('klipper_shutdown', 'Lost'), '18:00');
    const second = await add(tiger, stop('klipper_error', 'Lost too'), '18:01');
    await add(tiger, stop('klipper_error', null), '18:01');
    await add(tiger, hotDriver, '18:01');
    await add(tiger, stop('klipper_shutdown', 'Later'), '18:02');

    expect(await log.get(luna, first)).toMatchObject({ id: first, message: 'Lost' });
    expect(await log.get(tiger, first)).toBeNull();
    const ids = async (...args: Parameters<typeof log.stops>) =>
      (await log.stops(...args)).map((entry) => entry.id);
    expect(await ids(at('18:00'), at('18:01'))).toEqual([first, second]);
    expect(await ids(at('18:00'), at('18:01'), [tiger])).toEqual([second]);
    expect(await ids(at('18:00'), at('18:01'), [])).toEqual([]);
  });

  it('keeps one open entry for what lasts, and closes it once', async () => {
    const rows = async () =>
      (await log.list(smudge, { limit: 10 })).map((entry) => [
        entry.subject,
        entry.raisedAt,
        entry.clearedAt,
      ]);
    const smudge = (
      await printers.create({
        name: 'Smudge',
        adapter: 'moonraker',
        baseUrl: 'http://cat.local',
        apiKey: null,
      })
    ).id;
    await log.setStretch(smudge, 'needs_check', null, at('08:00'));
    expect(await rows()).toEqual([]);
    await log.setStretch(smudge, 'needs_check', { subject: 'restart' }, at('09:00'));
    await log.setStretch(smudge, 'needs_check', { subject: 'restart' }, at('09:30'));
    expect(await rows()).toEqual([['restart', at('09:00'), null]]);
    expect((await log.open()).filter((entry) => entry.printerId === smudge)).toEqual([]);
    await log.setStretch(smudge, 'needs_check', { subject: 'print_failed' }, at('10:00'));
    await log.setStretch(smudge, 'offline', null, at('10:30'));
    await log.setStretch(smudge, 'needs_check', null, at('11:00'));
    await log.setStretch(smudge, 'needs_check', null, at('12:00'));
    expect(await rows()).toEqual([
      ['print_failed', at('10:00'), at('11:00')],
      ['restart', at('09:00'), at('10:00')],
    ]);
  });

  it('reads what lasted into a range and the events inside it', async () => {
    const tiger = (
      await printers.create({
        name: 'Patches',
        adapter: 'moonraker',
        baseUrl: 'http://cat.local',
        apiKey: null,
      })
    ).id;
    await log.setStretch(tiger, 'offline', { subject: null }, at('06:00'));
    await log.setStretch(tiger, 'offline', null, at('07:00'));
    await log.addEvent(tiger, { condition: 'paused', subject: 'jam' }, at('07:30'), at('09:00'));
    await log.setStretch(tiger, 'needs_check', { subject: 'restart' }, at('10:00'));
    expect(await log.stretches([tiger], at('08:00'), at('12:00'))).toEqual([
      { printerId: tiger, condition: 'paused', subject: 'jam', from: at('07:30'), to: at('09:00') },
      {
        printerId: tiger,
        condition: 'needs_check',
        subject: 'restart',
        from: at('10:00'),
        to: null,
      },
    ]);
    expect(await log.stretches([tiger], at('06:30'), at('07:10'))).toHaveLength(1);

    await log.addEvent(tiger, { condition: 'klipper_restart', subject: 'ann' }, at('08:10'));
    await log.addEvent(
      tiger,
      { condition: 'klipper_restart', subject: 'bob', failed: true },
      at('08:20'),
    );
    await log.addEvent(tiger, { condition: 'homed', subject: 'ann' }, at('08:30'));
    expect(await log.events([tiger], ['klipper_restart'], at('08:00'), at('09:00'))).toEqual([
      { printerId: tiger, condition: 'klipper_restart', subject: 'ann', at: at('08:10') },
    ]);
  });
});
