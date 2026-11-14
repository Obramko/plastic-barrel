import { sql } from 'kysely';
import { afterEach, describe, expect, it } from 'vitest';
import { migrateToLatest } from '../migrations.ts';
import { createTestDatabase, insertOldUser, type TestDatabase } from '../test-db.ts';

const BEFORE = '0092-pause-file-and-print-time';

let test: TestDatabase | undefined;

afterEach(async () => {
  await test?.drop();
  test = undefined;
});

describe('migration 0093-personal-slicer-addresses', () => {
  it('deletes the shared addresses, keeps their uploads and drops slicer.keys', async () => {
    test = await createTestDatabase({ migrateTo: BEFORE });
    const db = test.db;
    const { rows: models } = await sql<{ id: string }>`insert into printer_models
      (vendor, name, bed_polygon, max_height)
      values ('Whisker Works', 'Cat Tower', '[[0,0],[220,0],[220,220],[0,220]]', 250)
      returning id`.execute(db);
    const { rows: profiles } = await sql<{ id: string }>`insert into printer_profiles
      (model_id, name) values (${models[0]?.id}, 'Cat Tower 0.4') returning id`.execute(db);
    const profileId = profiles[0]?.id as string;
    const { rows: endpoints } = await sql<{ id: string }>`insert into slicer_endpoints
      (printer_profile_id, segment, key_hash) values (${profileId}, 'shared-segment', 'hash')
      returning id`.execute(db);
    await sql`insert into plate_uploads
      (original_name, source, sha256, analysis, proposal, reasons, slicer_endpoint_id)
      values ('Wand handles x4.gcode', 'slicer', ${'a'.repeat(64)}, '{}', '{}', '{}',
        ${endpoints[0]?.id})`.execute(db);
    await sql`insert into roles (name, permissions, labels, is_admin)
      values ('slicers', ${['files.upload', 'slicer.keys']}, '{}', false)`.execute(db);
    const whiskers = await insertOldUser(db, 'whiskers', ['slicers']);
    const ginger = await insertOldUser(db, 'ginger', ['slicers']);
    await sql`insert into api_tokens (user_id, name, token_hash, permissions, created_at)
      values (${whiskers}, 'cat bot', 'hash', ${['slicer.keys', 'files.upload']},
        '2026-11-01T00:00:00Z')`.execute(db);

    await migrateToLatest(db);

    const left = await sql<{ n: number }>`select count(*)::int as n from slicer_endpoints`.execute(
      db,
    );
    expect(left.rows[0]?.n).toBe(0);
    const uploads = await sql<{ slicer_endpoint_id: string | null }>`select slicer_endpoint_id
      from plate_uploads`.execute(db);
    expect(uploads.rows).toEqual([{ slicer_endpoint_id: null }]);
    const roles = await sql<{ permissions: string[] }>`select permissions from roles`.execute(db);
    for (const role of roles.rows) expect(role.permissions).not.toContain('slicer.keys');
    expect(roles.rows.some((role) => role.permissions.includes('files.upload'))).toBe(true);
    const tokens = await sql<{ permissions: string[] }>`select permissions from api_tokens`.execute(
      db,
    );
    expect(tokens.rows).toEqual([{ permissions: ['files.upload'] }]);

    const insert = (userId: string, segment: string) =>
      sql`insert into slicer_endpoints (printer_profile_id, user_id, segment, key_hash)
        values (${profileId}, ${userId}, ${segment}, 'hash')`.execute(db);
    await insert(whiskers, 'whiskers-tower');
    await insert(ginger, 'ginger-tower');
    await expect(insert(ginger, 'ginger-again')).rejects.toThrow();
  });
});
