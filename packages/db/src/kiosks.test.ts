import { BUILTIN_ROLES } from '@plastic-barrel/core';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AccountRepository } from './accounts.ts';
import { KioskRepository, KioskRuleError } from './kiosks.ts';
import { createTestDatabase, type TestDatabase } from './test-db.ts';

let test: TestDatabase;
let accounts: AccountRepository;
let kiosks: KioskRepository;
const now = new Date('2026-11-14T10:00:00Z');
const later = (ms: number) => new Date(now.getTime() + ms);
const screenName = (n: number) => `Screen ${n}`;
let sill: { location: string; place: string; luna: string; oreo: string };

beforeAll(async () => {
  test = await createTestDatabase();
  const known = [...new Set(BUILTIN_ROLES.flatMap((role) => role.permissions))];
  accounts = new AccountRepository(test.db, () => known);
  await accounts.deliverBuiltinRoles(BUILTIN_ROLES);
  kiosks = new KioskRepository(test.db);
  const location = await sql<{ id: string }>`insert into locations (name)
    values ('Cattery') returning id`.execute(test.db);
  const locationId = location.rows[0]?.id as string;
  const place = await sql<{
    id: string;
  }>`insert into places (name, kind, rows, columns, location_id)
    values ('Window sill', 'rack', 1, 2, ${locationId}) returning id`.execute(test.db);
  const placeId = place.rows[0]?.id as string;
  const printer = (name: string) =>
    sql<{ id: string }>`insert into printers (name, adapter, base_url)
    values (${name}, 'moonraker', 'http://127.0.0.1:17101') returning id`.execute(test.db);
  sill = {
    location: locationId,
    place: placeId,
    luna: (await printer('Luna')).rows[0]?.id as string,
    oreo: (await printer('Oreo')).rows[0]?.id as string,
  };
});

afterAll(async () => {
  await test?.drop();
});

