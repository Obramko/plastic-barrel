import { randomBytes } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LocationRepository } from './locations.ts';
import { migrateToLatest } from './migrations.ts';
import { checkPlacement, PlaceRepository, PlaceRuleError } from './places.ts';
import { PrinterRepository } from './printers.ts';
import {
  createTestDatabase,
  createTestFiles,
  type TestDatabase,
  type TestFiles,
} from './test-db.ts';

const now = new Date('2026-10-26T12:00:00Z');

describe('the places migration', () => {
  let old: TestDatabase;
  let oldFiles: TestFiles;

  beforeAll(async () => {
    old = await createTestDatabase({ migrateTo: '0004-settings' });
    oldFiles = await createTestFiles(old.db);
  });

  afterAll(async () => {
    await old?.drop();
    await oldFiles?.remove();
  });

  it('moves old shelf positions into one rack in the same cells', async () => {
    const insert = (name: string, x: number | null, y: number | null, createdAt: string) =>
      sql`insert into printers (name, adapter, base_url, grid_x, grid_y, created_at)
          values (${name}, 'moonraker', 'http://cat.local', ${x}, ${y}, ${createdAt})`.execute(
        old.db,
      );
    await insert('Luna', 0, 0, '2026-10-01T00:00:00Z');
    await insert('Mittens', 3, 1, '2026-10-02T00:00:00Z');
    await insert('Socks', 2, 2, '2026-10-03T00:00:00Z');
    // Old positions were not unique: the first printer keeps the cell, the second loses its place.
    await insert('Tiger', 2, 2, '2026-10-04T00:00:00Z');
    await insert('Whiskers', null, null, '2026-10-05T00:00:00Z');
    // Past the size limit of a place: it loses its place too.
    await insert('Pounce', 25, 0, '2026-10-06T00:00:00Z');

    const warnings: string[] = [];
    await migrateToLatest(old.db, { warn: (message) => warnings.push(message) });
    expect(warnings).toEqual([
      'Migration 0005-places: printer "Tiger" lost its place: Socks already stands in its old cell (grid_x 2, grid_y 2). Place it again in Edit farm.',
      'Migration 0005-places: printer "Pounce" lost its place: its old cell (grid_x 25, grid_y 0) is past the 20 × 20 limit. Place it again in Edit farm.',
    ]);

    const places = await new PlaceRepository(old.db).list();
    expect(places).toEqual([
      expect.objectContaining({ name: 'Rack', kind: 'rack', rows: 3, columns: 4 }),
    ]);
    const rack = places[0]?.id;
    const printers = await new PrinterRepository(old.db, randomBytes(32), oldFiles.files).list();
    expect(Object.fromEntries(printers.map((p) => [p.name, p.place]))).toEqual({
      Luna: { id: rack, name: 'Rack', row: 0, column: 0 },
      Mittens: { id: rack, name: 'Rack', row: 1, column: 3 },
      Socks: { id: rack, name: 'Rack', row: 2, column: 2 },
      Tiger: null,
      Whiskers: null,
      Pounce: null,
    });
    const columns = await sql<{ column_name: string }>`
      select column_name from information_schema.columns where table_name = 'printers'`.execute(
      old.db,
    );
    expect(columns.rows.map((row) => row.column_name)).not.toContain('grid_x');
  });

  it('creates no place on a farm without positions', async () => {
    const fresh = await createTestDatabase();
    try {
      expect(await new PlaceRepository(fresh.db).list()).toEqual([]);
    } finally {
      await fresh.drop();
    }
  });
});

