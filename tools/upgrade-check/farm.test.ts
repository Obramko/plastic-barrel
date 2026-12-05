import { createHash } from 'node:crypto';
import { migrateToLatest, PlateFileRepository, type StoredFile } from '@plastic-barrel/db';
import {
  createTestDatabase,
  createTestFiles,
  type TestDatabase,
  type TestFiles,
} from '@plastic-barrel/db/testing';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BASELINE_MIGRATION, busyFarm, fixedId, markedCopy, slicedGcode } from './farm.ts';
import { lostRows, tableCounts } from './tables.ts';

const farm = busyFarm();

describe('lostRows', () => {
  it('names a table that lost rows or went, unless a migration says why', () => {
    const before = { printers: 30, print_runs: 8100, queue_shift_people: 6, sessions: 2 };
    const after = { printers: 30, print_runs: 8099, sessions: 3 };
    expect(lostRows(before, after)).toEqual(['print_runs: 8100 -> 8099']);
    expect(lostRows(before, {}, {})).toHaveLength(4);
  });
});

describe('busyFarm', () => {
  it('is the same farm every time', () => {
    expect(busyFarm().sql).toBe(farm.sql);
  });

  it('gives ids as md5(...)::uuid does', () => {
    expect(fixedId('printer', 0)).toMatch(/^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/);
    expect(fixedId('printer', 0)).not.toBe(fixedId('printer', 1));
  });

  it('stores each marked copy as the baseline did: the original with its version marker', () => {
    const original = slicedGcode('Wand handle x2', 1);
    const marked = markedCopy(original, fixedId('version', '0.1'));
    expect(marked.toString()).toContain(
      `action:plastic_barrel_version ${fixedId('version', '0.1')}`,
    );
    expect(marked.length).toBeGreaterThan(original.length);
  });

  it('has the shape of a busy farm', () => {
    expect(farm.printers).toHaveLength(30);
    expect(farm.versions).toHaveLength(40);
    expect(farm.added.print_runs).toBeGreaterThanOrEqual(5000);
    expect(farm.added.notifications).toBeGreaterThanOrEqual(5000);
    expect(farm.added.orders).toBeGreaterThanOrEqual(300);
  });
});

describe('busyFarm on the baseline schema', () => {
  let test: TestDatabase;
  let storage: TestFiles;
  let before: Record<string, number>;

  beforeAll(async () => {
    test = await createTestDatabase({ migrateTo: BASELINE_MIGRATION });
    before = await tableCounts(test.db);
    await sql.raw(farm.sql).execute(test.db);
  });

  afterAll(async () => {
    await storage?.remove();
    await test?.drop();
  });

  it('adds the rows it says it adds', async () => {
    const after = await tableCounts(test.db);
    for (const [table, added] of Object.entries(farm.added)) {
      expect({ table, added: (after[table] ?? 0) - (before[table] ?? 0) }).toEqual({
        table,
        added,
      });
    }
  });

  it('comes through the migrations to the latest one', async () => {
    const seeded = await tableCounts(test.db);
    await migrateToLatest(test.db);
    const migrated = await tableCounts(test.db);
    expect(lostRows(seeded, migrated)).toEqual([]);
    expect(migrated.queue_shift_people).toBeUndefined();
    expect(migrated.print_runs).toBe(seeded.print_runs);
    expect(migrated.notifications).toBe(seeded.notifications);

    for (const queue of farm.queues) {
      const { rows } = await sql<{ conditions: unknown }>`
        select conditions from queues where id = ${queue.id}`.execute(test.db);
      expect({ name: queue.name, conditions: rows[0]?.conditions }).toEqual({
        name: queue.name,
        conditions: queue.conditions,
      });
    }
  });

  it('gives marked copies that the candidate makes from their originals', async () => {
    storage = await createTestFiles(test.db);
    const files = new PlateFileRepository(test.db, storage.files);
    expect(await files.shareMarkedCopies()).toEqual({
      built: farm.versions.length,
      kept: 0,
      failed: 0,
    });
    const version = farm.versions[7];
    if (version === undefined) throw new Error('no version');
    const stored = await storage.files.stat(version.marked.sha256);
    expect(stored?.backend).toBe('built');
    const chunks: Buffer[] = [];
    for await (const chunk of await storage.files.open(stored as StoredFile)) {
      chunks.push(chunk as Buffer);
    }
    expect(createHash('sha256').update(Buffer.concat(chunks)).digest('hex')).toBe(
      version.marked.sha256,
    );
  });
});
