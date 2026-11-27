import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { OutsideSchedulerRepository, OutsideSchedulerTaken } from './outside-schedulers.ts';
import { createTestDatabase, type TestDatabase } from './test-db.ts';

let test: TestDatabase;
let schedulers: OutsideSchedulerRepository;

beforeAll(async () => {
  test = await createTestDatabase();
  schedulers = new OutsideSchedulerRepository(test.db);
});

afterAll(async () => {
  await test?.drop();
});

beforeEach(async () => {
  await sql`delete from outside_schedulers`.execute(test.db);
  await sql`delete from api_tokens`.execute(test.db);
});

const at = (time: string) => new Date(`2026-11-27T${time}:00Z`);

async function tokenOf(name: string): Promise<string> {
  const user = await sql<{ id: string }>`insert into users (username, password_hash)
    values (${name}, 'not-a-hash') on conflict (username) do update set username = excluded.username
    returning id`.execute(test.db);
  const token = await sql<{
    id: string;
  }>`insert into api_tokens (user_id, name, token_hash, created_at)
    values (${user.rows[0]?.id}, ${name}, ${`hash-${name}-${Math.random()}`}, now())
    returning id`.execute(test.db);
  return token.rows[0]?.id ?? '';
}

describe('OutsideSchedulerRepository (rethink spec 11.6h)', () => {
  it('registers a scheduler and lists it', async () => {
    const token = await tokenOf('mittens');
    const longest = await schedulers.register(
      { id: 'longest-plate-first', name: 'Longest plate first', tokenId: token, imagines: true },
      at('09:00'),
    );
    expect(longest).toEqual({
      id: 'longest-plate-first',
      name: 'Longest plate first',
      tokenId: token,
      imagines: true,
      registeredAt: at('09:00'),
      lastSeenAt: null,
    });
    await schedulers.seen('longest-plate-first', at('09:05'));
    expect(await schedulers.list()).toEqual([{ ...longest, lastSeenAt: at('09:05') }]);
    expect(await schedulers.get('round-robin')).toBeNull();
  });

  it('binds the id to its token until that token is revoked', async () => {
    const first = await tokenOf('mittens');
    const second = await tokenOf('ginger');
    const longest = { id: 'longest-plate-first', name: 'Longest plate first', imagines: false };
    await schedulers.register({ ...longest, tokenId: first }, at('09:00'));
    await expect(schedulers.register({ ...longest, tokenId: second }, at('09:01'))).rejects.toThrow(
      OutsideSchedulerTaken,
    );
    // The same token registers again with a new name.
    expect(
      (
        await schedulers.register(
          { ...longest, name: 'Longest first', tokenId: first },
          at('09:02'),
        )
      ).name,
    ).toBe('Longest first');
    await sql`delete from api_tokens where id = ${first}`.execute(test.db);
    expect((await schedulers.register({ ...longest, tokenId: second }, at('09:03'))).tokenId).toBe(
      second,
    );
  });

  it('removes a registration', async () => {
    const token = await tokenOf('mittens');
    await schedulers.register(
      { id: 'round-robin', name: 'Round robin', tokenId: token, imagines: false },
      at('09:00'),
    );
    expect(await schedulers.remove('round-robin')).toBe(true);
    expect(await schedulers.remove('round-robin')).toBe(false);
    expect(await schedulers.list()).toEqual([]);
  });
});
