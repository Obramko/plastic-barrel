import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let whiskers: string;
let socks: string;
let admin: string;
let extensionToken: string;

beforeAll(async () => {
  t = await createTestApp();
  const owner = await t.createUser('mittens', 'purr-purr', ['admin']);
  const cat = await t.createUser('whiskers', 'meow-meow', ['operator']);
  await t.createUser('socks', 'mew-mew', ['operator']);
  admin = await t.login('mittens', 'purr-purr');
  whiskers = await t.login('whiskers', 'meow-meow');
  socks = await t.login('socks', 'mew-mew');
  extensionToken = (
    await t.app.inject({
      method: 'POST',
      url: '/api/tokens',
      cookies: { pb_session: admin },
      payload: { name: 'telegram', permissions: ['channels.link'] },
    })
  ).json().token;
  const link = async (userId: string, address: string, chatKind: 'private' | 'group') => {
    const code = `code-${address}`;
    await t.channels.createCode(
      userId,
      'telegram',
      code,
      new Date(t.clock.now().getTime() + 60_000),
    );
    await t.channels.redeemCode(code, 'telegram', address, t.clock.now(), { chatKind });
  };
  await link(cat.id, '101', 'private');
  await link(cat.id, '-201', 'group');
  await link(owner.id, '301', 'private');
});

afterAll(async () => {
  await t?.close();
});

const patch = (address: string, notify: boolean, as: Record<string, unknown>) =>
  t.app.inject({
    method: 'PATCH',
    url: `/api/channel-links/telegram/${encodeURIComponent(address)}`,
    payload: { notify },
    ...as,
  });
const session = (cookie: string) => ({ cookies: { pb_session: cookie } });
const listed = async () =>
  Object.fromEntries(
    (
      await t.app.inject({
        method: 'GET',
        url: '/api/channel-links?channel=telegram',
        headers: { authorization: `Bearer ${extensionToken}` },
      })
    )
      .json()
      .map((link: { address: string; notify: boolean }) => [link.address, link.notify]),
  );

describe('the notifications switch of a linked chat', () => {
  it('is on for every chat at first, in the link list and on the account page', async () => {
    expect(await listed()).toEqual({ '101': true, '-201': true, '301': true });
    const mine = await t.app.inject({
      method: 'GET',
      url: '/api/channel-links/mine',
      ...session(whiskers),
    });
    expect(mine.json().map((link: { notify: boolean }) => link.notify)).toEqual([true, true]);
  });

  it('lets a person turn it off for their own private chat and the group they linked', async () => {
    const own = await patch('101', false, session(whiskers));
    expect(own.statusCode).toBe(200);
    expect(own.json()).toMatchObject({ address: '101', notify: false });
    expect((await patch('-201', false, session(whiskers))).statusCode).toBe(200);
    expect(await listed()).toEqual({ '101': false, '-201': false, '301': true });
  });

  it('refuses anyone else without settings.manage', async () => {
    const other = await patch('101', true, session(socks));
    expect(other.statusCode).toBe(403);
    expect(other.json().code).toBe('missing_permission');
    expect((await patch('301', false, session(whiskers))).statusCode).toBe(403);
    expect(
      (await patch('101', true, { headers: { authorization: `Bearer ${extensionToken}` } }))
        .statusCode,
    ).toBe(403);
    expect(await listed()).toEqual({ '101': false, '-201': false, '301': true });
  });

  it('lets an admin change any chat', async () => {
    expect((await patch('-201', true, session(admin))).statusCode).toBe(200);
    expect(await listed()).toEqual({ '101': false, '-201': true, '301': true });
  });

  it('answers 404 for a chat that is not linked', async () => {
    const response = await patch('999', false, session(admin));
    expect(response.statusCode).toBe(404);
    expect(response.json().code).toBe('link_not_found');
  });
});
