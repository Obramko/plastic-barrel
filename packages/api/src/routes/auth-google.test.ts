import type { LightMyRequestResponse } from 'fastify';
import { allowInsecureRequests } from 'openid-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeGoogle, type FakeGoogleAccount } from '../auth/fake-google.ts';
import { usernameFromEmail } from '../auth/google.ts';
import { createTestApp, type TestApp } from '../test-app.ts';

const FARM = 'https://farm.catfarm.example';
const CLIENT_ID = '1234-whiskers.apps.googleusercontent.com';
const CLIENT_SECRET = 'test-secret-catnip';

let google: FakeGoogle;
let t: TestApp;
let admin: string;
/** Each test signs in from its own address, so the sign-in throttle of one does not reach another. */
let nextAddress = 1;
const freshAddress = () => `10.0.7.${nextAddress++}`;

beforeAll(async () => {
  // The ID tokens are checked against the system time by the client library.
  google = new FakeGoogle({ clientSecret: CLIENT_SECRET, now: () => new Date() });
  await google.start();
  t = await createTestApp({
    googleIssuer: { url: new URL(google.url), configure: allowInsecureRequests },
  });
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  admin = await t.login('whiskers', 'purr-purr');
});

afterAll(async () => {
  await t?.close();
  await google?.stop();
});

async function setFarm(payload: Record<string, unknown>) {
  const response = await t.app.inject({
    method: 'PUT',
    url: '/api/settings/farm',
    cookies: { pb_session: admin },
    payload,
  });
  expect(response.statusCode).toBe(200);
}

async function setUp() {
  await setFarm({ publicUrl: FARM, googleClientId: CLIENT_ID, googleNewUsers: 'off' });
  await t.secrets.set('google_client_secret', CLIENT_SECRET, t.clock.now());
}

function cookieOf(response: LightMyRequestResponse, name: string) {
  return response.cookies.find((cookie) => cookie.name === name);
}

async function start(options: { purpose?: string; session?: string; address: string }) {
  const response = await t.app.inject({
    method: 'GET',
    url: `/api/auth/google/start${options.purpose === undefined ? '' : `?purpose=${options.purpose}`}`,
    remoteAddress: options.address,
    ...(options.session === undefined ? {} : { cookies: { pb_session: options.session } }),
  });
  return { response, flow: cookieOf(response, 'pb_google')?.value };
}

async function callback(options: {
  query: string;
  flow: string | undefined;
  session?: string;
  address: string;
}) {
  const cookies: Record<string, string> = {};
  if (options.flow !== undefined) cookies.pb_google = options.flow;
  if (options.session !== undefined) cookies.pb_session = options.session;
  return t.app.inject({
    method: 'GET',
    url: `/api/auth/google/callback?${options.query}`,
    remoteAddress: options.address,
    cookies,
  });
}

/** The whole flow: start, pick the account at the fake Google, come back. */
async function signInWith(
  account: FakeGoogleAccount,
  options: {
    purpose?: string;
    session?: string;
    address?: string;
    claims?: Record<string, unknown>;
  } = {},
) {
  const address = options.address ?? freshAddress();
  const started = await start({ ...options, address });
  expect(started.response.statusCode).toBe(302);
  const { code, state } = google.authorize(
    started.response.headers.location as string,
    account,
    options.claims,
  );
  const response = await callback({
    query: new URLSearchParams({ code, state }).toString(),
    flow: started.flow,
    address,
    ...(options.session === undefined ? {} : { session: options.session }),
  });
  return { response, code, state, address };
}

async function meWith(session: string | undefined) {
  return t.app.inject({
    method: 'GET',
    url: '/api/auth/me',
    cookies: { pb_session: session ?? '' },
  });
}

const luna: FakeGoogleAccount = {
  sub: '5001',
  email: 'Luna.Cat@catfarm.example',
  email_verified: true,
  hd: 'catfarm.example',
};

