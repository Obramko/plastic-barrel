import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AccountRepository } from './accounts.ts';
import { ChannelMessageRepository, type NewChannelMessage } from './channel-messages.ts';
import { LocationRepository } from './locations.ts';
import { NotificationRepository } from './notifications.ts';
import { createTestDatabase, type TestDatabase } from './test-db.ts';

let test: TestDatabase;
let record: ChannelMessageRepository;
let ann: string;
let farm: string;

const at = (time: string) => new Date(`2026-11-14T${time}Z`);
const MITTENS = '00000000-0000-4000-8000-000000000001';
const SOCKS = '00000000-0000-4000-8000-000000000002';
const NOTICE = '00000000-0000-4000-8000-0000000000aa';

function message(change: Partial<NewChannelMessage> = {}): NewChannelMessage {
  return {
    channel: 'telegram',
    address: '5001',
    chatKind: 'private',
    userId: ann,
    shelf: 'now',
    state: null,
    locationId: null,
    printerIds: [MITTENS],
    notificationIds: [NOTICE],
    rang: true,
    ref: '101',
    sentAt: at('10:00:00'),
    ...change,
  };
}

beforeAll(async () => {
  test = await createTestDatabase();
  record = new ChannelMessageRepository(test.db);
  ann = (await new AccountRepository(test.db, () => []).createUser('ann', 'hash', [])).id;
  farm = (await new LocationRepository(test.db).default()).id;
});

afterAll(async () => {
  await test?.drop();
});

describe('ChannelMessageRepository', () => {
  it('a message is recorded with its shelf, printers and ring', async () => {
    const added = await record.add(
      message({ shelf: 'visit', state: 'time_to_go', locationId: farm, ref: '102' }),
    );
    expect(added).toEqual({
      id: expect.any(String),
      channel: 'telegram',
      address: '5001',
      chatKind: 'private',
      userId: ann,
      shelf: 'visit',
      state: 'time_to_go',
      locationId: farm,
      printerIds: [MITTENS],
      notificationIds: [NOTICE],
      proposalId: null,
      rang: true,
      ref: '102',
      sentAt: at('10:00:00'),
      editedAt: null,
      removedAt: null,
    });
  });

  it('an edit sets edited_at and what changed', async () => {
    const added = await record.add(message({ ref: '103' }));
    await record.update(added.id, {
      editedAt: at('10:05:00'),
      printerIds: [MITTENS, SOCKS],
      state: null,
    });
    const [row] = (await record.between(at('09:00:00'), at('11:00:00'))).messages.filter(
      (m) => m.id === added.id,
    );
    expect(row).toMatchObject({ editedAt: at('10:05:00'), printerIds: [MITTENS, SOCKS] });
  });

  it('a press keeps the message it was on, found by its ref', async () => {
    const added = await record.add(message({ address: '5002', ref: '201' }));
    await record.addPress({
      channel: 'telegram',
      address: '5002',
      ref: '201',
      userId: ann,
      action: 'on_my_way',
      at: at('10:10:00'),
    });
    const { presses } = await record.between(at('10:09:00'), at('10:11:00'));
    expect(presses).toEqual([
      {
        id: expect.any(String),
        channel: 'telegram',
        address: '5002',
        userId: ann,
        messageId: added.id,
        action: 'on_my_way',
        at: at('10:10:00'),
      },
    ]);
  });

  it('a press on an unknown message keeps no message id', async () => {
    await record.addPress({
      channel: 'telegram',
      address: '5003',
      ref: '999',
      userId: null,
      action: 'clear',
      at: at('10:20:00'),
    });
    await record.addPress({
      channel: 'telegram',
      address: '5003',
      ref: null,
      userId: null,
      action: 'postpone',
      at: at('10:21:00'),
    });
    const { presses } = await record.between(at('10:19:00'), at('10:22:00'));
    expect(presses.map((press) => [press.action, press.messageId])).toEqual([
      ['clear', null],
      ['postpone', null],
    ]);
  });

  it('editable lists the channel’s messages since a time that were not removed', async () => {
    const old = await record.add(message({ channel: 'mail', ref: 'm1', sentAt: at('01:00:00') }));
    const kept = await record.add(message({ channel: 'mail', ref: 'm2', sentAt: at('12:00:00') }));
    const removed = await record.add(
      message({ channel: 'mail', ref: 'm3', sentAt: at('12:30:00') }),
    );
    await record.update(removed.id, { removedAt: at('12:40:00') });
    await record.add(message({ channel: 'other', ref: 'o1', sentAt: at('12:00:00') }));

    expect((await record.editable('mail', at('02:00:00'))).map((m) => m.id)).toEqual([kept.id]);
    expect(old.id).not.toBe(kept.id);
  });

  it('lists every message the channel sent since a time, removed ones too, oldest first', async () => {
    const visit = await record.add(
      message({
        channel: 'cat',
        ref: 'c2',
        shelf: 'visit',
        state: 'planned',
        locationId: farm,
        sentAt: at('12:00:00'),
      }),
    );
    const notice = await record.add(message({ channel: 'cat', ref: 'c1', sentAt: at('11:00:00') }));
    await record.update(visit.id, { removedAt: at('12:10:00') });
    await record.add(message({ channel: 'cat', ref: 'c0', sentAt: at('09:00:00') }));
    await record.add(message({ channel: 'dog', ref: 'd1', sentAt: at('11:00:00') }));

    expect((await record.sentSince('cat', at('10:00:00'))).map((m) => m.id)).toEqual([
      notice.id,
      visit.id,
    ]);
  });

  it('finds what still shows a notification, until it is marked gone', async () => {
    const other = '00000000-0000-4000-8000-0000000000bb';
    const phone = message({ channel: 'push', address: 'phone', ref: NOTICE });
    const kept = await record.add(phone);
    await record.add({ ...phone, address: 'laptop' });
    await record.add({ ...phone, notificationIds: [other], ref: other });

    await record.markRemoved('push', 'laptop', [NOTICE], at('10:05:00'));
    await record.markRemoved('push', 'phone', [], at('10:05:00'));

    expect((await record.about('push', NOTICE)).map((sent) => sent.id)).toEqual([kept.id]);
    expect(await record.about('push', other)).toHaveLength(1);
  });

  it('pruning removes messages and presses before a time and leaves notifications', async () => {
    const notifications = new NotificationRepository(test.db);
    const notice = await notifications.add({
      kind: 'print_failed',
      printerId: null,
      printerName: 'Mittens',
      reason: null,
      hold: null,
      bed: null,
      upload: null,
      recipientIds: [],
      toGroupChats: true,
      toPrivateChats: true,
      privateChatIds: null,
      createdAt: at('00:00:00'),
    });
    const early = await record.add(message({ ref: 'p1', sentAt: at('00:30:00') }));
    await record.addPress({
      channel: 'telegram',
      address: '5001',
      ref: 'p1',
      userId: ann,
      action: 'clear',
      at: at('00:40:00'),
    });

    const pruned = await record.pruneBefore(at('00:50:00'));
    expect(pruned).toEqual({ messages: 1, presses: 1 });
    const left = await record.between(at('00:00:00'), at('00:50:00'));
    expect(left.messages.map((m) => m.id)).not.toContain(early.id);
    expect(left.presses).toEqual([]);
    const kept = await test.db
      .selectFrom('notifications')
      .select('id')
      .where('id', '=', notice.id)
      .execute();
    expect(kept).toHaveLength(1);
  });
});
