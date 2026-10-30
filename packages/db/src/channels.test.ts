import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AccountRepository } from './accounts.ts';
import { ChannelRepository } from './channels.ts';
import { migrateToLatest } from './migrations.ts';
import { createTestDatabase, insertOldUser, type TestDatabase } from './test-db.ts';

let test: TestDatabase;
let channels: ChannelRepository;
let userId: string;
const now = new Date('2026-10-26T05:00:00Z');
const later = new Date('2026-10-26T05:05:00Z');
const expires = new Date('2026-10-26T05:10:00Z');

beforeAll(async () => {
  test = await createTestDatabase();
  channels = new ChannelRepository(test.db);
  userId = (
    await new AccountRepository(test.db, () => []).createUser('whiskers', 'hash', ['viewer'])
  ).id;
});

afterAll(async () => {
  await test?.drop();
});

describe('ChannelRepository', () => {
  it('redeems a code exactly once', async () => {
    await channels.createCode(userId, 'telegram', 'code-1', expires);
    expect(
      await channels.redeemCode('code-1', 'telegram', 'chat-1', later, { locale: 'uk' }),
    ).toEqual({
      userId,
    });
    expect((await channels.listLinks('telegram'))[0]?.locale).toBe('uk');
    expect(await channels.redeemCode('code-1', 'telegram', 'chat-2', later)).toBeNull();
    expect((await channels.listLinks('telegram')).map((link) => link.address)).toEqual(['chat-1']);
  });

  it('refuses an expired code or a code for another channel', async () => {
    await channels.createCode(userId, 'telegram', 'code-2', expires);
    expect(await channels.redeemCode('code-2', 'google-chat', 'space-1', now)).toBeNull();
    expect(
      await channels.redeemCode('code-2', 'telegram', 'chat-3', new Date('2026-10-26T06:00:00Z')),
    ).toBeNull();
  });

  it('relinks an address to the newest user and deletes links', async () => {
    const other = (
      await new AccountRepository(test.db, () => []).createUser('socks', 'hash', ['viewer'])
    ).id;
    await channels.createCode(other, 'telegram', 'code-3', expires);
    await channels.redeemCode('code-3', 'telegram', 'chat-1', later);
    expect(await channels.listLinks('telegram')).toEqual([
      expect.objectContaining({ address: 'chat-1', userId: other, username: 'socks' }),
    ]);
    expect(await channels.listLinksForUser(other)).toHaveLength(1);
    await channels.deleteLinkForUser(userId, 'telegram', 'chat-1');
    expect(await channels.listLinks('telegram')).toHaveLength(1);
    await channels.deleteLink('telegram', 'chat-1');
    expect(await channels.listLinks('telegram')).toEqual([]);
  });

  it('remembers whether the chat is private or a group', async () => {
    await channels.createCode(userId, 'telegram', 'code-4', expires);
    await channels.redeemCode('code-4', 'telegram', 'chat-4', later, { chatKind: 'group' });
    await channels.createCode(userId, 'telegram', 'code-5', expires);
    await channels.redeemCode('code-5', 'telegram', 'chat-5', later);
    const kinds = Object.fromEntries(
      (await channels.listLinks('telegram')).map((link) => [link.address, link.chatKind]),
    );
    expect(kinds).toMatchObject({ 'chat-4': 'group', 'chat-5': 'private' });
    expect((await channels.listLinksForUser(userId)).map((link) => link.chatKind)).toContain(
      'group',
    );
  });
});

describe('channel bots', () => {
  const cat = { username: 'cat_bot', reportedBy: 'telegram', reportedAt: now };
  const mittens = { username: 'mittens_bot', reportedBy: 'laser-mouse', reportedAt: later };

  it('stores the first report and ignores the same username again', async () => {
    expect(await channels.bot('telegram')).toBeNull();
    expect(await channels.reportBot('telegram', cat)).toBe('stored');
    expect(await channels.reportBot('telegram', { ...cat, reportedAt: later })).toBe('unchanged');
    expect(await channels.bot('telegram')).toEqual({ ...cat, pending: null });
    expect(await channels.bot('google-chat')).toBeNull();
  });

  it('keeps a different username as a pending change until it is accepted', async () => {
    expect(await channels.reportBot('telegram', mittens)).toBe('pending');
    // The old bot restarting changes nothing, and the pending change stays.
    expect(await channels.reportBot('telegram', cat)).toBe('unchanged');
    expect(await channels.bot('telegram')).toEqual({ ...cat, pending: mittens });

    expect(await channels.acceptPendingBot('telegram', 'socks_bot')).toBe(false);
    expect(await channels.acceptPendingBot('telegram', 'mittens_bot')).toBe(true);
    expect(await channels.bot('telegram')).toEqual({ ...mittens, pending: null });
    expect(await channels.acceptPendingBot('telegram', 'mittens_bot')).toBe(false);
  });

  it('dismisses a pending change and forgets the bot when it is cleared', async () => {
    await channels.reportBot('telegram', cat);
    await channels.dismissPendingBot('telegram');
    expect(await channels.bot('telegram')).toEqual({ ...mittens, pending: null });

    await channels.deleteBot('telegram');
    expect(await channels.bot('telegram')).toBeNull();
    expect(await channels.reportBot('telegram', cat)).toBe('stored');
  });
});

describe('the chat kind migration', () => {
  it('marks old Telegram links with a negative chat id as groups', async () => {
    const old = await createTestDatabase({ migrateTo: '0005-places' });
    try {
      const user = { id: await insertOldUser(old.db, 'mittens', ['viewer']) };
      for (const address of ['4242', '-1004242']) {
        await sql`insert into channel_links (channel, address, user_id, created_at)
                  values ('telegram', ${address}, ${user.id}, ${now})`.execute(old.db);
      }
      await migrateToLatest(old.db);
      const links = await new ChannelRepository(old.db).listLinks('telegram');
      expect(links.map((link) => [link.address, link.chatKind])).toEqual([
        ['-1004242', 'group'],
        ['4242', 'private'],
      ]);
    } finally {
      await old.drop();
    }
  });
});