describe('which ways of signing in the page offers', () => {
  const providers = async () =>
    (await t.app.inject({ method: 'GET', url: '/api/auth/providers' })).json();

  it('offers Google only with the client ID, the secret and the public address', async () => {
    expect(await providers()).toMatchObject({ google: false });
    await setFarm({ googleClientId: CLIENT_ID });
    await t.secrets.set('google_client_secret', CLIENT_SECRET, t.clock.now());
    expect(await providers()).toMatchObject({ google: false });
    await setFarm({ publicUrl: FARM });
    expect(await providers()).toMatchObject({ google: true });
    await t.secrets.clear('google_client_secret');
    expect(await providers()).toMatchObject({ google: false });
    await setUp();
    expect(await providers()).toMatchObject({ google: true });
  });
});

describe('starting sign-in with Google', () => {
  beforeAll(setUp);

  it('sends the browser to the issuer with PKCE, state and nonce, and keeps them on the server', async () => {
    const { response, flow } = await start({ address: freshAddress() });
    expect(response.statusCode).toBe(302);
    const location = new URL(response.headers.location as string);
    expect(`${location.origin}${location.pathname}`).toBe(`${google.url}/authorize`);
    const query = location.searchParams;
    expect(query.get('client_id')).toBe(CLIENT_ID);
    expect(query.get('response_type')).toBe('code');
    expect(query.get('scope')).toBe('openid email profile');
    expect(query.get('redirect_uri')).toBe(`${FARM}/api/auth/google/callback`);
    expect(query.get('code_challenge_method')).toBe('S256');
    expect(query.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(query.get('state')).toBeTruthy();
    expect(query.get('nonce')).toBeTruthy();
    const cookie = cookieOf(response, 'pb_google');
    expect(cookie).toMatchObject({
      httpOnly: true,
      sameSite: 'Lax',
      path: '/api/auth/google',
      maxAge: 600,
    });
    // The cookie names the flow; the state, nonce and verifier are not in it.
    expect(flow).not.toContain(query.get('state'));
    expect(response.headers.location).not.toContain(flow);
  });

  it('linking needs a signed-in person', async () => {
    const { response } = await start({ purpose: 'link', address: freshAddress() });
    expect(response.statusCode).toBe(401);
  });

  it('fails back to the sign-in page while Google is not set up', async () => {
    await setFarm({ publicUrl: '' });
    const { response } = await start({ address: freshAddress() });
    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe('/?signIn=failed');
    await setUp();
  });
});

describe('finishing sign-in with Google', () => {
  beforeAll(setUp);

  it('signs a linked account’s user in with a session like a password sign-in', async () => {
    const tiger = await t.createUser('tiger', 'roar-roar', ['operator']);
    await t.identities.link({
      provider: 'google',
      subject: '1001',
      email: 'tiger@catfarm.example',
      domain: 'catfarm.example',
      userId: tiger.id,
      now: t.clock.now(),
    });
    const { response } = await signInWith({
      sub: '1001',
      email: 'tiger@catfarm.example',
      email_verified: true,
      hd: 'catfarm.example',
    });
    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe(`${FARM}/`);
    const session = cookieOf(response, 'pb_session');
    expect(session).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/' });
    expect(session?.expires).toEqual(new Date(t.clock.now().getTime() + 14 * 24 * 3600 * 1000));
    expect((await meWith(session?.value)).json()).toMatchObject({
      username: 'tiger',
      awaitingRoleSince: null,
    });
    // The flow is over: its cookie goes.
    expect(cookieOf(response, 'pb_google')?.value).toBe('');
  });

  it('sends a blocked person back to the sign-in page, which says so', async () => {
    const shadow = await t.createUser('shadow', 'roar-roar', ['operator']);
    await t.identities.link({
      provider: 'google',
      subject: '1002',
      email: 'shadow@catfarm.example',
      domain: 'catfarm.example',
      userId: shadow.id,
      now: t.clock.now(),
    });
    const tiger = (await t.accounts.findUserByUsername('tiger'))?.id as string;
    await t.accounts.blockUser(shadow.id, tiger, t.clock.now());
    const { response } = await signInWith({
      sub: '1002',
      email: 'shadow@catfarm.example',
      email_verified: true,
      hd: 'catfarm.example',
    });
    expect(response.headers.location).toBe(`${FARM}/?signIn=blocked`);
    expect(cookieOf(response, 'pb_session')).toBeUndefined();
  });

  it('sends an account linked to nobody back with its address while new users are off', async () => {
    const before = await t.accounts.countUsers();
    const { response } = await signInWith({
      sub: '9001',
      email: 'stray@example.com',
      email_verified: true,
    });
    expect(response.headers.location).toBe(`${FARM}/?signIn=not_linked&email=stray%40example.com`);
    expect(cookieOf(response, 'pb_session')).toBeUndefined();
    expect(await t.accounts.countUsers()).toBe(before);
  });

  it('creates a user without roles for a verified account of a listed domain', async () => {
    await setFarm({ googleNewUsers: 'on', googleDomains: 'catfarm.example,kittens.example' });
    const { response } = await signInWith(luna);
    expect(response.headers.location).toBe(`${FARM}/`);
    const me = (await meWith(cookieOf(response, 'pb_session')?.value)).json();
    expect(me).toMatchObject({
      username: 'luna.cat',
      roles: [],
      permissions: [],
      // The web shows such a person that they wait for a role.
      awaitingRoleSince: t.clock.now().toISOString(),
    });
    const user = await t.accounts.getUser(me.id);
    expect(user?.awaitingRoleSince).toEqual(t.clock.now());
    expect((await t.identities.find('google', '5001'))?.userId).toBe(me.id);
    // It has no password, so nobody signs in as it with one.
    const login = await t.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      remoteAddress: freshAddress(),
      payload: { username: 'luna.cat', password: '' },
    });
    expect(login.statusCode).toBe(401);
  });

  it('makes the username unique with a number', async () => {
    const { response } = await signInWith({ ...luna, sub: '5002', hd: 'kittens.example' });
    const me = (await meWith(cookieOf(response, 'pb_session')?.value)).json();
    expect(me.username).toBe('luna.cat-2');
  });

  it.each([
    ['without a Workspace domain', { sub: '6001', email: 'cat@example.com', email_verified: true }],
    ['of a domain not listed', { ...luna, sub: '6002', hd: 'dogfarm.example' }],
    ['whose address is not verified', { ...luna, sub: '6003', email_verified: false }],
  ])('creates nobody for an account %s', async (_, account) => {
    const before = await t.accounts.countUsers();
    const { response } = await signInWith(account);
    expect(response.headers.location).toMatch(new RegExp(`^${FARM}/\\?signIn=not_linked&email=`));
    expect(await t.accounts.countUsers()).toBe(before);
  });

  it('fails a callback without its cookie', async () => {
    const address = freshAddress();
    const started = await start({ address });
    const { code, state } = google.authorize(started.response.headers.location as string, luna);
    const response = await callback({
      query: `code=${code}&state=${state}`,
      flow: undefined,
      address,
    });
    expect(response.headers.location).toBe(`${FARM}/?signIn=failed`);
  });

  it('fails a callback with a wrong state and never asks for tokens', async () => {
    const address = freshAddress();
    const started = await start({ address });
    const { code } = google.authorize(started.response.headers.location as string, luna);
    const before = google.tokenRequests;
    const response = await callback({
      query: `code=${code}&state=nope`,
      flow: started.flow,
      address,
    });
    expect(response.headers.location).toBe(`${FARM}/?signIn=failed`);
    expect(cookieOf(response, 'pb_session')).toBeUndefined();
    expect(google.tokenRequests).toBe(before);
  });

  it('fails a code used before', async () => {
    const first = await signInWith(luna);
    expect(first.response.headers.location).toBe(`${FARM}/`);
    const again = await start({ address: first.address });
    const state = new URL(again.response.headers.location as string).searchParams.get('state');
    const response = await callback({
      query: `code=${first.code}&state=${state}`,
      flow: again.flow,
      address: first.address,
    });
    expect(response.headers.location).toBe(`${FARM}/?signIn=failed`);
  });

  it('fails an ID token with another nonce', async () => {
    const { response } = await signInWith(luna, { claims: { nonce: 'not-the-farms' } });
    expect(response.headers.location).toBe(`${FARM}/?signIn=failed`);
    expect(cookieOf(response, 'pb_session')).toBeUndefined();
  });

  it('fails an ID token for another client', async () => {
    const { response } = await signInWith(luna, { claims: { aud: 'someone-else' } });
    expect(response.headers.location).toBe(`${FARM}/?signIn=failed`);
  });

  it('fails a flow older than 10 minutes', async () => {
    const address = freshAddress();
    const started = await start({ address });
    const { code, state } = google.authorize(started.response.headers.location as string, luna);
    t.clock.advance(11 * 60 * 1000);
    const response = await callback({
      query: `code=${code}&state=${state}`,
      flow: started.flow,
      address,
    });
    expect(response.headers.location).toBe(`${FARM}/?signIn=failed`);
  });

  it('a flow finishes once', async () => {
    const address = freshAddress();
    const started = await start({ address });
    const { code, state } = google.authorize(started.response.headers.location as string, luna);
    const query = `code=${code}&state=${state}`;
    expect((await callback({ query, flow: started.flow, address })).headers.location).toBe(
      `${FARM}/`,
    );
    expect((await callback({ query, flow: started.flow, address })).headers.location).toBe(
      `${FARM}/?signIn=failed`,
    );
  });

  it('counts failed attempts against the sign-in limit of the address', async () => {
    const address = freshAddress();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await callback({ query: 'code=x&state=y', flow: 'unknown', address });
      expect(response.headers.location).toBe(`${FARM}/?signIn=failed`);
    }
    const locked = await callback({ query: 'code=x&state=y', flow: 'unknown', address });
    expect(locked.headers.location).toBe(`${FARM}/?signIn=throttled`);
    const { response } = await start({ address });
    expect(response.headers.location).toBe(`${FARM}/?signIn=throttled`);
    // Another address is not locked.
    expect((await signInWith(luna)).response.headers.location).toBe(`${FARM}/`);
  });
});

