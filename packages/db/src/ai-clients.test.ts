import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AccountRepository } from './accounts.ts';
import { AiClientRepository, type NewAiClient, type NewClientToken } from './ai-clients.ts';
import { createTestDatabase, type TestDatabase } from './test-db.ts';

const NOW = new Date('2026-12-22T14:00:00Z');
const HOUR = 3600_000;
const DAY = 24 * HOUR;
const GRACE = 60_000;
const at = (ms: number) => new Date(NOW.getTime() + ms);

let database: TestDatabase;
let clients: AiClientRepository;
let accounts: AccountRepository;
let whiskers: string;
let mittens: string;

/** An access and a refresh token as one sign-in or refresh at `from` gives them. */
const pair = (name: string, from = NOW): NewClientToken[] => [
  { hash: `access-${name}`, kind: 'access', expiresAt: new Date(from.getTime() + HOUR) },
  { hash: `refresh-${name}`, kind: 'refresh', expiresAt: new Date(from.getTime() + 90 * DAY) },
];
const claude = (over: Partial<NewAiClient> = {}): NewAiClient => ({
  userId: whiskers,
  kind: 'oauth',
  name: 'Claude',
  clientId: 'https://claude.example/client',
  returnHost: 'claude.example',
  parts: ['printers', 'orders'],
  ...over,
});

beforeAll(async () => {
  database = await createTestDatabase();
  clients = new AiClientRepository(database.db);
  accounts = new AccountRepository(database.db, () => []);
});
beforeEach(async () => {
  await database.db.deleteFrom('users').execute();
  const user = async (username: string) => (await accounts.createUser(username, 'x', [])).id;
  whiskers = await user('whiskers');
  mittens = await user('mittens');
});
afterAll(async () => {
  await database?.drop();
});

describe('AiClientRepository', () => {
  it('finds a connection by an access or a fixed token while it lasts', async () => {
    const made = await clients.create(claude(), pair('a'), NOW, false);
    expect(made).toMatchObject({ ...claude(), createdAt: NOW, lastUsedAt: null });
    expect(await clients.findByToken('access-a', at(HOUR - 1))).toEqual(made);
    expect(await clients.findByToken('access-a', at(HOUR))).toBeNull();
    expect(await clients.findByToken('refresh-a', NOW)).toBeNull();
    const fixed = await clients.create(
      claude({ kind: 'token', clientId: null, returnHost: null }),
      [{ hash: 'fixed', kind: 'static', expiresAt: null }],
      at(1),
      false,
    );
    expect((await clients.findByToken('fixed', at(900 * DAY)))?.id).toBe(fixed.id);
    await clients.touch(fixed.id, at(HOUR));
    expect((await clients.list(whiskers)).map(({ lastUsedAt }) => lastUsedAt)).toEqual([
      null,
      at(HOUR),
    ]);
  });

  it('refreshes, twice at once too, and every token given out works', async () => {
    const { id, clientId } = await clients.create(claude(), pair('a'), NOW, false);
    const refresh = (name: string, ms: number) =>
      clients.refresh('refresh-a', clientId as string, pair(name, at(ms)), at(ms), GRACE);
    expect(await Promise.all([refresh('b', 1000), refresh('c', 1000)])).toEqual([
      'refreshed',
      'refreshed',
    ]);
    for (const name of ['a', 'b', 'c']) {
      expect((await clients.findByToken(`access-${name}`, at(2000)))?.id).toBe(id);
    }
  });

  it('takes a token used again later for a stolen one, however many refreshes came between', async () => {
    const { clientId } = await clients.create(claude(), pair('a'), NOW, false);
    const refresh = (from: string, to: string, ms: number) =>
      clients.refresh(`refresh-${from}`, clientId as string, pair(to, at(ms)), at(ms), GRACE);
    expect(await refresh('a', 'b', 0)).toBe('refreshed');
    expect(await refresh('b', 'c', 5000)).toBe('refreshed');
    expect(await refresh('c', 'd', 10_000)).toBe('refreshed');
    expect(await refresh('a', 'e', GRACE + 1000)).toEqual({ endedOf: whiskers });
    expect(await clients.list(whiskers)).toEqual([]);
    expect(await clients.findByToken('access-d', at(GRACE + 1000))).toBeNull();
    expect(await refresh('d', 'f', GRACE + 2000)).toBe('unknown');
  });

  it('refreshes nothing for another client, a dead token or an access token', async () => {
    const { clientId } = await clients.create(claude(), pair('a'), NOW, false);
    const id = clientId as string;
    expect(await clients.refresh('refresh-a', 'https://dog.example', pair('b'), NOW, GRACE)).toBe(
      'unknown',
    );
    expect(await clients.refresh('access-a', id, pair('b'), NOW, GRACE)).toBe('unknown');
    expect(await clients.refresh('refresh-a', id, pair('b'), at(90 * DAY), GRACE)).toBe('unknown');
    expect(await clients.list(whiskers)).toHaveLength(1);
  });

  it('replaces the connection of the same person and client alone', async () => {
    await clients.create(claude(), pair('old'), NOW, false);
    const other = await clients.create(
      claude({ clientId: 'https://dog.example/c' }),
      [],
      NOW,
      true,
    );
    const theirs = await clients.create(claude({ userId: mittens }), pair('m'), NOW, true);
    const fresh = await clients.create(claude({ parts: ['stock'] }), pair('new'), at(1), true);
    expect((await clients.list(whiskers)).map(({ id }) => id)).toEqual([other.id, fresh.id]);
    expect((await clients.list(mittens)).map(({ id }) => id)).toEqual([theirs.id]);
    expect(await clients.findByToken('access-old', NOW)).toBeNull();
  });

  it('keeps the connections on computers when the same client connects on the web', async () => {
    const laptop = await clients.create(claude({ returnHost: 'localhost' }), [], NOW, false);
    const desktop = await clients.create(claude({ returnHost: '127.0.0.1' }), [], at(1), false);
    const web = await clients.create(claude(), [], at(2), true);
    expect((await clients.list(whiskers)).map(({ id }) => id)).toEqual([
      laptop.id,
      desktop.id,
      web.id,
    ]);
  });

  it('deletes for its owner alone, and with the person', async () => {
    const { id } = await clients.create(claude(), pair('a'), NOW, false);
    expect(await clients.delete(mittens, id)).toBe(false);
    expect(await clients.delete(whiskers, id)).toBe(true);
    expect(await clients.findByToken('access-a', NOW)).toBeNull();
    const second = await clients.create(claude(), pair('b'), NOW, false);
    await clients.drop(second.id);
    expect(await clients.list(whiskers)).toEqual([]);
    await clients.create(claude(), pair('c'), NOW, false);
    await database.db.deleteFrom('users').where('id', '=', whiskers).execute();
    expect(await database.db.selectFrom('ai_client_tokens').selectAll().execute()).toEqual([]);
  });

  it('forgets tokens past their time, and connections nothing can use any more', async () => {
    const fixed: NewClientToken = { hash: 'fixed', kind: 'static', expiresAt: null };
    await clients.create(claude({ kind: 'token', clientId: null }), [fixed], NOW, false);
    await clients.create(claude(), pair('a'), NOW, false);
    await clients.prune(at(2 * HOUR));
    const left = await database.db.selectFrom('ai_client_tokens').select('hash').execute();
    expect(left.map(({ hash }) => hash).sort()).toEqual(['fixed', 'refresh-a']);
    await clients.prune(at(91 * DAY));
    expect((await clients.list(whiskers)).map(({ kind }) => kind)).toEqual(['token']);
  });
});
