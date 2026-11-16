import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrateTo } from '../migrations.ts';
import { createTestDatabase, type TestDatabase } from '../test-db.ts';

const BEFORE = '0114-schedule-free-hours';
const AFTER = '0115-one-off-files';

let test: TestDatabase;

beforeEach(async () => {
  test = await createTestDatabase();
  await migrateTo(test.db, BEFORE);
});

afterEach(async () => {
  await test.drop();
});

async function one(query: ReturnType<typeof sql>): Promise<string> {
  const { rows } = await query.execute(test.db);
  return (rows[0] as { id: string }).id;
}

async function seed() {
  const model = await one(sql`
    insert into printer_models (vendor, name, technology, bed_polygon, max_height)
    values ('Cat', 'Kitten Mini', 'fff', '[]', 250)
    returning id`);
  const profile = await one(sql`
    insert into printer_profiles (model_id, name) values (${model}, 'Cat Tower 0.4') returning id`);
  const plate = await one(sql`
    insert into plates (name, printer_profile_id) values ('Keychain cat', ${profile}) returning id`);
  const printer = await one(sql`
    insert into printers (name, adapter, base_url) values ('Luna', 'moonraker', 'http://luna')
    returning id`);
  const link = await one(sql`
    insert into slicer_plate_links
      (printer_profile_id, project_name, plate_key, plate_id, made_at, updated_at)
    values (${profile}, 'Keychain cat', '#1', ${plate}, now(), now()) returning id`);
  const upload = await one(sql`
    insert into plate_uploads (original_name, source, sha256, analysis, proposal, reasons, state)
    values ('cat.gcode', 'api', ${'a'.repeat(64)}, '{}', '{}', '{}', 'confirmed') returning id`);
  const run = await one(sql`
    insert into print_runs (printer_id, printer_name, source, state, yields, created_at, started_via)
    values (${printer}, 'Luna', 'manager', 'ended', '{}', now(), 'web') returning id`);
  return { profile, plate, printer, link, upload, run };
}

describe('migration 0115', () => {
  it('keeps old rows and gives them the old meaning', async () => {
    const ids = await seed();

    await migrateTo(test.db, AFTER);

    const { rows: links } = await sql<{ kind: string; plate_id: string; printer: string | null }>`
      select kind, plate_id, one_off_printer_id as printer from slicer_plate_links
      where id = ${ids.link}`.execute(test.db);
    expect(links).toEqual([{ kind: 'plate', plate_id: ids.plate, printer: null }]);
    const { rows: plates } = await sql<{ service: boolean }>`
      select service from plates where id = ${ids.plate}`.execute(test.db);
    expect(plates).toEqual([{ service: false }]);
    const { rows: runs } = await sql<{ upload_id: string | null; started_via: string }>`
      select upload_id, started_via from print_runs where id = ${ids.run}`.execute(test.db);
    expect(runs).toEqual([{ upload_id: null, started_via: 'web' }]);
    const { rows: uploads } = await sql<{ state: string }>`
      select state from plate_uploads where id = ${ids.upload}`.execute(test.db);
    expect(uploads).toEqual([{ state: 'confirmed' }]);
  });

  it('accepts the new upload state, run channel and one-off links', async () => {
    const ids = await seed();
    await migrateTo(test.db, AFTER);

    await sql`update plate_uploads set state = 'one_off' where id = ${ids.upload}`.execute(test.db);
    await sql`update print_runs set started_via = 'slicer', upload_id = ${ids.upload}
      where id = ${ids.run}`.execute(test.db);
    await sql`insert into slicer_plate_links
      (printer_profile_id, project_name, plate_key, plate_id, kind, one_off_printer_id, made_at,
       updated_at)
      values (${ids.profile}, 'Keychain cat', '#2', null, 'one_off', ${ids.printer}, now(), now())`.execute(
      test.db,
    );

    await expect(
      sql`update plate_uploads set state = 'bogus' where id = ${ids.upload}`.execute(test.db),
    ).rejects.toThrow();
  });

  it('refuses a plate link with no plate and a one-off link with one', async () => {
    const ids = await seed();
    await migrateTo(test.db, AFTER);

    await expect(
      sql`insert into slicer_plate_links
        (printer_profile_id, project_name, plate_key, plate_id, kind, made_at, updated_at)
        values (${ids.profile}, 'Keychain cat', '#3', null, 'plate', now(), now())`.execute(
        test.db,
      ),
    ).rejects.toThrow();
    await expect(
      sql`insert into slicer_plate_links
        (printer_profile_id, project_name, plate_key, plate_id, kind, made_at, updated_at)
        values (${ids.profile}, 'Keychain cat', '#4', ${ids.plate}, 'one_off', now(), now())`.execute(
        test.db,
      ),
    ).rejects.toThrow();
  });

  it('sets the upload of a run or file to null when the upload goes', async () => {
    const ids = await seed();
    await migrateTo(test.db, AFTER);
    await sql`update print_runs set upload_id = ${ids.upload} where id = ${ids.run}`.execute(
      test.db,
    );

    await sql`delete from plate_uploads where id = ${ids.upload}`.execute(test.db);

    const { rows } = await sql<{ upload_id: string | null }>`
      select upload_id from print_runs where id = ${ids.run}`.execute(test.db);
    expect(rows).toEqual([{ upload_id: null }]);
  });

  it('goes down again, when no one-off rows are left', async () => {
    await seed();
    await migrateTo(test.db, AFTER);
    await migrateTo(test.db, BEFORE);
    const { rows } = await sql`select 1 from slicer_plate_links`.execute(test.db);
    expect(rows).toHaveLength(1);
  });
});
