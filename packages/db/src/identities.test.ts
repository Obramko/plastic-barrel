import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AccountRepository, NO_PASSWORD } from './accounts.ts';
import { IdentityRepository } from './identities.ts';
import { createTestDatabase, type TestDatabase } from './test-db.ts';

let test: TestDatabase;
let accounts: AccountRepository;
let identities: IdentityRepository;
const now = new Date('2026-11-16T09:00:00Z');

beforeAll(async () => {
  test = await createTestDatabase();
  accounts = new AccountRepository(test.db, () => ['printers.operate']);
  identities = new IdentityRepository(test.db);
});

afterAll(async () => {
  await test?.drop();
});

const whiskersGoogle = {
  provider: 'google',
  subject: '1001',
  email: 'whiskers@catfarm.example',
  domain: 'catfarm.example',
};

describe('IdentityRepository', () => {
  it('links an account to a user and finds the user by it', async () => {
    const user = await accounts.createUser('whiskers', 'hash', ['viewer']);
    expect(await identities.find('google', '1001')).toBeNull();
    expect(await identities.link({ ...whiskersGoogle, userId: user.id, now })).toBe('linked');
    expect(await identities.find('google', '1001')).toEqual({
      ...whiskersGoogle,
      userId: user.id,
      createdAt: now,
    });
    expect(await identities.listByUser(user.id)).toEqual([
      { ...whiskersGoogle, userId: user.id, createdAt: now },
    ]);
  });

  it('refuses a second user the same account and keeps the first link', async () => {
    const whiskers = await identities.find('google', '1001');
    const tiger = await accounts.createUser('tiger', 'hash', ['viewer']);
    expect(await identities.link({ ...whiskersGoogle, userId: tiger.id, now })).toBe('taken');
    expect((await identities.find('google', '1001'))?.userId).toBe(whiskers?.userId);
    expect(await identities.listByUser(tiger.id)).toEqual([]);
  });

  it('linking the same account to the same user again keeps one link with the new address', async () => {
    const whiskers = await identities.find('google', '1001');
    const userId = whiskers?.userId ?? '';
    const later = new Date('2026-11-16T10:00:00Z');
    expect(
      await identities.link({
        ...whiskersGoogle,
        email: 'whiskers.cat@catfarm.example',
        userId,
        now: later,
      }),
    ).toBe('linked');
    const links = await identities.listByUser(userId);
    expect(links).toHaveLength(1);
    expect(links[0]?.email).toBe('whiskers.cat@catfarm.example');
    expect(links[0]?.createdAt).toEqual(now);
    await identities.link({ ...whiskersGoogle, userId, now });
  });

  it('a user holds one account of a provider: a new one replaces the old', async () => {
    const mittens = await accounts.createUser('mittens', 'hash', ['viewer']);
    await identities.link({
      provider: 'google',
      subject: '2001',
      email: 'mittens@example.com',
      domain: null,
      userId: mittens.id,
      now,
    });
    await identities.link({
      provider: 'google',
      subject: '2002',
      email: 'mittens@catfarm.example',
      domain: 'catfarm.example',
      userId: mittens.id,
      now,
    });
    expect((await identities.listByUser(mittens.id)).map((link) => link.subject)).toEqual(['2002']);
    expect(await identities.find('google', '2001')).toBeNull();
  });

  it('unlinks a user’s account of a provider', async () => {
    const mittens = await identities.find('google', '2002');
    const userId = mittens?.userId ?? '';
    expect(await identities.unlink(userId, 'google')).toBe(true);
    expect(await identities.unlink(userId, 'google')).toBe(false);
    expect(await identities.listByUser(userId)).toEqual([]);
  });

  it('lists the addresses of a provider by user', async () => {
    const whiskers = await identities.find('google', '1001');
    const emails = await identities.emailsByUser('google');
    expect(emails.get(whiskers?.userId ?? '')).toBe('whiskers@catfarm.example');
    expect(emails.size).toBe(1);
  });

  it('drops the links of a deleted user', async () => {
    const pounce = await accounts.createUser('pounce', 'hash', []);
    await identities.link({
      provider: 'google',
      subject: '3001',
      email: 'pounce@example.com',
      domain: null,
      userId: pounce.id,
      now,
    });
    await accounts.deleteUser(pounce.id);
    expect(await identities.find('google', '3001')).toBeNull();
  });
});

describe('a user created by signing in', () => {
  it('has no password and no roles, waits for a role and holds the account', async () => {
    const created = await identities.signUp({
      provider: 'google',
      subject: '4001',
      email: 'luna@catfarm.example',
      domain: 'catfarm.example',
      username: 'luna',
      now,
    });
    if (created === 'taken') throw new Error('The account should be free');
    expect(created.username).toBe('luna');
    expect(created.awaitingRoleSince).toEqual(now);
    expect((await accounts.getUser(created.id))?.roles).toEqual([]);
    expect((await accounts.findUserByUsername('luna'))?.passwordHash).toBe(NO_PASSWORD);
    expect((await identities.find('google', '4001'))?.userId).toBe(created.id);
  });

  it('gets a unique username with -2, -3 and so on', async () => {
    const names: string[] = [];
    for (const subject of ['4002', '4003']) {
      const created = await identities.signUp({
        provider: 'google',
        subject,
        email: 'luna@kittens.example',
        domain: 'kittens.example',
        username: 'luna',
        now,
      });
      if (created === 'taken') throw new Error('The account should be free');
      names.push(created.username);
    }
    expect(names).toEqual(['luna-2', 'luna-3']);
  });

  it('keeps a long username within 64 characters with its number', async () => {
    const long = 'a'.repeat(64);
    await accounts.createUser(long, 'hash', []);
    const created = await identities.signUp({
      provider: 'google',
      subject: '4004',
      email: `${long}@catfarm.example`,
      domain: 'catfarm.example',
      username: long,
      now,
    });
    if (created === 'taken') throw new Error('The account should be free');
    expect(created.username).toBe(`${'a'.repeat(62)}-2`);
  });

  it('creates no user for an account that is linked already', async () => {
    const before = await accounts.countUsers();
    expect(
      await identities.signUp({
        provider: 'google',
        subject: '1001',
        email: 'whiskers@catfarm.example',
        domain: 'catfarm.example',
        username: 'whiskers',
        now,
      }),
    ).toBe('taken');
    expect(await accounts.countUsers()).toBe(before);
  });

  it('stops waiting once an admin gives any role, not when the roles stay empty', async () => {
    const luna = await accounts.findUserByUsername('luna');
    const id = luna?.id ?? '';
    await accounts.setUserRoles(id, []);
    expect((await accounts.getUser(id))?.awaitingRoleSince).toEqual(now);
    await accounts.setUserRoles(id, ['viewer']);
    expect((await accounts.getUser(id))?.awaitingRoleSince).toBeNull();
  });

  it('a user created by an admin waits for nothing', async () => {
    const user = await accounts.createUser('biscuit', 'hash', []);
    expect(user.awaitingRoleSince).toBeNull();
  });
});
