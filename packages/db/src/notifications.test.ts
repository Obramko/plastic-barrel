import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AccountRepository } from './accounts.ts';
import { migrateToLatest } from './migrations.ts';
import { NotificationRepository } from './notifications.ts';
import { PrintBlockRepository } from './print-blocks.ts';
import { SystemStateRepository } from './system.ts';
import { createTestDatabase, insertOldUser, type TestDatabase } from './test-db.ts';

let test: TestDatabase;

beforeAll(async () => {
  test = await createTestDatabase();
});

afterAll(async () => {
  await test?.drop();
});

const at = (time: string) => new Date(`2026-10-26T${time}:00Z`);

describe('NotificationRepository', () => {
  let notifications: NotificationRepository;
  let mittens: string;
  let socks: string;

  beforeAll(async () => {
    const accounts = new AccountRepository(test.db, () => []);
    mittens = (await accounts.createUser('mittens', 'hash', ['viewer'])).id;
    socks = (await accounts.createUser('socks', 'hash', ['viewer'])).id;
    notifications = new NotificationRepository(test.db);
  });

  beforeEach(async () => {
    await notifications.deleteAll();
  });

  async function add(printerName: string, time: string) {
    return notifications.add({
      kind: 'print_finished',
      printerId: null,
      printerName,
      reason: null,
      createdAt: at(time),
    });
  }

  it('counts the open notifications and those raised since a time', async () => {
    await add('Mittens', '01:00');
    const later = await add('Socks', '03:00');
    await add('Tiger', '04:00');
    await notifications.close([later.id], 'resolved', at('04:30'));
    expect(await notifications.counts(at('02:00'))).toEqual({ open: 2, raisedSince: 2 });
  });

  it('lists what was held for the next shift in a span, open or closed', async () => {
    const hold = (time: string) =>
      notifications.add({
        kind: 'print_paused',
        printerId: null,
        printerName: 'Mittens',
        reason: null,
        createdAt: at(time),
        held: true,
      });
    await hold('01:00');
    const closed = await hold('03:00');
    const open = await hold('04:00');
    await add('Socks', '03:30');
    await hold('05:00');
    await notifications.close([closed.id], 'resumed', at('03:10'));
    const held = await notifications.heldBetween(at('02:00'), at('05:00'));
    expect(held.map((notification) => notification.id)).toEqual([closed.id, open.id]);
  });

  it('keeps the print block a notification is about', async () => {
    const block = await new PrintBlockRepository(test.db).create(
      {
        scope: { kind: 'farm' },
        note: 'neighbours sleep',
        timing: { kind: 'once', from: null, until: null },
        policy: {
          overrunMin: 0,
          preheatBeforeEndMin: 10,
          autoStartAfter: true,
          measurementsAllowed: false,
        },
        announce: { recipients: 'nobody', groupChats: false },
        setById: null,
        setBy: 'whiskers',
      },
      at('00:30'),
    );
    const set = await notifications.add({
      kind: 'print_block_set',
      printerId: null,
      printerName: '',
      reason: 'neighbours sleep',
      blockId: block.id,
      createdAt: at('01:00'),
    });
    const finished = await add('Mittens', '02:00');
    expect(set.blockId).toBe(block.id);
    expect(finished.blockId).toBeNull();
    const listed = await notifications.list({ userId: mittens, limit: 10, unreadOnly: false });
    expect(listed.map(({ id, blockId }) => ({ id, blockId }))).toEqual([
      { id: finished.id, blockId: null },
      { id: set.id, blockId: block.id },
    ]);
    const open = await notifications.open(['print_block_set', 'print_finished']);
    expect(open.map(({ id, blockId }) => ({ id, blockId }))).toEqual([
      { id: set.id, blockId: block.id },
      { id: finished.id, blockId: null },
    ]);
  });

  it('old notifications have null recipients and reach everyone', async () => {
    const plain = await add('Mittens', '01:00');
    expect(plain).toMatchObject({ recipientIds: null, toGroupChats: true, toPrivateChats: true });
    for (const userId of [mittens, socks]) {
      expect(await notifications.countUnread(userId)).toBe(1);
    }
  });

  it('keeps a notification out of private chats when asked', async () => {
    const added = await notifications.add({
      kind: 'printer_warning',
      printerId: null,
      printerName: 'Mittens',
      reason: null,
      toPrivateChats: false,
      createdAt: at('02:00'),
    });
    expect(added.toPrivateChats).toBe(false);
    expect(await notifications.list({ userId: mittens, limit: 10, unreadOnly: false })).toEqual([
      expect.objectContaining({ id: added.id, toPrivateChats: false }),
    ]);
  });

  it('keeps whose private chats get it, and lists it for everyone it is for', async () => {
    const accounts = new AccountRepository(test.db, () => []);
    const nala = (await accounts.createUser('nala', 'hash', ['viewer'])).id;
    const added = await notifications.add({
      kind: 'print_finished',
      printerId: null,
      printerName: 'Mittens',
      reason: null,
      privateChatIds: [socks],
      createdAt: at('02:30'),
    });
    expect(added).toMatchObject({ recipientIds: null, privateChatIds: [socks] });
    expect(await notifications.list({ userId: nala, limit: 10, unreadOnly: false })).toEqual([
      expect.objectContaining({ id: added.id, privateChatIds: [socks] }),
    ]);
    expect((await add('Socks', '02:40')).privateChatIds).toBeNull();
  });

  it('a notification for two people is listed and counted for them only', async () => {
    const accounts = new AccountRepository(test.db, () => []);
    const tiger = (await accounts.createUser('tiger', 'hash', ['viewer'])).id;
    await notifications.add({
      kind: 'print_block_set',
      printerId: null,
      printerName: '',
      reason: null,
      recipientIds: [mittens, socks],
      toGroupChats: false,
      createdAt: at('03:00'),
    });
    const list = (userId: string) => notifications.list({ userId, limit: 10, unreadOnly: false });
    expect(await list(mittens)).toEqual([
      expect.objectContaining({
        kind: 'print_block_set',
        recipientIds: [mittens, socks],
        toGroupChats: false,
      }),
    ]);
    expect(await list(socks)).toHaveLength(1);
    expect(await list(tiger)).toEqual([]);
    expect(await notifications.countUnread(tiger)).toBe(0);
    expect(await notifications.countUnread(socks)).toBe(1);
  });

  it('lists newest first with the reason', async () => {
    await add('Mittens', '01:00');
    await notifications.add({
      kind: 'needs_check',
      printerId: null,
      printerName: 'Socks',
      reason: 'first_connection',
      createdAt: at('02:00'),
    });
    expect(
      (await notifications.list({ userId: mittens, limit: 10, unreadOnly: false })).map((n) => [
        n.printerName,
        n.reason,
      ]),
    ).toEqual([
      ['Socks', 'first_connection'],
      ['Mittens', null],
    ]);
  });

  it('counts every unread notification, past the largest page', async () => {
    await test.db
      .insertInto('notifications')
      .values(
        Array.from({ length: 600 }, (_, index) => ({
          kind: 'print_finished',
          printer_id: null,
          printer_name: 'Pounce',
          reason: null,
          created_at: new Date(Date.UTC(2026, 9, 25, 0, 0, index)),
        })),
      )
      .execute();
    expect(await notifications.countUnread(socks)).toBe(600);
  });

  it('keeps the upload a notification is about', async () => {
    const upload = {
      uploadId: '3a0c8c3e-2a7b-4c15-9f0e-5d4f7a2b9c61',
      fileName: 'Wand handles x4.gcode',
      plateId: null,
      plateName: null,
      versionNumber: null,
      slicer: 'OrcaSlicer',
      reasons: ['new_plate', 'profile_mismatch'],
      mismatch: { slicedFor: 'Kitten Mini 0.6', sentThrough: 'Cat Tower 0.4' },
      printRequested: true,
    };
    const added = await notifications.add({
      kind: 'upload_waiting',
      printerId: null,
      printerName: '',
      reason: null,
      upload,
      createdAt: at('06:00'),
    });
    expect(added.upload).toEqual(upload);
    const listed = await notifications.list({ userId: mittens, limit: 1, unreadOnly: false });
    expect(listed[0]?.upload).toEqual(upload);
    const plain = await notifications.add({
      kind: 'printer_online',
      printerId: null,
      printerName: 'Mittens',
      reason: null,
      createdAt: at('06:05'),
    });
    expect(plain.upload).toBeNull();
  });

  it('keeps who set a clearing hold, its note and its end time', async () => {
    const added = await notifications.add({
      kind: 'clearing_hold_set',
      printerId: null,
      printerName: '',
      reason: null,
      hold: { by: 'whiskers', note: 'visitors on site', endsAt: at('17:00') },
      createdAt: at('03:00'),
    });
    expect(added.hold).toEqual({ by: 'whiskers', note: 'visitors on site', endsAt: at('17:00') });
    await notifications.add({
      kind: 'clearing_hold_ended',
      printerId: null,
      printerName: '',
      reason: null,
      hold: { by: null, note: 'visitors on site', endsAt: at('17:00') },
      createdAt: at('17:00'),
    });
    await add('Mittens', '04:00');
    expect(
      (await notifications.list({ userId: mittens, limit: 10, unreadOnly: false })).map(
        (n) => n.hold,
      ),
    ).toEqual([
      { by: null, note: 'visitors on site', endsAt: at('17:00') },
      null,
      { by: 'whiskers', note: 'visitors on site', endsAt: at('17:00') },
    ]);
  });

  it('keeps the bed numbers of a warning and null for every other notification', async () => {
    const added = await notifications.add({
      kind: 'printer_warning',
      printerId: null,
      printerName: 'Mittens',
      reason: 'bed_out_of_level',
      bed: { kind: 'controlled', deviationMm: 0.67, limitMm: 0.5 },
      createdAt: at('05:00'),
    });
    expect(added.bed).toEqual({ kind: 'controlled', deviationMm: 0.67, limitMm: 0.5 });
    await add('Mittens', '05:30');
    expect(
      (await notifications.list({ userId: mittens, limit: 10, unreadOnly: false })).map(
        (n) => n.bed,
      ),
    ).toEqual([null, { kind: 'controlled', deviationMm: 0.67, limitMm: 0.5 }]);
  });

  it('keeps read state per person', async () => {
    const tiger = await add('Tiger', '01:00');
    const luna = await add('Luna', '02:00');
    await notifications.markRead(mittens, [tiger.id], at('03:00'));

    const names = async (userId: string) =>
      (await notifications.list({ userId, limit: 10, unreadOnly: true })).map((n) => n.printerName);
    expect(await names(mittens)).toEqual(['Luna']);
    expect(await names(socks)).toEqual(['Luna', 'Tiger']);
    expect(await notifications.countUnread(mittens)).toBe(1);
    expect(await notifications.countUnread(socks)).toBe(2);

    const forMittens = await notifications.list({ userId: mittens, limit: 10, unreadOnly: false });
    expect(forMittens.map((n) => [n.id, n.readAt])).toEqual([
      [luna.id, null],
      [tiger.id, at('03:00')],
    ]);
  });

  it('keeps the first read time and ignores ids it does not know', async () => {
    const tiger = await add('Tiger', '01:00');
    await notifications.markRead(mittens, [tiger.id], at('03:00'));
    await notifications.markRead(
      mittens,
      [tiger.id, '00000000-0000-4000-8000-0000000000ff'],
      at('04:00'),
    );
    const [read] = await notifications.list({ userId: mittens, limit: 10, unreadOnly: false });
    expect(read?.readAt).toEqual(at('03:00'));
  });

  it('pages back from a notification, so no unread one is left out', async () => {
    const times = ['01:00', '02:00', '02:00', '03:00', '04:00'];
    const added = [];
    for (const [index, time] of times.entries()) added.push(await add(`Cat ${index}`, time));
    const seen: string[] = [];
    let before: string | undefined;
    for (;;) {
      const page = await notifications.list({ userId: socks, limit: 2, unreadOnly: true, before });
      seen.push(...page.map((n) => n.id));
      if (page.length < 2) break;
      before = page.at(-1)?.id;
    }
    expect(new Set(seen)).toEqual(new Set(added.map((n) => n.id)));
    expect(seen).toHaveLength(added.length);
  });

  describe('closing', () => {
    async function addKind(kind: string, printerName: string, time: string) {
      return notifications.add({
        kind,
        printerId: null,
        printerName,
        reason: null,
        createdAt: at(time),
      });
    }

    it('starts open', async () => {
      const finished = await addKind('print_finished', 'Whiskers', '01:00');
      expect(finished).toMatchObject({ closedAt: null, closedReason: null });
    });

    it('closes only the open ones, once, and keeps the first closing', async () => {
      const finished = await addKind('print_finished', 'Whiskers', '01:00');
      const unknown = '00000000-0000-4000-8000-0000000000ff';
      expect(
        await notifications.close([finished.id, unknown], 'plate_cleared', at('02:00')),
      ).toEqual([finished.id]);
      expect(await notifications.close([finished.id], 'print_started', at('03:00'))).toEqual([]);
      const [kept] = await notifications.list({ userId: socks, limit: 10, unreadOnly: false });
      expect(kept).toMatchObject({ closedAt: at('02:00'), closedReason: 'plate_cleared' });
    });

    it('corrects why a closed one closed and keeps when, and leaves an open one open', async () => {
      const paused = await addKind('print_paused', 'Whiskers', '01:00');
      expect(await notifications.correctClosing(paused.id, 'spool_replaced_resumed')).toBe(false);
      await notifications.close([paused.id], 'resumed', at('02:00'));
      expect(await notifications.correctClosing(paused.id, 'spool_replaced_resumed')).toBe(true);
      expect(await notifications.get(paused.id)).toMatchObject({
        closedAt: at('02:00'),
        closedReason: 'spool_replaced_resumed',
      });
    });

    it('closes nothing, and asks nothing, for an empty list', async () => {
      expect(await notifications.close([], 'plate_cleared', at('02:00'))).toEqual([]);
    });

    it('leaves a closed notification out of the unread, and keeps it in the history', async () => {
      const finished = await addKind('print_finished', 'Whiskers', '01:00');
      expect(await notifications.countUnread(socks)).toBe(1);
      await notifications.close([finished.id], 'plate_cleared', at('02:00'));
      expect(await notifications.countUnread(socks)).toBe(0);
      expect(await notifications.list({ userId: socks, limit: 10, unreadOnly: true })).toEqual([]);
      const history = await notifications.list({ userId: socks, limit: 10, unreadOnly: false });
      expect(history).toHaveLength(1);
      expect(history[0]).toMatchObject({
        id: finished.id,
        readAt: null,
        closedAt: at('02:00'),
        closedReason: 'plate_cleared',
      });
    });

    it('lists the open ones of the given kinds, oldest first, for everyone', async () => {
      const later = await addKind('print_finished', 'Whiskers', '03:00');
      const closed = await addKind('print_finished', 'Whiskers', '01:00');
      const earlier = await addKind('print_finished', 'Socks', '02:00');
      await addKind('printer_online', 'Whiskers', '04:00');
      await notifications.markRead(socks, [earlier.id], at('05:00'));
      await notifications.close([closed.id], 'plate_cleared', at('04:00'));
      const open = await notifications.open(['print_finished']);
      expect(open.map((n) => n.id)).toEqual([earlier.id, later.id]);
      expect(open.every((n) => n.readAt === null && n.closedAt === null)).toBe(true);
    });

    it('lists nothing for no kinds', async () => {
      await addKind('print_finished', 'Whiskers', '01:00');
      expect(await notifications.open([])).toEqual([]);
    });

    it('refuses a closing that has a time but no reason, or the other way round', async () => {
      const finished = await addKind('print_finished', 'Whiskers', '01:00');
      await expect(
        sql`update notifications set closed_at = ${at('02:00')} where id = ${finished.id}`.execute(
          test.db,
        ),
      ).rejects.toThrow(/notifications_closed_together/);
      await expect(
        sql`update notifications set closed_reason = 'checked' where id = ${finished.id}`.execute(
          test.db,
        ),
      ).rejects.toThrow(/notifications_closed_together/);
    });
  });

  it('deletes every notification with everyone’s read state', async () => {
    const tiger = await add('Tiger', '01:00');
    await notifications.markRead(mittens, [tiger.id], at('03:00'));
    await add('Luna', '02:00');
    expect(await notifications.deleteAll()).toBe(2);
    expect(await notifications.list({ userId: mittens, limit: 10, unreadOnly: false })).toEqual([]);
    expect(await notifications.countUnread(socks)).toBe(0);
  });
});

