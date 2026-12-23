import { zoneOf } from '@plastic-barrel/core';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LocationRepository, LocationRuleError } from './locations.ts';
import { migrateTo, migrateToLatest } from './migrations.ts';
import { PlaceRepository } from './places.ts';
import { createTestDatabase, type TestDatabase } from './test-db.ts';

const now = new Date('2026-10-26T12:00:00Z');

describe('the locations migration', () => {
  it('creates the default location and puts every place in it', async () => {
    const old = await createTestDatabase({ migrateTo: '0026-builtin-roles' });
    try {
      await sql`insert into places (name, kind, rows, columns) values ('Cat tree', 'rack', 2, 2)`.execute(
        old.db,
      );
      await sql`insert into places (name, kind, rows, columns) values ('Sofa', 'table', 1, 3)`.execute(
        old.db,
      );
      await migrateToLatest(old.db);
      const locations = await new LocationRepository(old.db).list();
      expect(locations).toEqual([
        expect.objectContaining({
          name: 'Farm',
          isDefault: true,
          timeZone: null,
          lastVisitAt: null,
        }),
      ]);
      const rows = await old.db.selectFrom('places').select(['name', 'location_id']).execute();
      expect(rows.map((row) => row.location_id)).toEqual([locations[0]?.id, locations[0]?.id]);
    } finally {
      await old.drop();
    }
  });

  it("copies the farm's last visit", async () => {
    const old = await createTestDatabase({ migrateTo: '0026-builtin-roles' });
    try {
      await sql`insert into system_state (key, value)
        values ('last_visit_at', ${JSON.stringify('2026-10-30T18:15:00.000Z')})`.execute(old.db);
      await migrateToLatest(old.db);
      const farm = await new LocationRepository(old.db).default();
      expect(farm.lastVisitAt).toEqual(new Date('2026-10-30T18:15:00.000Z'));
    } finally {
      await old.drop();
    }
  });
});

describe('rolling the locations back', () => {
  it("writes the latest visit back as the farm's", async () => {
    const old = await createTestDatabase({ migrateTo: '0026-builtin-roles' });
    try {
      await sql`insert into system_state (key, value)
        values ('last_visit_at', ${JSON.stringify('2026-10-30T18:15:00.000Z')})`.execute(old.db);
      await migrateTo(old.db, '0030-locations');
      const farm = await new LocationRepository(old.db).default();
      await new LocationRepository(old.db).saveLastVisitAt(
        farm.id,
        new Date('2026-10-30T19:00:00.000Z'),
      );
      await migrateTo(old.db, '0026-builtin-roles');
      const row = await sql<{ value: unknown }>`
        select value from system_state where key = 'last_visit_at'`.execute(old.db);
      expect(row.rows[0]?.value).toBe('2026-10-30T19:00:00.000Z');
    } finally {
      await old.drop();
    }
  });
});

describe('LocationRepository', () => {
  let test: TestDatabase;
  let locations: LocationRepository;

  beforeAll(async () => {
    test = await createTestDatabase();
    locations = new LocationRepository(test.db);
  });

  afterAll(async () => {
    await test?.drop();
  });

  it('creates, updates and lists locations after the default', async () => {
    const home = await locations.create({ name: 'Home', timeZone: 'Europe/Paris' });
    expect(home).toEqual(
      expect.objectContaining({
        name: 'Home',
        timeZone: 'Europe/Paris',
        isDefault: false,
        sort: 1,
      }),
    );
    const renamed = await locations.update(home.id, { name: 'Cat house', timeZone: null });
    expect(renamed).toEqual(expect.objectContaining({ name: 'Cat house', timeZone: null }));
    expect((await locations.list()).map((location) => location.name)).toEqual([
      'Farm',
      'Cat house',
    ]);
    expect(await locations.get(home.id)).toEqual(renamed);
    await locations.remove(home.id, now);
    expect(await locations.get(home.id)).toBeNull();
  });

  it('gives the Night of a new location less idle time, and its other queues nothing', async () => {
    const den = await locations.create({ name: 'Den', timeZone: null });
    const { rows } = await sql<{ preset: string; value: string | null }>`
      select queues.preset, v.value #>> '{}' as value from queues
        left join setting_values v
          on v.level = 'queue' and v.target_id = queues.id and v.key = 'groupPick'
      where queues.location_id = ${den.id} order by queues.position`.execute(test.db);
    expect(rows).toEqual([
      { preset: 'manual', value: null },
      { preset: 'day', value: null },
      { preset: 'night', value: 'least_idle' },
      { preset: 'rest', value: null },
    ]);
    await locations.remove(den.id, now);
  });

  it('saves the last visit per location', async () => {
    const farm = await locations.default();
    await locations.saveLastVisitAt(farm.id, new Date('2026-10-31T08:00:00Z'));
    expect((await locations.default()).lastVisitAt).toEqual(new Date('2026-10-31T08:00:00Z'));
  });

  it('saves the last print start per location', async () => {
    const farm = await locations.default();
    expect(farm.lastPrintStartAt).toBeNull();
    await locations.saveLastPrintStartAt(farm.id, new Date('2026-10-31T08:05:00Z'));
    expect((await locations.default()).lastPrintStartAt).toEqual(new Date('2026-10-31T08:05:00Z'));
  });

  it('refuses to delete the default', async () => {
    const farm = await locations.default();
    await expect(locations.remove(farm.id, now)).rejects.toThrow(
      expect.objectContaining({ code: 'is_default' }),
    );
    await expect(locations.remove(farm.id, now)).rejects.toBeInstanceOf(LocationRuleError);
  });

  it('refuses to delete a location with places', async () => {
    const shed = await locations.create({ name: 'Shed', timeZone: null });
    await new PlaceRepository(test.db).create({
      name: 'Scratching shelf',
      kind: 'rack',
      rows: 1,
      columns: 1,
      locationId: shed.id,
    });
    await expect(locations.remove(shed.id, now)).rejects.toThrow(
      expect.objectContaining({ code: 'has_places' }),
    );
  });

  it('zoneOf falls back to the farm zone', () => {
    expect(zoneOf({ timeZone: null }, 'Europe/Paris')).toBe('Europe/Paris');
    expect(zoneOf({ timeZone: 'Asia/Tokyo' }, 'Europe/Paris')).toBe('Asia/Tokyo');
  });
});