describe('KioskRepository', () => {
  it('makes a kiosk with the kiosk role, no usable password and all places shown', async () => {
    const kiosk = await kiosks.create(
      { name: 'Farm screen', kind: 'touch', roles: ['kiosk'] },
      now,
    );
    expect(kiosk).toMatchObject({
      name: 'Farm screen',
      kind: 'touch',
      roles: ['kiosk'],
      shows: null,
      screens: [],
      createdAt: now,
    });
    const user = await test.db
      .selectFrom('users')
      .select(['username', 'password_hash'])
      .where('id', '=', kiosk.id)
      .executeTakeFirstOrThrow();
    expect(user.username).toMatch(/^kiosk-[0-9a-f]{8}$/);
    expect(user.password_hash).toBe('!');
    expect(await kiosks.findByUser(kiosk.id)).toEqual({
      id: kiosk.id,
      name: 'Farm screen',
      kind: 'touch',
      shows: null,
    });
  });

  it('finds no kiosk behind a person', async () => {
    const person = await accounts.createUser('mittens', 'hash', ['operator']);
    expect(await kiosks.findByUser(person.id)).toBeNull();
  });

  it('refuses a taken name, an unknown role and an admin role, and writes nothing', async () => {
    const before = await kiosks.list();
    const refused = async (input: Parameters<KioskRepository['create']>[0]) => {
      const error = await kiosks.create(input, now).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(KioskRuleError);
      return (error as KioskRuleError).code;
    };
    expect(await refused({ name: 'Farm screen', kind: 'board', roles: [] })).toBe(
      'kiosk_name_taken',
    );
    expect(await refused({ name: 'Cat tower', kind: 'board', roles: ['purr_patrol'] })).toBe(
      'unknown_roles',
    );
    expect(await refused({ name: 'Cat tower', kind: 'board', roles: ['kiosk', 'admin'] })).toBe(
      'admin_role_protected',
    );
    expect(await kiosks.list()).toEqual(before);
  });

  it('keeps what a kiosk shows, and an empty choice shows nothing rather than everything', async () => {
    const board = await kiosks.create(
      {
        name: 'Office board',
        kind: 'board',
        roles: ['kiosk'],
        shows: { locations: [], places: [sill.place], printers: [sill.oreo] },
      },
      now,
    );
    expect(board.shows).toEqual({ locations: [], places: [sill.place], printers: [sill.oreo] });
    const changed = await kiosks.update(board.id, {
      shows: { locations: [sill.location], places: [], printers: [] },
    });
    expect(changed?.shows).toEqual({ locations: [sill.location], places: [], printers: [] });
    const empty = await kiosks.update(board.id, {
      shows: { locations: [], places: [], printers: [] },
    });
    expect(empty?.shows).toEqual({ locations: [], places: [], printers: [] });
    expect((await kiosks.update(board.id, { shows: null }))?.shows).toBeNull();
  });

  it('a deleted printer drops out of what a kiosk shows', async () => {
    const extra = await sql<{ id: string }>`insert into printers (name, adapter, base_url)
      values ('Pumpkin', 'moonraker', 'http://127.0.0.1:17102') returning id`.execute(test.db);
    const pumpkin = extra.rows[0]?.id as string;
    const kiosk = await kiosks.create(
      {
        name: 'Pumpkin screen',
        kind: 'touch',
        roles: ['kiosk'],
        shows: { locations: [], places: [], printers: [pumpkin] },
      },
      now,
    );
    await sql`delete from printers where id = ${pumpkin}`.execute(test.db);
    expect((await kiosks.get(kiosk.id))?.shows).toEqual({
      locations: [],
      places: [],
      printers: [],
    });
  });

  it('changes the name, kind and roles, refusing an admin role', async () => {
    const kiosk = await kiosks.create({ name: 'Rack screen', kind: 'touch', roles: [] }, now);
    const changed = await kiosks.update(kiosk.id, {
      name: 'Rack board',
      kind: 'board',
      roles: ['kiosk', 'viewer'],
    });
    expect(changed).toMatchObject({
      name: 'Rack board',
      kind: 'board',
      roles: ['kiosk', 'viewer'],
    });
    await expect(kiosks.update(kiosk.id, { roles: ['admin'] })).rejects.toMatchObject({
      code: 'admin_role_protected',
    });
    expect((await kiosks.get(kiosk.id))?.roles).toEqual(['kiosk', 'viewer']);
    expect(await kiosks.update('00000000-0000-4000-8000-000000000000', { name: 'x' })).toBeNull();
  });

  it('refuses any is_admin role, not only the one named admin', async () => {
    await sql`insert into roles (name, permissions, labels, is_admin)
      values ('top_cat', '{}', '{}', true)`.execute(test.db);
    await expect(
      kiosks.create({ name: 'Top screen', kind: 'touch', roles: ['top_cat'] }, now),
    ).rejects.toMatchObject({ code: 'admin_role_protected' });
  });

  it('counts kiosks per role', async () => {
    const counts = await kiosks.countByRole();
    const listed = await kiosks.list();
    expect(counts.get('kiosk')).toBe(listed.filter((k) => k.roles.includes('kiosk')).length);
    expect(counts.get('operator')).toBeUndefined();
  });

  it('names screens Screen 1, Screen 2, and gives a freed number out again', async () => {
    const kiosk = await kiosks.create({ name: 'Litter screen', kind: 'touch', roles: [] }, now);
    const expires = later(14 * 86_400_000);
    const first = await kiosks.createScreenSession(
      { kioskId: kiosk.id, tokenHash: 'hash-1', name: null, connectedBy: 'whiskers' },
      screenName,
      now,
      expires,
    );
    const second = await kiosks.createScreenSession(
      { kioskId: kiosk.id, tokenHash: 'hash-2', name: null, connectedBy: 'whiskers' },
      screenName,
      now,
      expires,
    );
    const named = await kiosks.createScreenSession(
      { kioskId: kiosk.id, tokenHash: 'hash-3', name: 'By the rack', connectedBy: 'socks' },
      screenName,
      now,
      expires,
    );
    expect([first.name, second.name, named.name]).toEqual(['Screen 1', 'Screen 2', 'By the rack']);
    expect(named).toMatchObject({ connectedBy: 'socks', connectedAt: now, lastSeenAt: now });
    expect(await kiosks.deleteScreen(kiosk.id, first.id)).toBe('hash-1');
    const again = await kiosks.createScreenSession(
      { kioskId: kiosk.id, tokenHash: 'hash-4', name: null, connectedBy: 'whiskers' },
      screenName,
      now,
      expires,
    );
    expect(again.name).toBe('Screen 1');
    expect(await kiosks.renameScreen(kiosk.id, again.id, 'Food bowl')).toBe(true);
    const screens = (await kiosks.get(kiosk.id))?.screens.map((screen) => screen.name);
    expect(screens).toEqual(['By the rack', 'Food bowl', 'Screen 2']);
    expect(await kiosks.deleteScreen(kiosk.id, first.id)).toBeNull();
  });

  it('moves a screen’s expiry on contact and writes last seen at most once a minute', async () => {
    const kiosk = await kiosks.create({ name: 'Nap screen', kind: 'touch', roles: [] }, now);
    await kiosks.createScreenSession(
      { kioskId: kiosk.id, tokenHash: 'nap', name: null, connectedBy: 'whiskers' },
      screenName,
      now,
      later(86_400_000),
    );
    const read = () =>
      test.db
        .selectFrom('sessions')
        .select(['expires_at', 'last_seen_at'])
        .where('id', '=', 'nap')
        .executeTakeFirstOrThrow();
    expect(await kiosks.touchScreen('nap', later(30_000), later(30_000 + 86_400_000))).toBe(false);
    expect(await read()).toEqual({ expires_at: later(86_400_000), last_seen_at: now });
    expect(await kiosks.touchScreen('nap', later(61_000), later(61_000 + 86_400_000))).toBe(true);
    expect(await read()).toEqual({
      expires_at: later(61_000 + 86_400_000),
      last_seen_at: later(61_000),
    });
    expect(await kiosks.touchScreen('no-such-session', later(61_000), later(1))).toBe(false);
  });

  it('a person’s session is never touched as a screen', async () => {
    const person = await accounts.createUser('socks', 'hash', ['viewer']);
    await accounts.createSession(person.id, 'person-hash', later(86_400_000));
    expect(await kiosks.touchScreen('person-hash', later(120_000), later(999_999_999))).toBe(false);
  });

  it('deleting a kiosk deletes its user and its screens', async () => {
    const kiosk = await kiosks.create({ name: 'Short-lived', kind: 'touch', roles: [] }, now);
    await kiosks.createScreenSession(
      { kioskId: kiosk.id, tokenHash: 'gone', name: null, connectedBy: 'whiskers' },
      screenName,
      now,
      later(86_400_000),
    );
    expect(await kiosks.delete(kiosk.id)).toBe(true);
    expect(await kiosks.get(kiosk.id)).toBeNull();
    expect(await accounts.getUser(kiosk.id)).toBeNull();
    expect(await accounts.findSession('gone', now)).toBeNull();
    expect(await kiosks.delete(kiosk.id)).toBe(false);
  });
});
