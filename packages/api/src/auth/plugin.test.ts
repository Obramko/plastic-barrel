import cookie from '@fastify/cookie';
import { FakeClock } from '@plastic-barrel/core';
import type { AccountRepository } from '@plastic-barrel/db';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { registerAuth, SESSION_COOKIE } from './plugin.ts';
import { hashToken } from './tokens.ts';

interface Account {
  permissions: string[];
  /** The permissions of the account's API token. */
  tokenPermissions?: string[];
}

/** Accounts keyed by session cookie; the same key works as a Bearer token. */
function stubAccounts(accounts: Record<string, Account>): AccountRepository {
  const byHash = new Map(Object.entries(accounts).map(([key, a]) => [hashToken(key), { key, a }]));
  const user = (key: string) => ({
    id: key,
    username: key,
    roles: [],
    permissions: accounts[key]?.permissions ?? [],
    createdAt: new Date(0),
    blockedAt: null,
  });
  return {
    async findSession(hash: string) {
      const found = byHash.get(hash);
      return found === undefined ? null : { userId: found.key };
    },
    async findToken(hash: string) {
      const found = byHash.get(hash);
      if (found === undefined) return null;
      return {
        id: found.key,
        userId: found.key,
        name: 'cat flap',
        permissions: found.a.tokenPermissions ?? [],
        createdAt: new Date(0),
        lastUsedAt: null,
      };
    },
    async getUser(id: string) {
      return id in accounts ? user(id) : null;
    },
    async touchToken() {},
  } as unknown as AccountRepository;
}

let app: FastifyInstance | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function buildApp(accounts: Record<string, Account>): Promise<FastifyInstance> {
  app = Fastify();
  await app.register(cookie);
  registerAuth(app, stubAccounts(accounts), new FakeClock(new Date('2026-10-30T03:00:00Z')));
  app.get(
    '/test/either',
    { config: { permission: ['users.manage', 'roles.manage'] } },
    async () => ({ ok: true }),
  );
  app.get('/test/one', { config: { permission: 'users.manage' } }, async () => ({ ok: true }));
  await app.ready();
  return app;
}

function asSession(server: FastifyInstance, url: string, key: string) {
  return server.inject({ method: 'GET', url, cookies: { [SESSION_COOKIE]: key } });
}

describe('route access', () => {
  it('a route with two permissions admits a holder of either', async () => {
    const server = await buildApp({
      mina: { permissions: ['users.manage'] },
      socks: { permissions: ['roles.manage'] },
      oreo: { permissions: ['printers.view'] },
    });
    expect((await asSession(server, '/test/either', 'mina')).statusCode).toBe(200);
    expect((await asSession(server, '/test/either', 'socks')).statusCode).toBe(200);
    const refused = await asSession(server, '/test/either', 'oreo');
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toEqual({
      code: 'missing_permission',
      error: 'Missing permission users.manage or roles.manage',
    });
  });

  it('an API token narrowed to neither is refused', async () => {
    const server = await buildApp({
      mina: { permissions: ['users.manage', 'printers.view'], tokenPermissions: ['printers.view'] },
    });
    const response = await server.inject({
      method: 'GET',
      url: '/test/either',
      headers: { authorization: 'Bearer mina' },
    });
    expect(response.statusCode).toBe(403);
  });

  it('a route without a permission fails at startup', async () => {
    app = Fastify();
    await app.register(cookie);
    registerAuth(app, stubAccounts({}), new FakeClock(new Date('2026-10-30T03:00:00Z')));
    expect(() => app?.get('/test/forgotten', async () => 'oops')).toThrow(/has no permission/);
  });

  it('an empty list fails at startup', async () => {
    app = Fastify();
    await app.register(cookie);
    registerAuth(app, stubAccounts({}), new FakeClock(new Date('2026-10-30T03:00:00Z')));
    expect(() =>
      app?.get('/test/none', { config: { permission: [] } }, async () => ({ ok: true })),
    ).toThrow(/empty/);
  });

  it('routes with a single permission behave as before', async () => {
    const server = await buildApp({
      mina: { permissions: ['users.manage'] },
      socks: { permissions: ['roles.manage'] },
    });
    expect((await asSession(server, '/test/one', 'mina')).statusCode).toBe(200);
    const refused = await asSession(server, '/test/one', 'socks');
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error).toBe('Missing permission users.manage');
    expect(server.routeTable).toContainEqual({
      method: 'GET',
      url: '/test/either',
      permission: ['users.manage', 'roles.manage'],
      kiosk: false,
    });
  });
});

describe('the time a token was last used', () => {
  /** One token, `whiskers`, whose last use the stub keeps; counts the writes of it. */
  function tokenAccounts() {
    const state = { lastUsedAt: null as Date | null, writes: 0 };
    const accounts = {
      async findToken(hash: string) {
        if (hash !== hashToken('whiskers')) return null;
        return {
          id: 'token-whiskers',
          userId: 'whiskers',
          name: 'cat flap',
          permissions: ['printers.view'],
          createdAt: new Date(0),
          lastUsedAt: state.lastUsedAt,
        };
      },
      async getUser(id: string) {
        return id === 'whiskers'
          ? {
              id,
              username: id,
              roles: [],
              permissions: ['printers.view'],
              createdAt: new Date(0),
              blockedAt: null,
            }
          : null;
      },
      async touchToken(_id: string, now: Date) {
        state.lastUsedAt = now;
        state.writes += 1;
      },
    } as unknown as AccountRepository;
    return { accounts, state };
  }

  it('is written at most once a minute however often the token is used', async () => {
    const { accounts, state } = tokenAccounts();
    const clock = new FakeClock(new Date('2026-10-30T03:00:00Z'));
    app = Fastify();
    await app.register(cookie);
    registerAuth(app, accounts, clock);
    app.get('/test/view', { config: { permission: 'printers.view' } }, async () => ({ ok: true }));
    await app.ready();
    const use = async () => {
      const response = await app?.inject({
        method: 'GET',
        url: '/test/view',
        headers: { authorization: 'Bearer whiskers' },
      });
      expect(response?.statusCode).toBe(200);
    };

    // A bot that asks thirty times in a minute, every two seconds.
    for (let i = 0; i < 30; i++) {
      await use();
      clock.advance(2_000);
    }
    expect(state.writes).toBe(1);
    expect(state.lastUsedAt).toEqual(new Date('2026-10-30T03:00:00Z'));

    // A minute after the last write, the next use writes again.
    clock.set(new Date('2026-10-30T03:01:00Z'));
    await use();
    expect(state.writes).toBe(2);
    expect(state.lastUsedAt).toEqual(new Date('2026-10-30T03:01:00Z'));
  });
});
