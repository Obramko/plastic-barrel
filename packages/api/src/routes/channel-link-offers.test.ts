import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let whiskers: string;
let socks: string;
let extension: Record<string, string>;
let whiskersToken: Record<string, string>;
let whiskersId: string;

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('mittens', 'purr-purr', ['admin']);
  whiskersId = (await t.createUser('whiskers', 'meow-meow', ['operator'])).id;
  await t.createUser('socks', 'mew-mew', ['viewer']);
  const admin = await t.login('mittens', 'purr-purr');
  whiskers = await t.login('whiskers', 'meow-meow');
  socks = await t.login('socks', 'mew-mew');
  const token = async (cookie: string, name: string, permissions: string[]) =>
    (
      await t.app.inject({
        method: 'POST',
        url: '/api/tokens',
        cookies: { pb_session: cookie },
        payload: { name, permissions },
      })
    ).json().token as string;
  extension = { authorization: `Bearer ${await token(admin, 'google-chat', ['channels.link'])}` };
  whiskersToken = {
    authorization: `Bearer ${await token(whiskers, 'laser-mouse', ['printers.view'])}`,
  };
});

afterAll(async () => {
  await t?.close();
});

const offer = (payload: Record<string, unknown>, headers = extension) =>
  t.app.inject({ method: 'POST', url: '/api/channel-links/offers', headers, payload });
const read = (token: string, as: Record<string, unknown> = { cookies: { pb_session: whiskers } }) =>
  t.app.inject({ method: 'GET', url: `/api/channel-links/offers/${token}`, ...as });
const accept = (
  token: string,
  as: Record<string, unknown> = { cookies: { pb_session: whiskers } },
) => t.app.inject({ method: 'POST', url: `/api/channel-links/offers/${token}/accept`, ...as });

describe('link offers', () => {
  it('gives the extension a token for 15 minutes and keeps only its hash', async () => {
    const response = await offer({
      channel: 'google-chat',
      address: 'spaces/dm-whiskers',
      chatKind: 'private',
      actor: 'users/101',
    });
    expect(response.statusCode).toBe(201);
    const { token, expiresAt } = response.json();
    expect(token).toMatch(/^[A-Za-z0-9_-]{32,}$/);
    expect(new Date(expiresAt).getTime()).toBe(t.clock.now().getTime() + 15 * 60_000);
    const rows = await t.database.db.selectFrom('channel_link_offers').selectAll().execute();
    expect(rows).toEqual([
      expect.objectContaining({
        token_hash: createHash('sha256').update(token).digest('hex'),
        address: 'spaces/dm-whiskers',
      }),
    ]);
    expect(JSON.stringify(rows)).not.toContain(token);
  });

  it('is made by an extension only', async () => {
    const response = await t.app.inject({
      method: 'POST',
      url: '/api/channel-links/offers',
      cookies: { pb_session: socks },
      payload: { channel: 'google-chat', address: 'spaces/x' },
    });
    expect(response.statusCode).toBe(403);
  });

  it('names the chat to a signed-in person and links it to whoever accepts, once', async () => {
    const { token } = (
      await offer({
        channel: 'google-chat',
        address: 'spaces/cat-farm',
        chatKind: 'group',
        title: 'Cat farm',
        actor: 'users/101',
      })
    ).json();
    const shown = await read(token);
    expect(shown.statusCode).toBe(200);
    expect(shown.json()).toEqual({
      channel: 'google-chat',
      chatKind: 'group',
      title: 'Cat farm',
      expiresAt: new Date(t.clock.now().getTime() + 15 * 60_000).toISOString(),
    });

    const accepted = await accept(token);
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json()).toMatchObject({
      channel: 'google-chat',
      address: 'spaces/cat-farm',
      chatKind: 'group',
      title: 'Cat farm',
      username: 'whiskers',
      notify: true,
    });
    expect(await t.channels.getLink('google-chat', 'spaces/cat-farm')).toMatchObject({
      userId: whiskersId,
      title: 'Cat farm',
      actor: null,
    });

    const again = await accept(token, { cookies: { pb_session: socks } });
    expect(again.statusCode).toBe(400);
    expect(again.json().code).toBe('invalid_link_offer');
    expect((await read(token)).json().code).toBe('invalid_link_offer');
  });

  it('keeps the person’s id on a private chat it links', async () => {
    const { token } = (
      await offer({ channel: 'google-chat', address: 'spaces/dm-101', actor: 'users/101' })
    ).json();
    expect((await accept(token)).json()).toMatchObject({ chatKind: 'private', title: null });
    expect(await t.channels.getLink('google-chat', 'spaces/dm-101')).toMatchObject({
      chatKind: 'private',
      actor: 'users/101',
    });
  });

  it('refuses an expired offer', async () => {
    const { token } = (await offer({ channel: 'google-chat', address: 'spaces/dm-late' })).json();
    t.clock.advance(15 * 60_000);
    const shown = await read(token);
    expect(shown.statusCode).toBe(400);
    expect(shown.json().code).toBe('invalid_link_offer');
    expect((await accept(token)).json().code).toBe('invalid_link_offer');
    expect(await t.channels.getLink('google-chat', 'spaces/dm-late')).toBeNull();
  });

  it('refuses an unknown token', async () => {
    expect((await read('not-a-real-token')).json().code).toBe('invalid_link_offer');
    expect((await accept('not-a-real-token')).json().code).toBe('invalid_link_offer');
  });

  it('is read and accepted from a signed-in session, never with a token', async () => {
    const { token } = (await offer({ channel: 'google-chat', address: 'spaces/dm-token' })).json();
    expect((await read(token, { headers: whiskersToken })).statusCode).toBe(403);
    const refused = await accept(token, { headers: whiskersToken });
    expect(refused.statusCode).toBe(403);
    expect(refused.json().code).toBe('session_required');
    expect((await read(token, {})).statusCode).toBe(401);
    expect((await accept(token)).statusCode).toBe(200);
  });
});
