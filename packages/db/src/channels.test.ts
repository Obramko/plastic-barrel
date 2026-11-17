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
    expect(await channels.bot('telegram')).toEqual({ ...cat, pending: null, lastEventAt: null });
    expect(await channels.bot('google-chat')).toBeNull();
  });

  it('keeps a different username as a pending change until it is accepted', async () => {
    expect(await channels.reportBot('telegram', mittens)).toBe('pending');
    // The old bot restarting changes nothing, and the pending change stays.
    expect(await channels.reportBot('telegram', cat)).toBe('unchanged');
    expect(await channels.bot('telegram')).toEqual({ ...cat, pending: mittens, lastEventAt: null });

    expect(await channels.acceptPendingBot('telegram', 'socks_bot')).toBe(false);
    expect(await channels.acceptPendingBot('telegram', 'mittens_bot')).toBe(true);
    expect(await channels.bot('telegram')).toEqual({
      ...mittens,
      pending: null,
      lastEventAt: null,
    });
    expect(await channels.acceptPendingBot('telegram', 'mittens_bot')).toBe(false);
  });

  it('dismisses a pending change and forgets the bot when it is cleared', async () => {
    await channels.reportBot('telegram', cat);
    await channels.dismissPendingBot('telegram');
    expect(await channels.bot('telegram')).toEqual({
      ...mittens,
      pending: null,
      lastEventAt: null,
    });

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

describe('link switches, actors, titles and group settings', () => {
  it('links a private chat with the person’s id and the chat’s name, notifications on', async () => {
    await channels.createCode(userId, 'google-chat', 'code-6', expires);
    await channels.redeemCode('code-6', 'google-chat', 'spaces/dm-1', later, {
      actor: 'users/101',
      title: 'Whiskers',
    });
    const link = await channels.getLink('google-chat', 'spaces/dm-1');
    expect(link).toMatchObject({
      userId,
      chatKind: 'private',
      actor: 'users/101',
      title: 'Whiskers',
      notify: true,
      settings: {},
    });
    expect(await channels.getLink('google-chat', 'spaces/nobody')).toBeNull();
  });

  it('keeps no person’s id on a group chat', async () => {
    await channels.createCode(userId, 'google-chat', 'code-7', expires);
    await channels.redeemCode('code-7', 'google-chat', 'spaces/cat-farm', later, {
      chatKind: 'group',
      actor: 'users/101',
      title: 'Cat farm',
    });
    expect(await channels.getLink('google-chat', 'spaces/cat-farm')).toMatchObject({
      chatKind: 'group',
      actor: null,
      title: 'Cat farm',
    });
  });

  it('finds the private link of a person by their id in the channel', async () => {
    expect(await channels.linkByActor('google-chat', 'users/101')).toMatchObject({
      address: 'spaces/dm-1',
      userId,
    });
    expect(await channels.linkByActor('google-chat', 'users/999')).toBeNull();
    expect(await channels.linkByActor('telegram', 'users/101')).toBeNull();
  });

  it('turns notifications of a chat off and on', async () => {
    expect(await channels.setNotify('google-chat', 'spaces/dm-1', false)).toBe(true);
    expect((await channels.getLink('google-chat', 'spaces/dm-1'))?.notify).toBe(false);
    expect((await channels.listLinksForUser(userId)).map((link) => link.notify)).toContain(false);
    expect(await channels.setNotify('google-chat', 'spaces/dm-1', true)).toBe(true);
    expect(await channels.setNotify('google-chat', 'spaces/nobody', false)).toBe(false);
  });

  it('keeps the switch and the settings when a chat is linked again', async () => {
    await channels.setNotify('google-chat', 'spaces/cat-farm', false);
    await channels.setSettings('google-chat', 'spaces/cat-farm', { dayThread: 'off' });
    await channels.createCode(userId, 'google-chat', 'code-8', expires);
    await channels.redeemCode('code-8', 'google-chat', 'spaces/cat-farm', later, {
      chatKind: 'group',
      title: 'Cat farm',
    });
    expect(await channels.getLink('google-chat', 'spaces/cat-farm')).toMatchObject({
      notify: false,
      settings: { dayThread: 'off' },
    });
  });

  it('stores the settings of a chat whole', async () => {
    const settings = { dayThread: 'on', openAt: '07:00', replies: ['time_to_go'] };
    expect(await channels.setSettings('google-chat', 'spaces/cat-farm', settings)).toBe(true);
    expect((await channels.getLink('google-chat', 'spaces/cat-farm'))?.settings).toEqual(settings);
    expect(await channels.setSettings('google-chat', 'spaces/nobody', settings)).toBe(false);
  });
});

describe('link offers', () => {
  const offer = {
    tokenHash: 'offer-1',
    channel: 'google-chat',
    address: 'spaces/dm-2',
    chatKind: 'private' as const,
    title: null,
    actor: 'users/202',
    expiresAt: expires,
  };

  it('shows an offer until it expires', async () => {
    await channels.createOffer(offer, now);
    expect(await channels.offer('offer-1', later)).toEqual({
      channel: 'google-chat',
      address: 'spaces/dm-2',
      chatKind: 'private',
      title: null,
      actor: 'users/202',
      expiresAt: expires,
    });
    expect(await channels.offer('offer-1', new Date('2026-10-26T06:00:00Z'))).toBeNull();
    expect(await channels.offer('offer-unknown', later)).toBeNull();
  });

  it('links the chat to whoever accepts it, once', async () => {
    expect(await channels.acceptOffer('offer-1', userId, later)).toMatchObject({
      address: 'spaces/dm-2',
    });
    expect(await channels.getLink('google-chat', 'spaces/dm-2')).toMatchObject({
      userId,
      chatKind: 'private',
      actor: 'users/202',
      notify: true,
    });
    expect(await channels.acceptOffer('offer-1', userId, later)).toBeNull();
    expect(await channels.offer('offer-1', later)).toBeNull();
  });

  it('refuses an expired offer and forgets expired ones when a new one is made', async () => {
    await channels.createOffer({ ...offer, tokenHash: 'offer-2', address: 'spaces/dm-3' }, now);
    const after = new Date('2026-10-26T06:00:00Z');
    expect(await channels.acceptOffer('offer-2', userId, after)).toBeNull();
    expect(await channels.getLink('google-chat', 'spaces/dm-3')).toBeNull();
    await channels.createOffer(
      { ...offer, tokenHash: 'offer-3', expiresAt: new Date('2026-10-26T06:15:00Z') },
      after,
    );
    const left = await test.db.selectFrom('channel_link_offers').select('token_hash').execute();
    expect(left.map((row) => row.token_hash)).toEqual(['offer-3']);
  });

  it('keeps no person’s id when a group is linked through an offer', async () => {
    await channels.createOffer(
      {
        ...offer,
        tokenHash: 'offer-4',
        address: 'spaces/cat-room',
        chatKind: 'group',
        title: 'Cat room',
        expiresAt: new Date('2026-10-26T06:15:00Z'),
      },
      now,
    );
    await channels.acceptOffer('offer-4', userId, later);
    expect(await channels.getLink('google-chat', 'spaces/cat-room')).toMatchObject({
      chatKind: 'group',
      title: 'Cat room',
      actor: null,
    });
  });
});

describe('the bot’s last event', () => {
  const report = { username: 'cat_bot', reportedBy: 'google-chat', reportedAt: now };

  it('keeps the newest time the channel’s service called the extension', async () => {
    await channels.reportBot('google-chat', { ...report, lastEventAt: now });
    expect((await channels.bot('google-chat'))?.lastEventAt).toEqual(now);
    await channels.reportBot('google-chat', { ...report, lastEventAt: later });
    expect((await channels.bot('google-chat'))?.lastEventAt).toEqual(later);
    // An older time, or none, changes nothing.
    await channels.reportBot('google-chat', { ...report, lastEventAt: now });
    await channels.reportBot('google-chat', report);
    expect((await channels.bot('google-chat'))?.lastEventAt).toEqual(later);
  });
});

describe('the actor migration', () => {
  it('gives old Telegram private links their chat id as the person’s id', async () => {
    const old = await createTestDatabase({ migrateTo: '0117-google-identities' });
    try {
      const user = { id: await insertOldUser(old.db, 'mittens', ['viewer']) };
      for (const [address, kind] of [
        ['4242', 'private'],
        ['-1004242', 'group'],
      ]) {
        await sql`insert into channel_links (channel, address, user_id, created_at, chat_kind)
                  values ('telegram', ${address}, ${user.id}, ${now}, ${kind})`.execute(old.db);
      }
      await migrateToLatest(old.db);
      const links = await new ChannelRepository(old.db).listLinks('telegram');
      expect(links.map((link) => [link.address, link.actor, link.notify])).toEqual([
        ['-1004242', null, true],
        ['4242', '4242', true],
      ]);
    } finally {
      await old.drop();
    }
  });
});
