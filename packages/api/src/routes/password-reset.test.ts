import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resetCommand } from '../auth/reset-command.ts';
import { createTestApp, type TestApp } from '../test-app.ts';

const FARM = 'https://farm.catfarm.example';
const MINUTE = 60_000;

let t: TestApp;
let admin: string;
let minaId: string;
/** A token that may ask for reset links, as an administrator gives the bot. */
let bot: string;
/** Each test signs in from its own address, so failures of one lock nothing in another. */
let client = 0;

beforeAll(async () => {
  t = await createTestApp({ publicUrl: FARM });
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  minaId = (await t.createUser('mina', 'meow-meow', ['operator'])).id;
  admin = await t.login('whiskers', 'purr-purr');
  bot = await tokenOf('telegram', ['channels.link', 'passwords.reset']);
  await link('501', 'private', 'meow-meow');
});

afterAll(async () => {
  await t?.close();
});

async function tokenOf(name: string, permissions: string[], cookie = admin): Promise<string> {
  const created = await t.app.inject({
    method: 'POST',
    url: '/api/tokens',
    cookies: { pb_session: cookie },
    payload: { name, permissions },
  });
  expect(created.statusCode).toBe(201);
  return created.json().token;
}

/** Links a Telegram chat to mina. */
async function link(address: string, chatKind: 'private' | 'group', password: string) {
  const code = await t.app.inject({
    method: 'POST',
    url: '/api/channel-links/codes',
    cookies: { pb_session: await t.login('mina', password) },
    payload: { channel: 'telegram' },
  });
  const redeemed = await t.app.inject({
    method: 'POST',
    url: '/api/channel-links/redeem',
    headers: { authorization: `Bearer ${bot}` },
    payload: { channel: 'telegram', address, code: code.json().code, chatKind },
  });
  expect(redeemed.statusCode).toBe(200);
}

const post = (url: string, payload: Record<string, unknown>, remoteAddress = `192.0.2.${client}`) =>
  t.app.inject({ method: 'POST', url, payload, remoteAddress });

const signIn = (password: string, username = 'mina') =>
  post('/api/auth/login', { username, password });

const reset = (token: string, newPassword: string) =>
  post('/api/auth/password-reset', { token, newPassword });

const forUser = (id: string, cookie = admin) =>
  t.app.inject({
    method: 'POST',
    url: `/api/users/${id}/password-reset`,
    cookies: { pb_session: cookie },
  });

const fromChat = (address: string, token = bot) =>
  t.app.inject({
    method: 'POST',
    url: `/api/channel-links/telegram/${address}/password-reset`,
    headers: { authorization: `Bearer ${token}` },
  });

const tokenIn = (url: string): string => url.split('#')[1] as string;

async function linkToken(id = minaId): Promise<string> {
  client += 1;
  const made = await forUser(id);
  expect(made.statusCode).toBe(201);
  return tokenIn(made.json().path);
}

describe('a reset link', () => {
  it('sets the password once, ends the sessions and keeps the API tokens', async () => {
    const token = await linkToken();
    const session = await t.login('mina', 'meow-meow');
    const lights = await tokenOf('lights', ['printers.view'], session);
    const check = await post('/api/auth/password-reset/check', { token });
    expect(check.json()).toMatchObject({ username: 'mina' });

    const done = await reset(token, 'soft-paws');
    expect(done.statusCode).toBe(204);
    expect(done.cookies).toEqual([]);
    const me = await t.app.inject({ url: '/api/auth/me', cookies: { pb_session: session } });
    expect(me.statusCode).toBe(401);
    expect((await signIn('meow-meow')).statusCode).toBe(401);
    expect((await signIn('soft-paws')).statusCode).toBe(200);
    const kept = await t.app.inject({
      url: '/api/auth/me',
      headers: { authorization: `Bearer ${lights}` },
    });
    expect(kept.statusCode).toBe(200);

    const again = await reset(token, 'hard-claws');
    expect(again.statusCode).toBe(400);
    expect(again.json().code).toBe('invalid_reset_link');
    expect((await post('/api/auth/password-reset/check', { token })).statusCode).toBe(400);
  });

  it('works for one of two requests at once', async () => {
    const token = await linkToken();
    const answers = await Promise.all([reset(token, 'soft-paws'), reset(token, 'soft-paws')]);
    expect(answers.map((answer) => answer.statusCode).sort()).toEqual([204, 400]);
  });

  it('runs out after an hour', async () => {
    const token = await linkToken();
    t.clock.advance(61 * MINUTE);
    expect((await reset(token, 'late-cat-1')).json().code).toBe('invalid_reset_link');
  });

  it('stops when a new one is made, when the password changes and when the user is blocked', async () => {
    const first = await linkToken();
    const second = await linkToken();
    expect((await reset(first, 'late-cat-1')).statusCode).toBe(400);
    const patch = (payload: Record<string, unknown>) =>
      t.app.inject({
        method: 'PATCH',
        url: `/api/users/${minaId}`,
        cookies: { pb_session: admin },
        payload,
      });
    expect((await patch({ password: 'soft-paws' })).statusCode).toBe(200);
    expect((await reset(second, 'late-cat-1')).statusCode).toBe(400);

    const third = await linkToken();
    const block = (action: 'block' | 'unblock') =>
      t.app.inject({
        method: 'POST',
        url: `/api/users/${minaId}/${action}`,
        cookies: { pb_session: admin },
      });
    expect((await block('block')).statusCode).toBe(200);
    expect((await reset(third, 'late-cat-1')).statusCode).toBe(400);
    const refused = await forUser(minaId);
    expect(refused.statusCode).toBe(400);
    expect(refused.json().code).toBe('user_blocked');
    expect((await fromChat('501')).statusCode).toBe(404);
    expect((await block('unblock')).statusCode).toBe(200);
    expect((await reset(third, 'late-cat-1')).statusCode).toBe(400);
  });

  it('lets the person in at once after they locked themselves out', async () => {
    const token = await linkToken();
    for (let i = 0; i < 5; i++) await signIn('no-idea-1');
    expect((await signIn('soft-paws')).statusCode).toBe(429);
    expect((await reset(token, 'soft-paws')).statusCode).toBe(204);
    expect((await signIn('soft-paws')).statusCode).toBe(200);
  });

  it('locks an address that guesses', async () => {
    client += 1;
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) codes.push((await reset(`pb_guess${i}`, 'cat-burglar')).statusCode);
    expect(codes).toEqual([400, 400, 400, 400, 429, 429]);
    const token = tokenIn((await forUser(minaId)).json().path);
    expect((await reset(token, 'cat-burglar')).statusCode).toBe(429);
    expect((await signIn('soft-paws')).statusCode).toBe(200);
  });

  it('needs a password of eight characters and stays usable after a refusal', async () => {
    const token = await linkToken();
    expect((await reset(token, 'short')).statusCode).toBe(400);
    expect((await reset(token, 'soft-paws')).statusCode).toBe(204);
  });
});

