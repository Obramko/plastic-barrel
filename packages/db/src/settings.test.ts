import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AccountRepository } from './accounts.ts';
import { SettingsRepository } from './settings.ts';
import { createTestDatabase, type TestDatabase } from './test-db.ts';

let test: TestDatabase;
let settings: SettingsRepository;
let whiskers: string;
let socks: string;
const now = new Date('2026-10-26T05:00:00Z');

beforeAll(async () => {
  test = await createTestDatabase();
  settings = new SettingsRepository(test.db);
  const accounts = new AccountRepository(test.db);
  whiskers = (await accounts.createUser('whiskers', 'hash', ['viewer'])).id;
  socks = (await accounts.createUser('socks', 'hash', ['viewer'])).id;
});

afterAll(async () => {
  await test?.drop();
});

describe('SettingsRepository', () => {
  it('has nothing stored on a fresh database', async () => {
    expect(await settings.farm()).toEqual({});
    expect(await settings.user(whiskers)).toEqual({});
  });

  it('stores farm values and replaces them', async () => {
    await settings.setFarm({ language: 'uk', visitToleranceMin: 30 }, now);
    await settings.setFarm({ visitToleranceMin: 45 }, now);
    expect(await settings.farm()).toEqual({ language: 'uk', visitToleranceMin: 45 });
  });

  it('keeps overrides per person and clears one with null', async () => {
    await settings.setUser(whiskers, { visitIntervalMin: 60, timeZone: 'Europe/Paris' });
    await settings.setUser(socks, { visitIntervalMin: 15 });
    await settings.setUser(whiskers, { timeZone: null });
    expect(await settings.user(whiskers)).toEqual({ visitIntervalMin: 60 });
    expect(await settings.user(socks)).toEqual({ visitIntervalMin: 15 });
  });

  it('ignores stored values that are unknown or no longer valid', async () => {
    await sql`insert into farm_settings (key, value, updated_at) values ('catnipLevel', '11', now()), ('telegramGroupS', '"soon"', now())`.execute(
      test.db,
    );
    await sql`insert into user_settings (user_id, key, value) values (${socks}, 'telegramGroupS', '5'), (${socks}, 'language', '"de"')`.execute(
      test.db,
    );
    expect(await settings.farm()).toEqual({ language: 'uk', visitToleranceMin: 45 });
    expect(await settings.user(socks)).toEqual({ visitIntervalMin: 15 });
  });

  it('drops a person’s overrides with the person', async () => {
    await new AccountRepository(test.db).deleteUser(socks);
    const { rows } = await sql<{
      n: number;
    }>`select count(*)::int as n from user_settings where user_id = ${socks}`.execute(test.db);
    expect(rows[0]?.n).toBe(0);
  });

  it('grants settings.manage to the admin role', async () => {
    const admin = (await new AccountRepository(test.db).listRoles()).find(
      (r) => r.name === 'admin',
    );
    expect(admin?.permissions).toContain('settings.manage');
  });
});