describe('the notification management migration', () => {
  it('grants notifications.manage to the admin role only', async () => {
    // The stored lists: an admin role holds everything anyway, so listRoles would not show it.
    const { rows } = await sql<{
      name: string;
    }>`select name from roles where 'notifications.manage' = any(permissions)`.execute(test.db);
    expect(rows.map((r) => r.name)).toEqual(['admin']);
  });
});

describe('the notification reads migration', () => {
  it('keeps read notifications read for every existing person', async () => {
    const old = await createTestDatabase({ migrateTo: '0007-notification-reason' });
    try {
      const ginger = await insertOldUser(old.db, 'ginger', ['viewer']);
      const oreo = await insertOldUser(old.db, 'oreo', ['viewer']);
      for (const [name, readAt] of [
        ['Read', at('02:00')],
        ['Unread', null],
      ] as const) {
        await sql`insert into notifications (kind, printer_name, created_at, read_at)
                  values ('print_finished', ${name}, ${at('01:00')}, ${readAt})`.execute(old.db);
      }
      await migrateToLatest(old.db);
      const notifications = new NotificationRepository(old.db);
      for (const userId of [ginger, oreo]) {
        const list = await notifications.list({ userId, limit: 10, unreadOnly: false });
        expect(list.map((n) => [n.printerName, n.readAt])).toEqual(
          expect.arrayContaining([
            ['Read', at('02:00')],
            ['Unread', null],
          ]),
        );
      }
    } finally {
      await old.drop();
    }
  });
});

describe('SystemStateRepository', () => {
  it('detects a run that never stopped cleanly', async () => {
    const system = new SystemStateRepository(test.db);
    expect(await system.markRunning()).toBe(false);
    expect(await system.markRunning()).toBe(true);
    await system.markStopped({ at: new Date('2026-11-27T09:57:00Z'), printers: {} });
    expect(await system.markRunning()).toBe(false);
  });
});

describe('notifications table descriptions', () => {
  async function described(column: string): Promise<string> {
    const { rows } = await sql<{ text: string }>`
      select col_description('notifications'::regclass, attnum) as text
      from pg_attribute
      where attrelid = 'notifications'::regclass and attname = ${column}`.execute(test.db);
    return rows[0]?.text ?? '';
  }

  it('says which notifications are about the whole farm', async () => {
    expect(await described('printer_id')).toMatch(/farm/);
    expect(await described('reason')).toMatch(/catalog_rate_limited/);
  });
});
