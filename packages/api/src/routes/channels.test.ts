import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let viewer: string;
let admin: string;
let extensionToken: string;
let otherToken: string;

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('socks', 'meow-meow', ['viewer']);
  viewer = await t.login('socks', 'meow-meow');
  admin = await t.login('whiskers', 'purr-purr');
  const token = async (name: string) =>
    (
      await t.app.inject({
        method: 'POST',
        url: '/api/tokens',
        cookies: { pb_session: admin },
        payload: { name, permissions: ['channels.link', 'notifications.view'] },
      })
    ).json().token as string;
  extensionToken = await token('telegram');
  otherToken = await token('laser-mouse');
});

afterAll(async () => {
  await t?.close();
});

const asExtension = () => ({ authorization: `Bearer ${extensionToken}` });
const asOtherExtension = () => ({ authorization: `Bearer ${otherToken}` });

/** How many group chats the farm has, as anyone signed in reads it. */
const groupChats = async () =>
  (
    await t.app.inject({
      method: 'GET',
      url: '/api/channel-links/group-chats',
      cookies: { pb_session: viewer },
    })
  ).json();

describe('channel links', () => {
  let code: string;

  it('counts no group chat on a farm that has only private ones', async () => {
    expect(await groupChats()).toEqual({ count: 0 });
  });

  it('gives a signed-in user a one-time code', async () => {
    const response = await t.app.inject({
      method: 'POST',
      url: '/api/channel-links/codes',
      cookies: { pb_session: viewer },
      payload: { channel: 'telegram' },
    });
    expect(response.statusCode).toBe(201);
    code = response.json().code;
    expect(code).toMatch(/^[2-9A-HJ-NP-Z]{8}$/);
  });

  it('lets the extension redeem it once', async () => {
    const first = await t.app.inject({
      method: 'POST',
      url: '/api/channel-links/redeem',
      headers: asExtension(),
      payload: { channel: 'telegram', address: '1001', code: code.toLowerCase() },
    });
    expect(first.json()).toMatchObject({ username: 'socks' });
    const second = await t.app.inject({
      method: 'POST',
      url: '/api/channel-links/redeem',
      headers: asExtension(),
      payload: { channel: 'telegram', address: '1002', code },
    });
    expect(second.statusCode).toBe(400);
  });

  it('lists links with the users current permissions', async () => {
    const response = await t.app.inject({
      method: 'GET',
      url: '/api/channel-links?channel=telegram',
      headers: asExtension(),
    });
    expect(response.json()).toEqual([
      expect.objectContaining({
        address: '1001',
        username: 'socks',
        permissions: [
          'catalog.view',
          'lights.use',
          'notifications.view',
          'orders.view',
          'printers.view',
          'questions.ask',
          'queues.view',
          'rejects.view',
        ],
      }),
    ]);
  });

  it('does not let an ordinary user redeem codes', async () => {
    const response = await t.app.inject({
      method: 'POST',
      url: '/api/channel-links/redeem',
      cookies: { pb_session: viewer },
      payload: { channel: 'telegram', address: '1003', code: 'AAAAAAAA' },
    });
    expect(response.statusCode).toBe(403);
  });

  it('lets a user see and remove their own links', async () => {
    const mine = await t.app.inject({
      method: 'GET',
      url: '/api/channel-links/mine',
      cookies: { pb_session: viewer },
    });
    expect(mine.json()).toHaveLength(1);
    const removed = await t.app.inject({
      method: 'DELETE',
      url: '/api/channel-links/mine/telegram/1001',
      cookies: { pb_session: viewer },
    });
    expect(removed.statusCode).toBe(204);
    const list = await t.app.inject({
      method: 'GET',
      url: '/api/channel-links?channel=telegram',
      headers: asExtension(),
    });
    expect(list.json()).toEqual([]);
  });

  it('remembers the chat language given at redeem time', async () => {
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/channel-links/codes',
      cookies: { pb_session: viewer },
      payload: { channel: 'telegram' },
    });
    await t.app.inject({
      method: 'POST',
      url: '/api/channel-links/redeem',
      headers: asExtension(),
      payload: { channel: 'telegram', address: '1003', code: created.json().code, locale: 'uk' },
    });
    const list = await t.app.inject({
      method: 'GET',
      url: '/api/channel-links?channel=telegram',
      headers: asExtension(),
    });
    expect(list.json()).toContainEqual(expect.objectContaining({ address: '1003', locale: 'uk' }));
  });

  it('does not hand out link codes to API tokens', async () => {
    // A link carries its user's full permissions, so a narrow token must not be able to create one.
    const response = await t.app.inject({
      method: 'POST',
      url: '/api/channel-links/codes',
      headers: asExtension(),
      payload: { channel: 'telegram' },
    });
    expect(response.statusCode).toBe(403);
  });

  it('speaks the user’s language in a private chat and the farm language in a group', async () => {
    const link = async (address: string, chatKind: 'private' | 'group') => {
      const created = await t.app.inject({
        method: 'POST',
        url: '/api/channel-links/codes',
        cookies: { pb_session: viewer },
        payload: { channel: 'telegram' },
      });
      const redeemed = await t.app.inject({
        method: 'POST',
        url: '/api/channel-links/redeem',
        headers: asExtension(),
        payload: { channel: 'telegram', address, code: created.json().code, chatKind },
      });
      expect(redeemed.statusCode).toBe(200);
    };
    const languages = async () => {
      const list = await t.app.inject({
        method: 'GET',
        url: '/api/channel-links?channel=telegram',
        headers: asExtension(),
      });
      return Object.fromEntries(
        list
          .json()
          .filter((entry: { address: string }) => ['2001', '-2002'].includes(entry.address))
          .map((entry: { address: string; chatKind: string; language: string }) => [
            entry.address,
            `${entry.chatKind}:${entry.language}`,
          ]),
      );
    };
    const setMine = (language: string | null) =>
      t.app.inject({
        method: 'PUT',
        url: '/api/settings/mine',
        cookies: { pb_session: viewer },
        payload: { language },
      });

    await link('2001', 'private');
    await link('-2002', 'group');
    await setMine('uk');
    expect(await languages()).toEqual({ '2001': 'private:uk', '-2002': 'group:en' });

    await t.app.inject({
      method: 'PUT',
      url: '/api/settings/farm',
      cookies: { pb_session: admin },
      payload: { language: 'uk' },
    });
    await setMine('en');
    expect(await languages()).toEqual({ '2001': 'private:en', '-2002': 'group:uk' });

    // Clearing the override falls back to the farm language at once.
    await setMine(null);
    expect(await languages()).toEqual({ '2001': 'private:uk', '-2002': 'group:uk' });

    // Times are written in the same way: the user's time zone in private, the farm's in a group.
    await t.app.inject({
      method: 'PUT',
      url: '/api/settings/mine',
      cookies: { pb_session: viewer },
      payload: { timeZone: 'America/New_York' },
    });
    const zones = await t.app.inject({
      method: 'GET',
      url: '/api/channel-links?channel=telegram',
      headers: asExtension(),
    });
    expect(
      Object.fromEntries(
        zones
          .json()
          .filter((entry: { address: string }) => ['2001', '-2002'].includes(entry.address))
          .map((entry: { address: string; timeZone: string }) => [entry.address, entry.timeZone]),
      ),
    ).toEqual({ '2001': 'America/New_York', '-2002': 'UTC' });
  });

  it('gives each chat its grouping window and closed-message choice', async () => {
    const link = async (address: string, chatKind: 'private' | 'group') => {
      const created = await t.app.inject({
        method: 'POST',
        url: '/api/channel-links/codes',
        cookies: { pb_session: viewer },
        payload: { channel: 'telegram' },
      });
      const redeemed = await t.app.inject({
        method: 'POST',
        url: '/api/channel-links/redeem',
        headers: asExtension(),
        payload: { channel: 'telegram', address, code: created.json().code, chatKind },
      });
      expect(redeemed.statusCode).toBe(200);
    };
    const choices = async () => {
      const list = await t.app.inject({
        method: 'GET',
        url: '/api/channel-links?channel=telegram',
        headers: asExtension(),
      });
      return Object.fromEntries(
        list
          .json()
          .filter((entry: { address: string }) => ['3001', '-3002'].includes(entry.address))
          .map((entry: { address: string; groupS: number; closedMessages: string }) => [
            entry.address,
            [entry.groupS, entry.closedMessages],
          ]),
      );
    };
    await link('3001', 'private');
    await link('-3002', 'group');
    expect(await choices()).toEqual({ '3001': [30, 'leave'], '-3002': [30, 'leave'] });

    await t.app.inject({
      method: 'PUT',
      url: '/api/settings/mine',
      cookies: { pb_session: viewer },
      payload: { notificationGroupS: 120, closedMessages: 'mark' },
    });
    expect(await choices()).toEqual({ '3001': [120, 'mark'], '-3002': [30, 'leave'] });

    await t.app.inject({
      method: 'PUT',
      url: '/api/settings/farm',
      cookies: { pb_session: admin },
      payload: { notificationGroupS: 45, closedMessages: 'mark' },
    });
    expect(await choices()).toEqual({ '3001': [120, 'mark'], '-3002': [45, 'mark'] });

    // Clearing the override falls back to the farm values at once.
    await t.app.inject({
      method: 'PUT',
      url: '/api/settings/mine',
      cookies: { pb_session: viewer },
      payload: { notificationGroupS: null, closedMessages: null },
    });
    expect(await choices()).toEqual({ '3001': [45, 'mark'], '-3002': [45, 'mark'] });
  });

  it('refuses an unknown chat kind', async () => {
    const response = await t.app.inject({
      method: 'POST',
      url: '/api/channel-links/redeem',
      headers: asExtension(),
      payload: { channel: 'telegram', address: '2003', code: 'AAAAAAAA', chatKind: 'supergroup' },
    });
    expect(response.statusCode).toBe(400);
  });

  it('counts the group chats linked so far', async () => {
    expect(await groupChats()).toEqual({ count: 2 });
  });
});

