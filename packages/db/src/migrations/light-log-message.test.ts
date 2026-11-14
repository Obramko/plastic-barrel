import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrateTo, migrateToLatest } from '../migrations.ts';
import { createTestDatabase, type TestDatabase } from '../test-db.ts';

const BEFORE = '0100-shift-end-questions';

const SUBJECTS = [
  'Head on 100 % (lease; held by user 7f3a): failed: whisker_lamp not found on this printer',
  'Head off (idle; held by nobody): done',
  'Rack strip on (lease; held by token 2c9d): failed: litter-box-strip.local is outside the private networks',
  'printer.cfg',
];

let test: TestDatabase;

beforeEach(async () => {
  test = await createTestDatabase();
  await migrateTo(test.db, BEFORE);
  const { rows } = await sql<{ id: string }>`insert into printers (name, adapter, base_url)
    values ('Mittens', 'moonraker', 'http://mittens.local') returning id`.execute(test.db);
  const printerId = rows[0]?.id as string;
  for (const [index, subject] of SUBJECTS.entries()) {
    const condition = index === 3 ? 'config_changed' : 'light_command';
    await sql`insert into printer_log (printer_id, condition, subject, severity, raised_at, cleared_at)
      values (${printerId}, ${condition}, ${subject}, 'info',
        ${`2026-11-03T21:0${index}:00Z`}, ${`2026-11-03T21:0${index}:00Z`})`.execute(test.db);
  }
});

afterEach(async () => {
  await test.drop();
});

async function rows(): Promise<Array<{ subject: string; message: string | null }>> {
  const result = await sql<{ subject: string; message: string | null }>`
    select subject, message from printer_log order by raised_at`.execute(test.db);
  return result.rows;
}

describe('migration 0101', () => {
  it('moves the device message of a failed light command out of the subject', async () => {
    await migrateToLatest(test.db);
    const [first, , third] = await rows();
    expect(first).toEqual({
      subject: 'Head on 100 % (lease; held by user 7f3a): failed',
      message: 'whisker_lamp not found on this printer',
    });
    expect(third).toEqual({
      subject: 'Rack strip on (lease; held by token 2c9d): failed',
      message: 'litter-box-strip.local is outside the private networks',
    });
  });

  it('leaves a light command that succeeded and other entries alone', async () => {
    await migrateToLatest(test.db);
    const all = await rows();
    expect(all[1]).toEqual({ subject: SUBJECTS[1], message: null });
    expect(all[3]).toEqual({ subject: SUBJECTS[3], message: null });
  });

  it('down puts the message back into the subject', async () => {
    await migrateToLatest(test.db);
    await migrateTo(test.db, BEFORE);
    expect(await rows()).toEqual(SUBJECTS.map((subject) => ({ subject, message: null })));
  });
});
