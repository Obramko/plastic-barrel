import { sql } from 'kysely';
import { afterEach, describe, expect, it } from 'vitest';
import { migrateTo, migrateToLatest } from '../migrations.ts';
import { createTestDatabase, type TestDatabase } from '../test-db.ts';

const BEFORE = '0123-farewell-message';
const TABLES = ['scheduler_decision_log', 'scheduler_person_picks', 'scheduler_reservations'];

let test: TestDatabase | undefined;

afterEach(async () => {
  await test?.drop();
  test = undefined;
});

async function columns(db: TestDatabase['db'], table: string): Promise<string[]> {
  const found = await sql<{ name: string }>`select column_name as name
    from information_schema.columns
    where table_schema = 'public' and table_name = ${table}`.execute(db);
  return found.rows.map((row) => row.name);
}

async function schedulerTables(db: TestDatabase['db']): Promise<string[]> {
  const found = await sql<{ name: string }>`select table_name as name
    from information_schema.tables
    where table_schema = 'public' and table_name = any(${TABLES})
    order by table_name`.execute(db);
  return found.rows.map((row) => row.name);
}

describe('migration 0124-remove-old-scheduler', () => {
  it('drops the old scheduler’s tables with their rows, and down brings them back empty', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const db = test.db;
    const printer = await sql<{ id: string }>`insert into printers (name, adapter, base_url)
      values ('Mittens', 'moonraker', 'http://127.0.0.1:7125') returning id`.execute(db);
    const printerId = printer.rows[0]?.id;
    await sql`insert into scheduler_decision_log (printer_id, decided_at, mode, kind, reason, explanation)
      values (${printerId}, now(), 'shadow', 'wait', 'no_queue', '[]')`.execute(db);
    expect(await schedulerTables(db)).toEqual(TABLES);

    await migrateToLatest(db);
    expect(await schedulerTables(db)).toEqual([]);

    await migrateTo(db, BEFORE);
    expect(await schedulerTables(db)).toEqual(TABLES);
    const rows = await sql<{ count: string }>`select count(*) as count
      from scheduler_decision_log`.execute(db);
    expect(rows.rows[0]?.count).toBe('0');
  });

  it('sets a stored scheduler mode `on` or `shadow` to `off` on every level', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const db = test.db;
    const user = await sql<{ id: string }>`insert into users (username, password_hash)
      values ('whiskers', 'hash') returning id`.execute(db);
    const userId = user.rows[0]?.id;
    const tom = await sql<{ id: string }>`insert into users (username, password_hash)
      values ('tom', 'hash') returning id`.execute(db);
    const tomId = tom.rows[0]?.id;
    const location = await sql<{ id: string }>`insert into locations (name)
      values ('Cat house') returning id`.execute(db);
    const locationId = location.rows[0]?.id;
    await sql`insert into farm_settings (key, value, updated_at)
      values ('schedulerMode', '"shadow"', now()), ('visitToleranceMin', '20', now())`.execute(db);
    await sql`insert into user_settings (user_id, key, value)
      values (${userId}, 'schedulerMode', '"on"'), (${tomId}, 'schedulerMode', '"off"')`.execute(
      db,
    );
    await sql`insert into setting_values (level, target_id, key, value, updated_at)
      values ('location', ${locationId}, 'schedulerMode', '"shadow"', now())`.execute(db);

    await migrateToLatest(db);

    const values = await sql<{ level: string; value: unknown }>`
      select 'farm' as level, value from farm_settings where key = 'schedulerMode'
      union all select 'user', value from user_settings where key = 'schedulerMode'
      union all select level, value from setting_values where key = 'schedulerMode'
      order by level`.execute(db);
    expect(values.rows).toEqual([
      { level: 'farm', value: 'off' },
      { level: 'location', value: 'off' },
      { level: 'user', value: 'off' },
      { level: 'user', value: 'off' },
    ]);
    const other = await sql<{ value: unknown }>`select value from farm_settings
      where key = 'visitToleranceMin'`.execute(db);
    expect(other.rows).toEqual([{ value: 20 }]);
  });

  it('deletes the stored values of the old engine’s settings on every level', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const db = test.db;
    const user = await sql<{ id: string }>`insert into users (username, password_hash)
      values ('whiskers', 'hash') returning id`.execute(db);
    const userId = user.rows[0]?.id;
    const location = await sql<{ id: string }>`insert into locations (name)
      values ('Cat house') returning id`.execute(db);
    const locationId = location.rows[0]?.id;
    const place = await sql<{
      id: string;
    }>`insert into places (name, kind, rows, columns, location_id)
      values ('Cat tree', 'rack', 1, 2, ${locationId}) returning id`.execute(db);
    const placeId = place.rows[0]?.id;
    await sql`insert into farm_settings (key, value, updated_at)
      values ('swapThresholdMin', '60', now()), ('runoutPolicy', '"spool_timing_first"', now()),
        ('visitCostMin', '30', now()), ('deadlineWarningLeadH', '12', now()),
        ('visitToleranceMin', '20', now())`.execute(db);
    await sql`insert into user_settings (user_id, key, value)
      values (${userId}, 'visitCostMin', '45'), (${userId}, 'clearMinS', '20')`.execute(db);
    await sql`insert into setting_values (level, target_id, key, value, updated_at)
      values ('location', ${locationId}, 'swapStrategy', '"priority_only"', now()),
        ('place', ${placeId}, 'reservationMinSavingMin', '5', now()),
        ('order', gen_random_uuid(), 'deadlineMarginPct', '30', now()),
        ('location', ${locationId}, 'cameraAccess', '"direct"', now())`.execute(db);

    // No further: a later migration may store values of its own.
    await migrateTo(db, '0124-remove-old-scheduler');

    const keys = await sql<{ key: string }>`
      select key from farm_settings union all select key from user_settings
      union all select key from setting_values order by key`.execute(db);
    expect(keys.rows.map((row) => row.key)).toEqual([
      'cameraAccess',
      'clearMinS',
      'visitToleranceMin',
    ]);
  });

  it('deletes the deadline warnings and keeps other notifications', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const db = test.db;
    await sql`insert into notifications (kind, printer_name, created_at)
      values ('deadline_at_risk', '', now()), ('print_finished', 'Mittens', now())`.execute(db);

    await migrateToLatest(db);

    const kinds = await sql<{ kind: string }>`select kind from notifications`.execute(db);
    expect(kinds.rows).toEqual([{ kind: 'print_finished' }]);
  });

  it('drops the avoid-runouts tick of day exceptions, and down brings it back unticked', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const db = test.db;
    const location = await sql<{ id: string }>`insert into locations (name)
      values ('Cat house') returning id`.execute(db);
    await sql`insert into schedule_exceptions (location_id, user_id, date, kind, avoid_runouts)
      values (${location.rows[0]?.id}, null, '2026-11-06', 'off', true)`.execute(db);

    await migrateToLatest(db);
    expect(await columns(db, 'schedule_exceptions')).not.toContain('avoid_runouts');

    await migrateTo(db, BEFORE);
    const days = await sql<{ avoid: boolean }>`select avoid_runouts as avoid
      from schedule_exceptions`.execute(db);
    expect(days.rows).toEqual([{ avoid: false }]);
    const comment = await sql<{ comment: string | null }>`select col_description(
      'schedule_exceptions'::regclass, (select attnum from pg_attribute
        where attrelid = 'schedule_exceptions'::regclass and attname = 'avoid_runouts')) as comment`.execute(
      db,
    );
    expect(comment.rows[0]?.comment).toMatch(/^On a location row/);
  });

  it('drops the hassle level of plates, and down brings it back with every plate normal', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const db = test.db;
    const model = await sql<{ id: string }>`insert into printer_models
      (vendor, name, technology, bed_polygon, max_height)
      values ('Cat', 'Kitten Mini', 'fff', '[]', 250) returning id`.execute(db);
    const profile = await sql<{ id: string }>`insert into printer_profiles (model_id, name)
      values (${model.rows[0]?.id}, 'Cat Tower 0.4') returning id`.execute(db);
    await sql`insert into plates (name, printer_profile_id, hassle)
      values ('Feather clips x10', ${profile.rows[0]?.id}, 'hassle')`.execute(db);

    await migrateToLatest(db);
    expect(await columns(db, 'plates')).not.toContain('hassle');

    await migrateTo(db, BEFORE);
    const plates = await sql<{ hassle: string }>`select hassle from plates`.execute(db);
    expect(plates.rows).toEqual([{ hassle: 'normal' }]);
    await expect(sql`update plates set hassle = 'frantic'`.execute(db)).rejects.toThrow(
      /check constraint/,
    );
    const comment = await sql<{ comment: string | null }>`select col_description(
      'plates'::regclass, (select attnum from pg_attribute
        where attrelid = 'plates'::regclass and attname = 'hassle')) as comment`.execute(db);
    expect(comment.rows[0]?.comment).toMatch(/^How much of a person's attention/);
  });

  it('drops free hours and the free and busy changes, and down brings them back empty', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const db = test.db;
    const user = await sql<{ id: string }>`insert into users (username, password_hash)
      values ('whiskers', 'hash') returning id`.execute(db);
    const userId = user.rows[0]?.id;
    const location = await sql<{ id: string }>`insert into locations (name)
      values ('Cat house') returning id`.execute(db);
    const locationId = location.rows[0]?.id;
    const free = '[{"days": [1], "from": "10:00", "to": "14:00"}]';
    await sql`insert into person_schedules (user_id, location_id, weekly, free_hours, updated_at)
      values (${userId}, ${locationId}, '[]', ${free}::jsonb, now())`.execute(db);
    await sql`insert into location_hours (location_id, weekly, free_hours, updated_at)
      values (${locationId}, '[]', ${free}::jsonb, now())`.execute(db);
    await sql`insert into presence_changes
      (user_id, location_id, kind, at, from_at, to_at, said_at, said_by_name)
      values
        (${userId}, ${locationId}, 'free', null, now(), now() + interval '1 hour', now(), 'whiskers'),
        (${userId}, ${locationId}, 'busy', now(), null, null, now(), 'whiskers'),
        (${userId}, ${locationId}, 'leave_at', now(), null, null, now(), 'whiskers')`.execute(db);

    await migrateToLatest(db);
    expect(await columns(db, 'person_schedules')).not.toContain('free_hours');
    expect(await columns(db, 'location_hours')).not.toContain('free_hours');
    const kinds = await sql<{ kind: string }>`select kind from presence_changes`.execute(db);
    expect(kinds.rows).toEqual([{ kind: 'leave_at' }]);
    await expect(
      sql`insert into presence_changes (user_id, location_id, kind, at, said_at, said_by_name)
        values (${userId}, ${locationId}, 'busy', now(), now(), 'whiskers')`.execute(db),
    ).rejects.toThrow(/check constraint/);

    await migrateTo(db, BEFORE);
    const weeks = await sql<{ free: unknown }>`select free_hours as free from person_schedules
      union all select free_hours from location_hours`.execute(db);
    expect(weeks.rows).toEqual([{ free: [] }, { free: [] }]);
    await sql`insert into presence_changes (user_id, location_id, kind, at, said_at, said_by_name)
      values (${userId}, ${locationId}, 'busy', now(), now(), 'whiskers')`.execute(db);
  });
});