describe('linking Google to your account', () => {
  let mittens: string;
  let mittensId: string;

  beforeAll(async () => {
    await setUp();
    mittensId = (await t.createUser('mittens', 'mew-mew-mew', ['operator'])).id;
    mittens = await t.login('mittens', 'mew-mew-mew');
  });

  it('links the account to the person signed in', async () => {
    const { response } = await signInWith(
      { sub: '7001', email: 'mittens@example.com', email_verified: true },
      { purpose: 'link', session: mittens },
    );
    expect(response.headers.location).toBe(`${FARM}/account?google=linked`);
    expect(await t.identities.find('google', '7001')).toMatchObject({
      userId: mittensId,
      email: 'mittens@example.com',
      domain: null,
    });
    const listed = await t.app.inject({
      method: 'GET',
      url: '/api/me/identities',
      cookies: { pb_session: mittens },
    });
    expect(listed.json()).toEqual({
      password: true,
      identities: [
        {
          provider: 'google',
          email: 'mittens@example.com',
          createdAt: t.clock.now().toISOString(),
        },
      ],
    });
  });

  it('says the account is taken when another user holds it', async () => {
    const { response } = await signInWith(
      { sub: '1001', email: 'tiger@catfarm.example', email_verified: true },
      { purpose: 'link', session: mittens },
    );
    expect(response.headers.location).toBe(`${FARM}/account?google=taken`);
    expect((await t.identities.find('google', '1001'))?.userId).not.toBe(mittensId);
  });

  it('names the holder to a person who may see users', async () => {
    const { response } = await signInWith(
      { sub: '1001', email: 'tiger@catfarm.example', email_verified: true },
      { purpose: 'link', session: admin },
    );
    expect(response.headers.location).toBe(`${FARM}/account?google=taken&user=tiger`);
  });

  it('a link that fails returns to the account page', async () => {
    const { response } = await signInWith(
      { sub: '7001', email: 'mittens@example.com', email_verified: true },
      { purpose: 'link', session: mittens, claims: { nonce: 'not-the-farms' } },
    );
    expect(response.headers.location).toBe(`${FARM}/account?google=failed`);
  });

  it('unlinks Google', async () => {
    const response = await t.app.inject({
      method: 'DELETE',
      url: '/api/me/identities/google',
      cookies: { pb_session: mittens },
    });
    expect(response.statusCode).toBe(204);
    expect(await t.identities.find('google', '7001')).toBeNull();
    const again = await t.app.inject({
      method: 'DELETE',
      url: '/api/me/identities/google',
      cookies: { pb_session: mittens },
    });
    expect(again.statusCode).toBe(404);
  });
});

