import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AccountRepository } from './accounts.ts';
import { type NewProposal, ProposalRepository } from './proposals.ts';
import { createTestDatabase, type TestDatabase } from './test-db.ts';

const NOW = new Date('2026-12-23T14:00:00Z');
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const at = (ms: number) => new Date(NOW.getTime() + ms);

let database: TestDatabase;
let proposals: ProposalRepository;
let accounts: AccountRepository;
let socks: string;

const pause = (over: Partial<NewProposal> = {}): NewProposal => ({
  action: 'pause_print',
  mode: 'simple',
  input: { printers: ['tiger'] },
  view: { text: 'Pause Tiger?' },
  state: 'ready',
  userId: socks,
  channel: 'telegram',
  address: '1001',
  language: 'en',
  expiresAt: at(10 * MINUTE),
  ...over,
});

beforeAll(async () => {
  database = await createTestDatabase();
  proposals = new ProposalRepository(database.db);
  accounts = new AccountRepository(database.db, () => []);
});
beforeEach(async () => {
  await database.db.deleteFrom('users').execute();
  socks = (await accounts.createUser('socks', 'x', [])).id;
});
afterAll(async () => {
  await database?.drop();
});

describe('ProposalRepository', () => {
  it('keeps what was proposed, to whom and until when', async () => {
    const made = await proposals.create(pause(), NOW);
    expect(made).toMatchObject({ ...pause(), revision: 0, createdAt: NOW, ranAt: null });
    expect(await proposals.get(made.id)).toEqual(made);
    expect(await proposals.get('00000000-0000-4000-8000-000000000000')).toBeNull();
  });

  it('lets one of two presses at once through', async () => {
    const { id } = await proposals.create(pause(), NOW);
    const press = () =>
      proposals.advance(id, { revision: 0, states: ['ready'] }, { state: 'running' }, at(1000));
    const both = await Promise.all([press(), press()]);
    expect(both.filter((one) => one !== null)).toEqual([
      expect.objectContaining({ state: 'running', revision: 1 }),
    ]);
  });

  it('moves on only from the state and the revision a caller saw', async () => {
    const { id } = await proposals.create(pause({ state: 'asking' }), NOW);
    const next = { input: { count: 30 }, view: { text: 'Which queue?' } };
    expect(await proposals.advance(id, { revision: 0, states: ['ready'] }, next, NOW)).toBeNull();
    const moved = await proposals.advance(id, { revision: 0, states: ['asking'] }, next, NOW);
    expect(moved).toMatchObject({ ...next, state: 'asking', revision: 1 });
    expect(await proposals.advance(id, { revision: 0, states: ['asking'] }, next, NOW)).toBeNull();
  });

  it('tells a channel what changed by itself, and which ones wait or want a reminder', async () => {
    const late = await proposals.create(pause(), NOW);
    const quiet = await proposals.create(pause({ channel: 'google-chat' }), NOW);
    const from = { revision: 0, states: ['ready'] as const };
    await proposals.advance(late.id, from, { state: 'waiting', remindAt: at(30 * MINUTE) }, NOW);
    await proposals.advance(quiet.id, from, { state: 'done', newsAt: at(1000) }, at(1000));
    expect(await proposals.news('telegram', NOW)).toEqual([]);
    expect((await proposals.inState('waiting')).map(({ id }) => id)).toEqual([late.id]);
    expect(await proposals.toRemind(at(29 * MINUTE))).toEqual([]);
    expect((await proposals.toRemind(at(30 * MINUTE))).map(({ id }) => id)).toEqual([late.id]);
    await proposals.advance(
      late.id,
      { revision: 1, states: ['waiting'] },
      { state: 'done', newsAt: at(5000), remindAt: null },
      at(5000),
    );
    expect((await proposals.news('telegram', NOW)).map(({ id }) => id)).toEqual([late.id]);
    expect(await proposals.news('telegram', at(5000))).toEqual([]);
  });

  it('counts the commands of the last day in a mode', async () => {
    await proposals.create(pause({ mode: 'smart' }), NOW);
    await proposals.create(pause({ mode: 'smart' }), at(-2 * DAY));
    await proposals.create(pause(), NOW);
    expect(await proposals.countSince('smart', at(-DAY))).toBe(1);
  });

  it('keeps what ran and forgets the rest after a week', async () => {
    const ran = await proposals.create(pause(), at(-30 * DAY));
    await proposals.advance(
      ran.id,
      { revision: 0, states: ['ready'] },
      { state: 'done', ranAt: at(-30 * DAY), outcome: { printers: ['tiger'] } },
      at(-30 * DAY),
    );
    const old = await proposals.create(pause(), at(-8 * DAY));
    const fresh = await proposals.create(pause(), at(-6 * DAY));
    await proposals.prune(at(-7 * DAY));
    expect(await proposals.get(ran.id)).toMatchObject({ outcome: { printers: ['tiger'] } });
    expect(await proposals.get(old.id)).toBeNull();
    expect(await proposals.get(fresh.id)).not.toBeNull();
  });

  it('goes with the person', async () => {
    const { id } = await proposals.create(pause(), NOW);
    await database.db.deleteFrom('users').execute();
    expect(await proposals.get(id)).toBeNull();
  });
});
