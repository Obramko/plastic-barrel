import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AccountRepository } from './accounts.ts';
import { createTestDatabase, type TestDatabase } from './test-db.ts';

let test: TestDatabase;
let accounts: AccountRepository;
const now = new Date('2026-10-26T02:00:00Z');

beforeAll(async () => {
  test = await createTestDatabase();
  accounts = new AccountRepository(test.db, () => ['printers.operate']);
});

afterAll(async () => {
  await test?.drop();
});

describe('AccountRepository', () => {
  it('ships the default roles', async () => {
    const roles = await accounts.listRoles();
    expect(roles.map((role) => role.name)).toEqual(['admin', 'operator', 'viewer']);
    // Migration 0079 gave every role the five production views.
    expect(roles.find((role) => role.name === 'viewer')?.permissions).toEqual([
      'catalog.view',
      'notifications.view',
      'orders.view',
      'printers.view',
      'queues.view',
      'rejects.view',
      'stock.view',
    ]);
  });

  it('resolves permissions as the union of roles', async () => {
    await accounts.createRole('feeder', {
      labels: { en: 'Feeder' },
      permissions: ['printers.operate'],
    });
    const user = await accounts.createUser('whiskers', 'hash', ['viewer', 'feeder']);
    const loaded = await accounts.getUser(user.id);
    expect(loaded?.roles).toEqual(['feeder', 'viewer']);
    expect(loaded?.permissions).toEqual([
      'catalog.view',
      'notifications.view',
      'orders.view',
      'printers.operate',
      'printers.view',
      'queues.view',
      'rejects.view',
      'stock.view',
    ]);
    expect(await accounts.findUserByUsername('whiskers')).toMatchObject({
      id: user.id,
      passwordHash: 'hash',
    });
    expect(JSON.stringify(loaded)).not.toContain('hash');
  });

  it('adds the view a held permission includes (spec 6.2c)', async () => {
    const known = () => ['orders.manage', 'stock.adjust'];
    const keepers = new AccountRepository(test.db, known);
    await keepers.createRole('wand_keepers', {
      labels: { en: 'Wand keepers' },
      permissions: ['orders.manage', 'stock.adjust'],
    });
    const user = await keepers.createUser('tabby', 'hash', ['wand_keepers']);
    expect((await keepers.getUser(user.id))?.permissions).toEqual([
      'orders.manage',
      'orders.view',
      'stock.adjust',
      'stock.view',
    ]);
    const listed = (await keepers.listUsers()).find((entry) => entry.id === user.id);
    expect(listed?.permissions).toContain('stock.view');
    // The role itself keeps the list it stores, so the role editor never saves an included view.
    const role = (await keepers.listRoles()).find((entry) => entry.name === 'wand_keepers');
    expect(role?.permissions).toEqual(['orders.manage', 'stock.adjust']);
  });

  it('expires sessions by the given time', async () => {
    const user = await accounts.createUser('socks', 'hash', ['viewer']);
    await accounts.createSession(user.id, 'session-hash', new Date('2026-10-27T00:00:00Z'));
    expect((await accounts.findSession('session-hash', now))?.userId).toBe(user.id);
    expect(await accounts.findSession('session-hash', new Date('2026-10-28T00:00:00Z'))).toBeNull();
    await accounts.deleteSession('session-hash');
    expect(await accounts.findSession('session-hash', now)).toBeNull();
  });

  it('ends a user’s other sessions and keeps the given one and everyone else’s', async () => {
    const user = await accounts.createUser('pumpkin', 'hash', ['viewer']);
    const other = await accounts.createUser('pepper', 'hash', ['viewer']);
    const later = new Date('2026-10-27T00:00:00Z');
    await accounts.createSession(user.id, 'pumpkin-phone', later);
    await accounts.createSession(user.id, 'pumpkin-laptop', later);
    await accounts.createSession(user.id, 'pumpkin-kiosk', later);
    await accounts.createSession(other.id, 'pepper-phone', later);
    await accounts.createToken(user.id, 'cat-bot', 'pumpkin-token', ['printers.view'], now);

    expect(await accounts.deleteOtherSessions(user.id, 'pumpkin-phone')).toBe(2);

    expect(await accounts.findSession('pumpkin-phone', now)).not.toBeNull();
    expect(await accounts.findSession('pumpkin-laptop', now)).toBeNull();
    expect(await accounts.findSession('pumpkin-kiosk', now)).toBeNull();
    expect(await accounts.findSession('pepper-phone', now)).not.toBeNull();
    expect(await accounts.findToken('pumpkin-token')).not.toBeNull();
  });

  it('stores tokens by hash only and scopes deletion to the owner', async () => {
    const owner = await accounts.createUser('tiger', 'hash', ['operator']);
    const other = await accounts.createUser('luna', 'hash', ['operator']);
    const token = await accounts.createToken(owner.id, 'bot', 'token-hash', ['printers.view'], now);
    expect(await accounts.findToken('token-hash')).toMatchObject({
      id: token.id,
      userId: owner.id,
    });
    expect(JSON.stringify(await accounts.listTokens(owner.id))).not.toContain('token-hash');
    await accounts.deleteToken(other.id, token.id);
    expect(await accounts.findToken('token-hash')).not.toBeNull();
    await accounts.deleteToken(owner.id, token.id);
    expect(await accounts.findToken('token-hash')).toBeNull();
  });

  it('counts users', async () => {
    expect(await accounts.countUsers()).toBeGreaterThan(0);
  });
});
