import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrateTo } from '../migrations.ts';
import { createTestDatabase, type TestDatabase } from '../test-db.ts';

const BEFORE = '0157-ai-key-expiry';
const AFTER = '0168-notification-locations';

let test: TestDatabase;

beforeEach(async () => {
  test = await createTestDatabase();
});

afterEach(async () => {
  await test.drop();
});

describe('migration 0168', () => {
  it('gives a stored notification its printer’s location, and none to one about the farm', async () => {
    await migrateTo(test.db, BEFORE);
    const { rows } = await sql<{ workshop: string; farm: string }>`
      with workshop as (insert into locations (name) values ('Workshop') returning id),
        shelf as (
          insert into places (location_id, name, kind, rows, columns)
          select id, 'Shelf', 'rack', 1, 2 from workshop returning id
        ),
        added as (
          insert into printers (name, adapter, base_url, place_id, place_row, place_column) values
            ('Mittens', 'moonraker', 'http://mittens', (select id from shelf), 0, 0),
            ('Socks', 'moonraker', 'http://socks', null, null, null)
          returning id, name
        ),
        noted as (
          insert into notifications (kind, printer_id, printer_name, created_at)
          select 'print_finished', id, name, now() from added
          union all select 'catalog_rate_limited', null, '', now()
        )
      select (select id from workshop) as workshop,
        (select id from locations where is_default) as farm`.execute(test.db);
    await migrateTo(test.db, AFTER);
    const stored = await sql<{ printer_name: string; location_ids: string[] | null }>`
      select printer_name, location_ids from notifications order by printer_name`.execute(test.db);
    expect(stored.rows).toEqual([
      { printer_name: '', location_ids: null },
      { printer_name: 'Mittens', location_ids: [rows[0]?.workshop] },
      { printer_name: 'Socks', location_ids: [rows[0]?.farm] },
    ]);
    await migrateTo(test.db, BEFORE);
  });
});
