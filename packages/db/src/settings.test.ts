import { randomBytes } from 'node:crypto';
import { rectangleBed } from '@plastic-barrel/core';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AccountRepository } from './accounts.ts';
import { migrateTo, migrateToLatest } from './migrations.ts';
import { PrinterModelRepository } from './printer-models.ts';
import { PrinterRepository } from './printers.ts';
import { SettingsRepository } from './settings.ts';
import {
  createTestDatabase,
  createTestFiles,
  type TestDatabase,
  type TestFiles,
} from './test-db.ts';

let test: TestDatabase;

let storage: TestFiles;
let settings: SettingsRepository;
let whiskers: string;
let socks: string;
const now = new Date('2026-10-26T05:00:00Z');

beforeAll(async () => {
  test = await createTestDatabase();
  settings = new SettingsRepository(test.db);
  const accounts = new AccountRepository(test.db, () => []);
  whiskers = (await accounts.createUser('whiskers', 'hash', ['viewer'])).id;
  socks = (await accounts.createUser('socks', 'hash', ['viewer'])).id;
});

afterAll(async () => {
  await test?.drop();
  await storage?.remove();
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
    await new AccountRepository(test.db, () => []).deleteUser(socks);
    const { rows } = await sql<{
      n: number;
    }>`select count(*)::int as n from user_settings where user_id = ${socks}`.execute(test.db);
    expect(rows[0]?.n).toBe(0);
  });

  it('grants settings.manage to the admin role', async () => {
    const { rows } = await sql<{
      permissions: string[];
    }>`select permissions from roles where name = 'admin'`.execute(test.db);
    expect(rows[0]?.permissions).toContain('settings.manage');
  });
});

describe('model and printer overrides', () => {
  let models: PrinterModelRepository;
  let printers: PrinterRepository;
  let mittens: string;
  let mittensProfile: string;
  let pumpkin: string;
  let luna: string;

  beforeAll(async () => {
    storage = await createTestFiles(test.db);
    models = new PrinterModelRepository(test.db, storage.files);
    printers = new PrinterRepository(test.db, randomBytes(32), storage.files);
    mittens = (
      await models.createModel({
        vendor: 'Whiskers Works',
        name: 'Mittens 220',
        bed: { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 },
      })
    ).id;
    const profile = await models.createProfile({ modelId: mittens, name: 'Mittens 0.4' });
    mittensProfile = profile.id;
    const printer = (name: string, profileId: string | null) =>
      printers.create({
        name,
        adapter: 'moonraker',
        baseUrl: `http://${name}.local`,
        apiKey: null,
        profileId,
      });
    pumpkin = (await printer('pumpkin', profile.id)).id;
    luna = (await printer('luna', null)).id;
  });

  it('has none on a fresh database', async () => {
    expect(await settings.overrides('model', mittens)).toEqual({});
    expect(await settings.overrides('profile', mittensProfile)).toEqual({});
    expect(await settings.overrides('printer', pumpkin)).toEqual({});
  });

  it('stores a model’s, a profile’s and a printer’s values, and clears one with null', async () => {
    await settings.setOverrides('model', mittens, { coolingMin: 30, offlineNotifyMin: 2 }, now);
    await settings.setOverrides('profile', mittensProfile, { coolingMin: 20, bedCheck: 'on' }, now);
    await settings.setOverrides('printer', pumpkin, { coolingMin: 10 }, now);
    await settings.setOverrides('model', mittens, { offlineNotifyMin: null }, now);
    await settings.setOverrides('profile', mittensProfile, { bedCheck: null }, now);
    expect(await settings.overrides('model', mittens)).toEqual({ coolingMin: 30 });
    expect(await settings.overrides('profile', mittensProfile)).toEqual({ coolingMin: 20 });
    expect(await settings.overrides('printer', pumpkin)).toEqual({ coolingMin: 10 });
  });

  it('gives each printer its own values, its profile’s and its model’s', async () => {
    const all = await settings.printerOverrides([
      { id: pumpkin, modelId: mittens, profileId: mittensProfile },
      { id: luna, modelId: null, profileId: null },
    ]);
    expect(all.get(pumpkin)).toEqual({
      model: { coolingMin: 30 },
      profile: { coolingMin: 20 },
      printer: { coolingMin: 10 },
    });
    expect(all.get(luna)).toEqual({ model: {}, profile: {}, printer: {} });
  });

  it('accepts the profile level in the table and refuses an unknown one', async () => {
    await sql`insert into setting_values (level, target_id, key, value, updated_at) values ('profile', ${mittensProfile}, 'bedLimitMm', '0.3', now())`.execute(
      test.db,
    );
    await expect(
      sql`insert into setting_values (level, target_id, key, value, updated_at) values ('place', ${mittensProfile}, 'bedLimitMm', '0.3', now())`.execute(
        test.db,
      ),
    ).rejects.toThrow();
    await settings.setOverrides('profile', mittensProfile, { bedLimitMm: null }, now);
  });

  it('ignores stored values a level may not hold or that are no longer valid', async () => {
    await sql`insert into setting_values (level, target_id, key, value, updated_at) values ('printer', ${luna}, 'language', '"uk"', now()), ('printer', ${luna}, 'coolingMin', '999', now())`.execute(
      test.db,
    );
    expect(await settings.overrides('printer', luna)).toEqual({});
  });

  it('drops a profile’s values with the profile', async () => {
    const spare = (await models.createProfile({ modelId: mittens, name: 'Mittens 0.6' })).id;
    await settings.setOverrides('profile', spare, { coolingMin: 5 }, now);
    await models.deleteProfile(spare);
    const { rows } = await sql<{
      n: number;
    }>`select count(*)::int as n from setting_values where target_id = ${spare}`.execute(test.db);
    expect(rows[0]?.n).toBe(0);
  });

  it('drops a printer’s values with the printer, and a model’s and its profiles’ with the model', async () => {
    await printers.delete(pumpkin);
    await models.deleteModel(mittens);
    const { rows } = await sql<{
      n: number;
    }>`select count(*)::int as n from setting_values where target_id in (${pumpkin}, ${mittens}, ${mittensProfile})`.execute(
      test.db,
    );
    expect(rows[0]?.n).toBe(0);
  });
});

describe('migration 0025', () => {
  it('migrates down, dropping the profile values, and up again', async () => {
    const own = await createTestDatabase();
    try {
      const id = '6f1c2b9e-0a3d-4c5e-8f7a-1b2c3d4e5f60';
      await sql`insert into setting_values (level, target_id, key, value, updated_at) values ('profile', ${id}, 'coolingMin', '5', now()), ('model', ${id}, 'coolingMin', '6', now())`.execute(
        own.db,
      );
      await migrateTo(own.db, '0024-notification-bed');
      const { rows } = await sql<{ level: string }>`select level from setting_values`.execute(
        own.db,
      );
      expect(rows.map((row) => row.level)).toEqual(['model']);
      await migrateToLatest(own.db);
      await sql`insert into setting_values (level, target_id, key, value, updated_at) values ('profile', ${id}, 'coolingMin', '7', now())`.execute(
        own.db,
      );
    } finally {
      await own.drop();
    }
  });
});