describe('channel bot', () => {
  const report = (username: string, headers: Record<string, string> = asExtension()) =>
    t.app.inject({
      method: 'PUT',
      url: '/api/channel-links/telegram/bot',
      headers,
      payload: { username },
    });
  const read = (channel = 'telegram') =>
    t.app.inject({
      method: 'GET',
      url: `/api/channel-links/${channel}/bot`,
      cookies: { pb_session: viewer },
    });
  const as = (cookie?: string, headers: Record<string, string> = {}) => ({
    headers,
    ...(cookie === undefined ? {} : { cookies: { pb_session: cookie } }),
  });
  const pending = (cookie?: string, headers?: Record<string, string>) =>
    t.app.inject({
      method: 'GET',
      url: '/api/channel-links/telegram/bot/pending',
      ...as(cookie, headers),
    });
  const accept = (username: string, cookie?: string, headers?: Record<string, string>) =>
    t.app.inject({
      method: 'POST',
      url: '/api/channel-links/telegram/bot/accept',
      payload: { username },
      ...as(cookie, headers),
    });
  const dismiss = (cookie?: string, headers?: Record<string, string>) =>
    t.app.inject({
      method: 'DELETE',
      url: '/api/channel-links/telegram/bot/pending',
      ...as(cookie, headers),
    });
  const clear = (cookie?: string, headers?: Record<string, string>) =>
    t.app.inject({
      method: 'DELETE',
      url: '/api/channel-links/telegram/bot',
      ...as(cookie, headers),
    });

  it('is unknown until the extension reports it', async () => {
    const response = await read();
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ username: null, reportedAt: null, lastEventAt: null });
  });

  it('keeps the first reported bot and lets every signed-in user read it', async () => {
    const first = await report('cat_bot');
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ outcome: 'stored' });
    // A restart reports the same username again and changes nothing.
    t.clock.advance(60_000);
    expect((await report('cat_bot')).json()).toEqual({ outcome: 'unchanged' });
    expect((await read()).json()).toEqual({
      username: 'cat_bot',
      reportedAt: new Date(t.clock.now().getTime() - 60_000).toISOString(),
      lastEventAt: null,
    });
    expect((await read('google-chat')).json()).toEqual({
      username: null,
      reportedAt: null,
      lastEventAt: null,
    });
  });

  it('does not take a different username from another token, but keeps it for an admin', async () => {
    const response = await report('mittens_bot', asOtherExtension());
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ outcome: 'pending' });
    expect((await read()).json()).toMatchObject({ username: 'cat_bot' });
    // The old bot restarting leaves the pending change in place.
    expect((await report('cat_bot')).json()).toEqual({ outcome: 'unchanged' });

    expect((await pending(admin)).json()).toEqual({
      username: 'mittens_bot',
      reportedBy: 'laser-mouse',
      reportedAt: t.clock.now().toISOString(),
    });
  });

  it('shows and resolves a pending change to admins only', async () => {
    expect((await pending(viewer)).statusCode).toBe(403);
    expect((await pending(undefined, asExtension())).statusCode).toBe(403);
    expect((await accept('mittens_bot', viewer)).statusCode).toBe(403);
    expect((await accept('mittens_bot', undefined, asExtension())).statusCode).toBe(403);
    expect((await dismiss(viewer)).statusCode).toBe(403);
    expect((await clear(viewer)).statusCode).toBe(403);
    expect((await clear(undefined, asExtension())).statusCode).toBe(403);
    expect((await read()).json()).toMatchObject({ username: 'cat_bot' });
  });

  it('lets an admin accept the pending username it saw', async () => {
    // A change replaced after the admin looked is not accepted blindly.
    expect((await accept('socks_bot', admin)).statusCode).toBe(409);
    expect((await accept('mittens_bot', admin)).statusCode).toBe(204);
    expect((await read()).json()).toEqual({
      username: 'mittens_bot',
      reportedAt: t.clock.now().toISOString(),
      lastEventAt: null,
    });
    expect((await pending(admin)).json()).toBeNull();
    expect((await accept('mittens_bot', admin)).statusCode).toBe(409);
  });

  it('lets an admin dismiss a pending change and keep the bot in use', async () => {
    expect((await report('cat_bot')).json()).toEqual({ outcome: 'pending' });
    expect((await dismiss(admin)).statusCode).toBe(204);
    expect((await pending(admin)).json()).toBeNull();
    expect((await read()).json()).toMatchObject({ username: 'mittens_bot' });
  });

  it('lets an admin clear the bot, after which the next report is stored', async () => {
    expect((await clear(admin)).statusCode).toBe(204);
    expect((await read()).json()).toEqual({ username: null, reportedAt: null, lastEventAt: null });
    expect((await report('cat_bot')).json()).toEqual({ outcome: 'stored' });
    expect((await read()).json()).toMatchObject({ username: 'cat_bot' });
  });

  it('does not let an ordinary user report the bot', async () => {
    const response = await t.app.inject({
      method: 'PUT',
      url: '/api/channel-links/telegram/bot',
      cookies: { pb_session: viewer },
      payload: { username: 'laser_mouse_bot' },
    });
    expect(response.statusCode).toBe(403);
    expect((await read()).json()).toMatchObject({ username: 'cat_bot' });
  });

  it('refuses a username that cannot go into a link', async () => {
    for (const username of ['', 'cat bot', 'cat_bot?start=x', 'cat/../bot', 'x'.repeat(65)]) {
      expect((await report(username)).statusCode, username).toBe(400);
    }
  });

  it('holds a Telegram bot to Telegram’s username rules and other channels to the generic one', async () => {
    for (const username of ['cat', '1cat_bot', '_cat_bot', 'cat.bot', 'cat-bot', 'c'.repeat(33)]) {
      const response = await report(username);
      expect(response.statusCode, username).toBe(400);
      expect(response.json().error, username).toMatch(/Telegram/);
    }
    expect((await report('c'.repeat(32))).statusCode).toBe(200);
    const other = await t.app.inject({
      method: 'PUT',
      url: '/api/channel-links/cat-chat/bot',
      headers: asExtension(),
      payload: { username: 'spaces.cat-bot' },
    });
    expect(other.json()).toEqual({ outcome: 'stored' });
  });

  it('is not shown to anyone signed out', async () => {
    const response = await t.app.inject({ method: 'GET', url: '/api/channel-links/telegram/bot' });
    expect(response.statusCode).toBe(401);
  });
});
