import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AccountRepository } from './accounts.ts';
import { ChannelRepository } from './channels.ts';
import { createTestDatabase, type TestDatabase } from './test-db.ts';

let test: TestDatabase;
let channels: ChannelRepository;
let userId: string;
const now = new Date('2026-10-26T05:00:00Z');
const later = new Date('2026-10-26T05:05:00Z');
const expires = new Date('2026-10-26T05:10:00Z');

beforeAll(async () => {
  test = await createTestDatabase();
  channels = new ChannelRepository(test.db);
  userId = (await new AccountRepository(test.db).createUser('whiskers', 'hash', ['viewer'])).id;
});

afterAll(async () => {
  await test?.drop();
});

describe('ChannelRepository', () => {
  it('redeems a code exactly once', async () => {
    await channels.createCode(userId, 'telegram', 'code-1', expires);
    expect(await channels.redeemCode('code-1', 'telegram', 'chat-1', later, 'uk')).toEqual({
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
    const other = (await new AccountRepository(test.db).createUser('socks', 'hash', ['viewer'])).id;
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
});