describe('a link from an administrator', () => {
  it('carries the farm’s address and is for users.manage only', async () => {
    const made = (await forUser(minaId)).json();
    expect(made.url).toBe(`${FARM}${made.path}`);
    expect(made.path).toMatch(/^\/reset-password#pb_/);
    const mina = await t.login('mina', 'soft-paws');
    expect((await forUser(minaId, mina)).statusCode).toBe(403);
  });

  it('is not made for a kiosk or an unknown user', async () => {
    const kiosk = await t.kiosks.create({ name: 'Shelf', kind: 'touch', roles: [] }, t.clock.now());
    expect((await forUser(kiosk.id)).statusCode).toBe(404);
    expect((await forUser('00000000-0000-4000-8000-000000000000')).statusCode).toBe(404);
  });
});

describe('a link from the chat', () => {
  it('goes to a linked private chat only, for 15 minutes', async () => {
    t.clock.advance(61 * MINUTE);
    client += 1;
    const made = await fromChat('501');
    expect(made.statusCode).toBe(201);
    expect(made.json().url).toMatch(`${FARM}/reset-password#pb_`);
    t.clock.advance(16 * MINUTE);
    expect((await reset(tokenIn(made.json().url), 'soft-paws')).statusCode).toBe(400);

    await link('-502', 'group', 'soft-paws');
    expect((await fromChat('-502')).statusCode).toBe(404);
    expect((await fromChat('999')).statusCode).toBe(404);
  });

  it('needs passwords.reset, which linking chats does not give', async () => {
    const plain = await tokenOf('plain bot', ['channels.link']);
    expect((await fromChat('501', plain)).statusCode).toBe(403);
  });

  it('gives three links an hour', async () => {
    t.clock.advance(61 * MINUTE);
    const codes: number[] = [];
    for (let i = 0; i < 4; i++) codes.push((await fromChat('501')).statusCode);
    expect(codes).toEqual([201, 201, 201, 429]);
    t.clock.advance(61 * MINUTE);
    expect((await fromChat('501')).statusCode).toBe(201);
  });

  it('says when the farm has no address for the link', async () => {
    const bare = await createTestApp();
    try {
      const user = await bare.createUser('whiskers', 'purr-purr', ['admin']);
      const session = await bare.login('whiskers', 'purr-purr');
      const made = await bare.app.inject({
        method: 'POST',
        url: '/api/tokens',
        cookies: { pb_session: session },
        payload: { name: 'telegram', permissions: ['channels.link', 'passwords.reset'] },
      });
      const headers = { authorization: `Bearer ${made.json().token}` };
      const code = await bare.app.inject({
        method: 'POST',
        url: '/api/channel-links/codes',
        cookies: { pb_session: session },
        payload: { channel: 'telegram' },
      });
      await bare.app.inject({
        method: 'POST',
        url: '/api/channel-links/redeem',
        headers,
        payload: {
          channel: 'telegram',
          address: '7',
          code: code.json().code,
          chatKind: 'private',
        },
      });
      const refused = await bare.app.inject({
        method: 'POST',
        url: '/api/channel-links/telegram/7/password-reset',
        headers,
      });
      expect(refused.statusCode).toBe(409);
      expect(refused.json().code).toBe('public_url_missing');
      const byAdmin = await bare.app.inject({
        method: 'POST',
        url: `/api/users/${user.id}/password-reset`,
        cookies: { pb_session: session },
      });
      expect(byAdmin.json()).toMatchObject({ url: null });
    } finally {
      await bare.close();
    }
  });
});

describe('the server command', () => {
  const run = (username: string | undefined, publicUrl: string | null = FARM) =>
    resetCommand(username, { ...t, publicUrl });

  it('prints a link that works', async () => {
    client += 1;
    const text = await run('mina');
    const url = /https:\S+/.exec(text)?.[0] as string;
    expect((await reset(tokenIn(url), 'soft-paws')).statusCode).toBe(204);
  });

  it('prints the path when the farm has no public address', async () => {
    expect(await run('mina', null)).toMatch(/\n {2}\/reset-password#pb_/);
  });

  it('lists the admins without a name, and refuses an unknown one', async () => {
    const text = await run(undefined);
    expect(text).toContain('whiskers');
    expect(text).not.toContain('mina');
    await expect(run('nobody')).rejects.toThrow('No user is called nobody');
  });
});