describe('PlaceRepository', () => {
  let test: TestDatabase;
  let storage: TestFiles;
  let places: PlaceRepository;
  let printers: PrinterRepository;

  beforeAll(async () => {
    test = await createTestDatabase();
    places = new PlaceRepository(test.db);
    storage = await createTestFiles(test.db);
    printers = new PrinterRepository(test.db, randomBytes(32), storage.files);
  });

  afterAll(async () => {
    await test?.drop();
    await storage?.remove();
  });

  const printer = (name: string) => ({
    name,
    adapter: 'moonraker' as const,
    baseUrl: `http://${name.toLowerCase()}.local`,
    apiKey: null,
  });

  it('keeps places in their sort order, new ones last', async () => {
    const table = await places.create({
      name: 'Central table',
      kind: 'table',
      rows: 2,
      columns: 2,
    });
    const floor = await places.create({
      name: 'Floor by the window',
      kind: 'floor',
      rows: 1,
      columns: 1,
    });
    expect(floor.sort).toBeGreaterThan(table.sort);
    await places.update(floor.id, { sort: table.sort - 1 });
    expect((await places.list()).map((place) => place.name)).toEqual([
      'Floor by the window',
      'Central table',
    ]);
  });

  it('puts a place in the default location, or in the one it is given, and moves it', async () => {
    const locations = new LocationRepository(test.db);
    const farm = await locations.default();
    const annex = await locations.create({ name: 'Annex', timeZone: null });
    const shelf = await places.create({ name: 'Cat bed', kind: 'rack', rows: 1, columns: 1 });
    expect(shelf.locationId).toBe(farm.id);
    const post = await places.create({
      name: 'Climbing post',
      kind: 'rack',
      rows: 1,
      columns: 1,
      locationId: annex.id,
    });
    expect(post.locationId).toBe(annex.id);
    const moved = await places.update(post.id, { locationId: farm.id });
    expect(moved?.locationId).toBe(farm.id);
    expect((await places.get(post.id))?.locationId).toBe(farm.id);
  });

  it('refuses a place in an unknown location', async () => {
    const unknown = '00000000-0000-4000-8000-000000000000';
    const refused = places.create({
      name: 'Nowhere',
      kind: 'rack',
      rows: 1,
      columns: 1,
      locationId: unknown,
    });
    await expect(refused).rejects.toMatchObject({ code: 'unknown_location' });
    const shelf = await places.create({ name: 'Cat shelf', kind: 'rack', rows: 1, columns: 1 });
    const moved = places.update(shelf.id, { locationId: unknown });
    await expect(moved).rejects.toThrow(PlaceRuleError);
    await expect(moved).rejects.toMatchObject({ code: 'unknown_location' });
    expect((await places.get(shelf.id))?.locationId).not.toBe(unknown);
  });

  it('puts a printer in a free cell and names the place', async () => {
    const shelf = await places.create({ name: 'Left rack', kind: 'rack', rows: 3, columns: 4 });
    const luna = await printers.create({
      ...printer('Luna'),
      placement: { placeId: shelf.id, row: 1, column: 2 },
    });
    expect(luna.place).toEqual({ id: shelf.id, name: 'Left rack', row: 1, column: 2 });
    await places.update(shelf.id, { name: 'Cat tower' });
    expect((await printers.get(luna.id))?.place?.name).toBe('Cat tower');
  });

  it('refuses an occupied cell, a cell outside the place and an unknown place', async () => {
    const shelf = await places.create({
      name: 'Scratching post',
      kind: 'rack',
      rows: 2,
      columns: 2,
    });
    const mittens = await printers.create({
      ...printer('Mittens'),
      placement: { placeId: shelf.id, row: 0, column: 0 },
    });
    const socks = await printers.create(printer('Socks'));

    const occupied = printers.update(socks.id, {
      placement: { placeId: shelf.id, row: 0, column: 0 },
    });
    await expect(occupied).rejects.toThrow(PlaceRuleError);
    await expect(occupied).rejects.toMatchObject({ code: 'occupied' });
    await expect(occupied).rejects.toThrow(/Mittens/);

    await expect(
      printers.update(socks.id, { placement: { placeId: shelf.id, row: 2, column: 0 } }),
    ).rejects.toMatchObject({ code: 'outside' });
    await expect(
      printers.create({
        ...printer('Tiger'),
        placement: { placeId: '00000000-0000-4000-8000-000000000000', row: 0, column: 0 },
      }),
    ).rejects.toMatchObject({ code: 'unknown_place' });
    expect((await printers.list()).map((p) => p.name)).not.toContain('Tiger');

    // A printer may be saved again in the cell it already holds.
    await printers.update(mittens.id, { placement: { placeId: shelf.id, row: 0, column: 0 } });
    await printers.update(mittens.id, { placement: null });
    expect((await printers.get(mittens.id))?.place).toBeNull();
  });

  it('refuses to shrink a place under its printers but lets it grow', async () => {
    const shelf = await places.create({
      name: 'Cat wand stand',
      kind: 'rack',
      rows: 2,
      columns: 3,
    });
    await printers.create({
      ...printer('Pumpkin'),
      placement: { placeId: shelf.id, row: 1, column: 2 },
    });
    const shrink = places.update(shelf.id, { columns: 2 });
    await expect(shrink).rejects.toMatchObject({ code: 'shrink' });
    await expect(shrink).rejects.toThrow(/Pumpkin/);
    await expect(places.update(shelf.id, { rows: 1 })).rejects.toMatchObject({ code: 'shrink' });
    const grown = await places.update(shelf.id, { rows: 4, columns: 5 });
    expect(grown).toMatchObject({ rows: 4, columns: 5 });
    expect(await places.update('00000000-0000-4000-8000-000000000000', { rows: 2 })).toBeNull();
  });

  it('unplaces the printers of a deleted place', async () => {
    const shelf = await places.create({
      name: 'Laser mouse corner',
      kind: 'floor',
      rows: 1,
      columns: 1,
    });
    const ginger = await printers.create({
      ...printer('Ginger'),
      placement: { placeId: shelf.id, row: 0, column: 0 },
    });
    expect(await places.delete(shelf.id, now)).toBe(true);
    expect(await places.get(shelf.id)).toBeNull();
    expect((await printers.get(ginger.id))?.place).toBeNull();
    expect(await places.delete(shelf.id, now)).toBe(false);
  });

  it('deletes a place while a printer moves inside it, without a deadlock', async () => {
    const post = await places.create({
      name: 'Scratching post',
      kind: 'rack',
      rows: 1,
      columns: 2,
    });
    const pumpkin = await printers.create({
      ...printer('Pickles'),
      placement: { placeId: post.id, row: 0, column: 0 },
    });
    let deleted: Promise<boolean> | undefined;
    // A move locks the place first (checkPlacement), then updates the printer.
    await test.db.transaction().execute(async (trx) => {
      await checkPlacement(trx, pumpkin.id, { placeId: post.id, row: 0, column: 1 });
      deleted = places.delete(post.id, now);
      await untilSomeoneWaitsForALock();
      await trx
        .updateTable('printers')
        .set({ place_row: 0, place_column: 1 })
        .where('id', '=', pumpkin.id)
        .execute();
    });
    expect(await deleted).toBe(true);
    expect((await printers.get(pumpkin.id))?.place).toBeNull();
  });

  async function untilSomeoneWaitsForALock(): Promise<void> {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const { rows } = await sql<{ waiting: number }>`
        select count(*)::int as waiting from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock'`.execute(test.db);
      if ((rows[0]?.waiting ?? 0) > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error('Nobody waited for a lock');
  }
});
