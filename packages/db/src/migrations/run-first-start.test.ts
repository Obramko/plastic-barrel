import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrateTo, migrateToLatest } from '../migrations.ts';
import { createTestDatabase, type TestDatabase } from '../test-db.ts';

const BEFORE = '0142-quiet-modes-reports';

/** Runs of Whiskers, by name, as their states were written before the fix. */
const RUNS: Record<string, Record<string, string>> = {
  resumed: {
    starting: '2026-12-01T15:28:00.000Z',
    paused: '2026-12-01T16:27:00.000Z',
    printing: '2026-12-01T16:48:00.000Z',
    ended: '2026-12-01T18:00:00.000Z',
  },
  external: { paused: '2026-12-01T10:00:00.000Z', printing: '2026-12-01T10:20:00.000Z' },
  straight: { starting: '2026-12-01T08:00:00.000Z', printing: '2026-12-01T08:05:00.000Z' },
  pausedNow: {
    starting: '2026-12-01T19:00:00.000Z',
    printing: '2026-12-01T19:05:00.000Z',
    paused: '2026-12-01T19:30:00.000Z',
  },
};

let test: TestDatabase;

beforeEach(async () => {
  test = await createTestDatabase();
  await migrateTo(test.db, BEFORE);
  const { rows } = await sql<{ id: string }>`insert into printers (name, adapter, base_url)
    values ('Whiskers', 'moonraker', 'http://whiskers.local') returning id`.execute(test.db);
  const printerId = rows[0]?.id as string;
  for (const [name, reached] of Object.entries(RUNS)) {
    await sql`insert into print_runs (printer_id, printer_name, source, path, state, reached_at, created_at, yields)
      values (${printerId}, 'Whiskers', 'printer', ${`${name}.gcode`}, 'ended',
        ${JSON.stringify(reached)}::jsonb, '2026-12-01T07:00:00Z', '{}'::jsonb)`.execute(test.db);
  }
});

afterEach(async () => {
  await test.drop();
});

async function printing(): Promise<Record<string, string | null>> {
  const result = await sql<{ path: string; printing: string | null }>`
    select path, reached_at->>'printing' as printing from print_runs`.execute(test.db);
  return Object.fromEntries(
    result.rows.map((row) => [row.path.replace('.gcode', ''), row.printing]),
  );
}

describe('migration 0143', () => {
  it('a run resumed before the fix starts when it was sent, or when it was made', async () => {
    await migrateToLatest(test.db);
    expect(await printing()).toEqual({
      resumed: '2026-12-01T15:28:00.000Z',
      external: '2026-12-01T07:00:00.000Z',
      straight: '2026-12-01T08:05:00.000Z',
      pausedNow: '2026-12-01T19:05:00.000Z',
    });
  });
});
