import { sql } from 'kysely';
import { afterEach, describe, expect, it } from 'vitest';
import { migrateTo } from '../migrations.ts';
import { createTestDatabase, type TestDatabase } from '../test-db.ts';

const BEFORE = '0131-queue-calendar';
const MIGRATION = '0133-printer-modes';

let test: TestDatabase | undefined;

afterEach(async () => {
  await test?.drop();
  test = undefined;
});

type Db = TestDatabase['db'];

async function one(db: Db, query: ReturnType<typeof sql<{ id: string }>>): Promise<string> {
  const id = (await query.execute(db)).rows[0]?.id;
  if (id === undefined) throw new Error('Nothing inserted');
  return id;
}

const WHOLE = JSON.stringify([
  [0, 0],
  [500, 0],
  [500, 500],
  [0, 500],
]);
const STRIP = JSON.stringify([
  [125, 0],
  [375, 0],
  [375, 500],
  [125, 500],
]);

/** A model as the Orca import stored it before modes existed. */
async function model(db: Db, name: string, polygon: string): Promise<string> {
  const ref = JSON.stringify({ model: name, commit: 'abc123' });
  return one(
    db,
    sql`insert into printer_models (vendor, name, variants, bed_polygon, bed_exclude, max_height,
        source, source_key, source_ref)
      values ('Whiskers Works', ${name}, '{0.4}', ${polygon}::jsonb, '[]'::jsonb, 500, 'orca',
        ${`Whiskers Works/${name}`}, ${ref}::jsonb)
      returning id`,
  );
}

async function profile(db: Db, modelId: string, name: string): Promise<string> {
  return one(
    db,
    sql`insert into printer_profiles (model_id, name, variant, nozzle_diameters, source, source_key,
        source_ref)
      values (${modelId}, ${name}, '0.4', '{0.4,0.4}', 'orca', ${`Whiskers Works/${name}`},
        ${JSON.stringify({ preset: name })}::jsonb)
      returning id`,
  );
}

describe('migration 0133, printer modes', () => {
  it('folds a copy-mode model into its single-mode model and keeps the profile ids', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const { db } = test;
    const tower = await model(db, 'Cat Tower 500', WHOLE);
    const copyModel = await model(db, 'Cat Tower 500 COPY MODE', STRIP);
    const single = await profile(db, tower, 'Cat Tower 500 0.4 nozzle');
    const copy = await profile(db, copyModel, 'Cat Tower 500 COPY MODE 0.4 nozzle');
    const plate = await one(
      db,
      sql`insert into plates (name, printer_profile_id) values ('Laser mice', ${copy}) returning id`,
    );
    await sql`insert into light_descriptors (model_id, name, kind, params)
      values (${copyModel}, 'Head', 'klipper_pin', '{"pin": "head_light"}'::jsonb)`.execute(db);
    // A hand-made model whose name only looks like a mode model stays as it is.
    const scratcher = await one(
      db,
      sql`insert into printer_models (vendor, name, bed_polygon, bed_exclude, max_height)
        values ('Whiskers Works', 'Cat Tower 500 MIRROR MODE', ${STRIP}::jsonb, '[]'::jsonb, 500)
        returning id`,
    );

    await migrateTo(db, MIGRATION);

    const models = await sql<{ id: string; name: string }>`select id, name from printer_models
      order by name`.execute(db);
    expect(models.rows).toEqual([
      { id: tower, name: 'Cat Tower 500' },
      { id: scratcher, name: 'Cat Tower 500 MIRROR MODE' },
    ]);
    const profiles = await sql<{
      id: string;
      model_id: string;
      mode: string;
      bed_polygon: unknown;
      max_height: number | null;
      model: string | null;
    }>`select id, model_id, mode, bed_polygon, max_height, source_ref->>'model' as model
      from printer_profiles order by name`.execute(db);
    expect(profiles.rows).toEqual([
      {
        id: single,
        model_id: tower,
        mode: 'single',
        bed_polygon: null,
        max_height: null,
        model: null,
      },
      {
        id: copy,
        model_id: tower,
        mode: 'copy',
        bed_polygon: JSON.parse(STRIP),
        max_height: 500,
        model: 'Cat Tower 500 COPY MODE',
      },
    ]);
    const plates = await sql<{ id: string; printer_profile_id: string }>`select id,
      printer_profile_id from plates`.execute(db);
    expect(plates.rows).toEqual([{ id: plate, printer_profile_id: copy }]);
    const lights = await sql<{ model_id: string }>`select model_id from light_descriptors`.execute(
      db,
    );
    expect(lights.rows).toEqual([{ model_id: tower }]);
    await expect(
      sql`update printer_profiles set mode = 'twin' where id = ${copy}`.execute(db),
    ).rejects.toThrow();
  });

  it('moves a printer on a copy profile to the single profile of its nozzle', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const { db } = test;
    const tower = await model(db, 'Cat Tower 500', WHOLE);
    const copyModel = await model(db, 'cat tower 500 copy mode', STRIP);
    const single = await profile(db, tower, 'Cat Tower 500 0.4 nozzle');
    const copy = await profile(db, copyModel, 'Cat Tower 500 COPY MODE 0.4 nozzle');
    await sql`insert into printers (name, adapter, base_url, profile_id)
      values ('Tiger', 'moonraker', 'http://tiger.local', ${copy})`.execute(db);

    await migrateTo(db, MIGRATION);

    const printers = await sql<{ profile_id: string }>`select profile_id from printers`.execute(db);
    expect(printers.rows).toEqual([{ profile_id: single }]);
  });

  it('down drops the modes and leaves the folded models folded', async () => {
    test = await createTestDatabase({ migrateTo: MIGRATION });
    const { db } = test;
    await migrateTo(db, BEFORE);
    const columns = await sql<{ n: number }>`select count(*)::int as n
      from information_schema.columns
      where table_name = 'printer_profiles' and column_name = 'mode'`.execute(db);
    expect(columns.rows[0]?.n).toBe(0);
  });
});
