import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

// The test app trusts its loopback peer as a proxy, the way the server trusts nginx, and the tunnel's
// container behind it.
const PROXY = '127.0.0.1';
const TUNNEL = '172.18.0.9';
let t: TestApp;
let next = 1;

/** A client address of its own for each test, so counts never meet across tests. */
function clientAddress(): string {
  next += 1;
  return `203.0.113.${next}`;
}

beforeAll(async () => {
  t = await createTestApp({ trustedProxies: [PROXY, TUNNEL] });
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('mittens', 'mew-mew-mew', ['viewer']);
});

afterAll(async () => {
  await t?.close();
});

function signIn(username: string, password: string, forwardedFor: string, remoteAddress = PROXY) {
  return t.app.inject({
    method: 'POST',
    url: '/api/auth/login',
    remoteAddress,
    headers: { 'x-forwarded-for': forwardedFor },
    payload: { username, password },
  });
}

/** A sign-in with any headers, from any peer. */
function signInWith(headers: Record<string, string>, remoteAddress = PROXY) {
  return t.app.inject({
    method: 'POST',
    url: '/api/auth/login',
    remoteAddress,
    headers,
    payload: { username: 'whiskers', password: 'hiss' },
  });
}

describe('client address from the Cloudflare tunnel', () => {
  it('counts each visitor apart by CF-Connecting-IP when the tunnel names no client', async () => {
    const visitor = clientAddress();
    const tunnel = (address: string) =>
      signInWith({ 'x-forwarded-for': TUNNEL, 'cf-connecting-ip': address });
    for (let i = 0; i < 4; i++) expect((await tunnel(visitor)).statusCode).toBe(401);
    // Another visitor through the same tunnel has a count of its own.
    expect((await tunnel(clientAddress())).statusCode).toBe(401);
    expect((await tunnel(visitor)).statusCode).toBe(429);
  });

  it('ignores CF-Connecting-IP from a peer that is not a trusted proxy', async () => {
    const peer = clientAddress();
    for (let i = 0; i < 4; i++) {
      await signInWith({ 'cf-connecting-ip': `198.51.100.${i}` }, peer);
    }
    expect((await signInWith({ 'cf-connecting-ip': '198.51.100.99' }, peer)).statusCode).toBe(429);
  });

  it('ignores CF-Connecting-IP that a client sends through nginx itself', async () => {
    const direct = clientAddress();
    const forged = (i: number) =>
      signInWith({ 'x-forwarded-for': direct, 'cf-connecting-ip': `198.51.100.${i}` });
    for (let i = 0; i < 4; i++) await forged(i);
    expect((await forged(99)).statusCode).toBe(429);
  });
});

describe('sign-in attempt limit', () => {
  it('locks an account from an address at the fifth failure, with the wait to the client', async () => {
    const client = clientAddress();
    for (let i = 0; i < 4; i++) {
      expect((await signIn('whiskers', 'hiss', client)).statusCode).toBe(401);
    }
    const fifth = await signIn('whiskers', 'hiss', client);
    expect(fifth.statusCode).toBe(429);
    expect(fifth.headers['retry-after']).toBe('900');
    expect(fifth.json()).toEqual({
      code: 'too_many_attempts',
      error: 'Too many failed sign-in attempts; try again later',
      retryAfterSec: 900,
    });

    // The right password waits too; another address does not.
    expect((await signIn('whiskers', 'purr-purr', client)).statusCode).toBe(429);
    expect((await signIn('whiskers', 'purr-purr', clientAddress())).statusCode).toBe(200);

    t.clock.advance(15 * 60_000);
    expect((await signIn('whiskers', 'purr-purr', client)).statusCode).toBe(200);
  });

  it('answers a missing account exactly as an existing one', async () => {
    const client = clientAddress();
    for (let i = 0; i < 4; i++) {
      await signIn('whiskers', 'hiss', client);
      await signIn('ghost-cat', 'hiss', client);
    }
    const existing = await signIn('whiskers', 'hiss', client);
    const missing = await signIn('ghost-cat', 'hiss', client);
    expect(missing.statusCode).toBe(existing.statusCode);
    expect(missing.headers['retry-after']).toBe(existing.headers['retry-after']);
    expect(missing.json()).toEqual(existing.json());
  });

  it('starts the count afresh after a success', async () => {
    const client = clientAddress();
    for (let i = 0; i < 4; i++) await signIn('mittens', 'hiss', client);
    expect((await signIn('mittens', 'mew-mew-mew', client)).statusCode).toBe(200);
    for (let i = 0; i < 4; i++) {
      expect((await signIn('mittens', 'hiss', client)).statusCode).toBe(401);
    }
  });

  it('locks an address that tries many accounts', async () => {
    const client = clientAddress();
    for (let i = 0; i < 19; i++) {
      expect((await signIn(`stray-${i}`, 'hiss', client)).statusCode).toBe(401);
    }
    expect((await signIn('stray-19', 'hiss', client)).statusCode).toBe(429);
    expect((await signIn('mittens', 'mew-mew-mew', client)).statusCode).toBe(429);
  });

  it('ignores X-Forwarded-For from a peer that is not a trusted proxy', async () => {
    const peer = clientAddress();
    // A client that makes up a new address for each attempt is still counted at its own address.
    for (let i = 0; i < 4; i++) {
      await signIn('whiskers', 'hiss', `198.51.100.${i}`, peer);
    }
    expect((await signIn('whiskers', 'hiss', '198.51.100.99', peer)).statusCode).toBe(429);
  });

  it('limits the current password of a password change the same way', async () => {
    const cookie = await t.login('mittens', 'mew-mew-mew');
    const change = (currentPassword: string) =>
      t.app.inject({
        method: 'POST',
        url: '/api/auth/password',
        cookies: { pb_session: cookie },
        payload: { currentPassword, newPassword: 'mew-mew-mew', endOtherSessions: false },
      });
    for (let i = 0; i < 4; i++) expect((await change('hiss')).statusCode).toBe(400);
    const fifth = await change('hiss');
    expect(fifth.statusCode).toBe(429);
    expect(fifth.headers['retry-after']).toBe('900');
    expect((await change('mew-mew-mew')).statusCode).toBe(429);
  });
});
