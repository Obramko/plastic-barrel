import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrateTo } from '../migrations.ts';
import { createTestDatabase, type TestDatabase } from '../test-db.ts';

const BEFORE = '0080-merge-stock-lots';
const AFTER = '0081-notification-upload-decided';

let test: TestDatabase;

beforeEach(async () => {
  test = await createTestDatabase();
  await migrateTo(test.db, BEFORE);
});

afterEach(async () => {
  await test.drop();
});

async function upload(state: 'waiting' | 'confirmed' | 'discarded'): Promise<string> {
  const decidedAt = state === 'waiting' ? null : new Date('2026-11-10T08:55:50Z');
  const { rows } = await sql<{ id: string }>`
    insert into plate_uploads
      (original_name, source, sha256, analysis, proposal, reasons, state, decided_at)
    values ('Wand handles x4.gcode', 'api', ${'a'.repeat(64)}, '{}', '{}', '{}', ${state},
      ${decidedAt})
    returning id`.execute(test.db);
  return rows[0]?.id as string;
}

async function notice(uploadId: string): Promise<string> {
  const { rows } = await sql<{ id: string }>`
    insert into notifications (kind, printer_name, upload, created_at)
    values ('upload_waiting', '', ${JSON.stringify({ uploadId })}, '2026-11-10T08:55:33Z')
    returning id`.execute(test.db);
  return rows[0]?.id as string;
}

async function closings(): Promise<Map<string, { at: Date | null; reason: string | null }>> {
  const { rows } = await sql<{ id: string; closed_at: Date | null; closed_reason: string | null }>`
    select id, closed_at, closed_reason from notifications`.execute(test.db);
  return new Map(rows.map((row) => [row.id, { at: row.closed_at, reason: row.closed_reason }]));
}

describe('migration 0081', () => {
  it('closes the waiting notices of uploads decided already, when they were decided', async () => {
    const confirmed = await notice(await upload('confirmed'));
    const discarded = await notice(await upload('discarded'));
    const waiting = await notice(await upload('waiting'));

    await migrateTo(test.db, AFTER);

    const after = await closings();
    const decided = { at: new Date('2026-11-10T08:55:50Z'), reason: 'upload_decided' };
    expect(after.get(confirmed)).toEqual(decided);
    expect(after.get(discarded)).toEqual(decided);
    expect(after.get(waiting)).toEqual({ at: null, reason: null });
  });

  it('opens them again on the way down', async () => {
    const confirmed = await notice(await upload('confirmed'));
    await migrateTo(test.db, AFTER);

    await migrateTo(test.db, BEFORE);

    expect((await closings()).get(confirmed)).toEqual({ at: null, reason: null });
  });
});
