import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AccountRepository } from './accounts.ts';
import { SchedulerModeChangeRepository } from './scheduler-mode-changes.ts';
import { createTestDatabase, type TestDatabase } from './test-db.ts';

let test: TestDatabase;
let changes: SchedulerModeChangeRepository;
let accounts: AccountRepository;

beforeAll(async () => {
  test = await createTestDatabase();
  changes = new SchedulerModeChangeRepository(test.db);
  accounts = new AccountRepository(test.db, () => []);
});

afterAll(async () => {
  await test?.drop();
});

const at = (time: string) => new Date(`2026-11-16T${time}Z`);

describe('SchedulerModeChangeRepository', () => {
  it('records changes and gives the latest and a list, newest first', async () => {
    expect(await changes.latest()).toBeNull();
    expect(await changes.list(10)).toEqual([]);
    const whiskers = await accounts.createUser('whiskers', 'hash', []);
    const first = await changes.record({
      from: 'off',
      to: 'shadow',
      byId: whiskers.id,
      by: 'whiskers',
      at: at('09:00:00'),
    });
    expect(first).toEqual({
      id: expect.any(String),
      from: 'off',
      to: 'shadow',
      byId: whiskers.id,
      by: 'whiskers',
      at: at('09:00:00'),
    });
    await changes.record({
      from: 'shadow',
      to: 'on',
      byId: null,
      by: 'a token',
      at: at('10:00:00'),
    });
    await changes.record({
      from: 'on',
      to: 'shadow',
      byId: whiskers.id,
      by: 'whiskers',
      at: at('19:30:00'),
    });

    expect(await changes.latest()).toMatchObject({ from: 'on', to: 'shadow', at: at('19:30:00') });
    const listed = await changes.list(2);
    expect(listed.map((change) => change.at)).toEqual([at('19:30:00'), at('10:00:00')]);
  });

  it('keeps a change and its name once the account is deleted', async () => {
    const mittens = await accounts.createUser('mittens', 'hash', []);
    await changes.record({
      from: 'shadow',
      to: 'on',
      byId: mittens.id,
      by: 'mittens',
      at: at('20:00:00'),
    });
    await accounts.deleteUser(mittens.id);
    expect(await changes.latest()).toMatchObject({ byId: null, by: 'mittens', to: 'on' });
  });

  it('keeps the order of two changes made within the same moment', async () => {
    await changes.record({ from: 'on', to: 'shadow', byId: null, by: 'luna', at: at('22:00:00') });
    await changes.record({ from: 'shadow', to: 'on', byId: null, by: 'oscar', at: at('22:00:00') });
    expect((await changes.latest())?.by).toBe('oscar');
  });

  it('refuses a mode the scheduler does not have', async () => {
    await expect(
      changes.record({ from: 'on', to: 'auto' as 'on', byId: null, by: 'x', at: at('21:00:00') }),
    ).rejects.toThrow();
  });
});
