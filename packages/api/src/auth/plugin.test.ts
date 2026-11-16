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