describe('a user that signing in created', () => {
  let session: string;

  beforeAll(async () => {
    await setUp();
    await setFarm({ googleNewUsers: 'on', googleDomains: 'catfarm.example' });
    const { response } = await signInWith({
      sub: '8001',
      email: 'pounce@catfarm.example',
      email_verified: true,
      hd: 'catfarm.example',
    });
    session = cookieOf(response, 'pb_session')?.value ?? '';
  });

  it('shows on the Access tab with its address, waiting for a role', async () => {
    const users = await t.app.inject({
      method: 'GET',
      url: '/api/users',
      cookies: { pb_session: admin },
    });
    const pounce = users.json().find((user: { username: string }) => user.username === 'pounce');
    expect(pounce).toMatchObject({
      googleEmail: 'pounce@catfarm.example',
      awaitingRoleSince: t.clock.now().toISOString(),
      roles: [],
    });
    const whiskers = users
      .json()
      .find((user: { username: string }) => user.username === 'whiskers');
    expect(whiskers).toMatchObject({ googleEmail: null, awaitingRoleSince: null });
    const given = await t.app.inject({
      method: 'PATCH',
      url: `/api/users/${pounce.id}`,
      cookies: { pb_session: admin },
      payload: { roles: ['viewer'] },
    });
    expect(given.json()).toMatchObject({
      awaitingRoleSince: null,
      googleEmail: 'pounce@catfarm.example',
    });
  });

  it('cannot unlink Google before it has a password', async () => {
    const listed = await t.app.inject({
      method: 'GET',
      url: '/api/me/identities',
      cookies: { pb_session: session },
    });
    expect(listed.json().password).toBe(false);
    const response = await t.app.inject({
      method: 'DELETE',
      url: '/api/me/identities/google',
      cookies: { pb_session: session },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json().code).toBe('password_required');
  });

  it('sets its first password without a current one, then signs in with it', async () => {
    const set = await t.app.inject({
      method: 'POST',
      url: '/api/auth/password',
      cookies: { pb_session: session },
      payload: { newPassword: 'pounce-pounce', endOtherSessions: false },
    });
    expect(set.statusCode).toBe(204);
    const login = await t.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      remoteAddress: freshAddress(),
      payload: { username: 'pounce', password: 'pounce-pounce' },
    });
    expect(login.statusCode).toBe(200);
    // Now the current password is asked for again.
    const change = await t.app.inject({
      method: 'POST',
      url: '/api/auth/password',
      cookies: { pb_session: session },
      payload: { newPassword: 'pounce-again', endOtherSessions: false },
    });
    expect(change.statusCode).toBe(400);
  });
});

describe('the username of a new user', () => {
  it.each([
    ['Luna.Cat@catfarm.example', 'luna.cat'],
    ['whiskers+farm@catfarm.example', 'whiskers-farm'],
    ['Мурчик@catfarm.example', 'user'],
    ['-.tiger.-@catfarm.example', 'tiger'],
  ])('comes from %s as %s', (email, username) => {
    expect(usernameFromEmail(email)).toBe(username);
  });
});
