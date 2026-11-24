import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type PlayerDecisionEntry, PlayerDecisionRepository } from './player-decisions.ts';
import { SchedulerModeChangeRepository } from './scheduler-mode-changes.ts';
import { createTestDatabase, type TestDatabase } from './test-db.ts';

let test: TestDatabase;
let log: PlayerDecisionRepository;

beforeAll(async () => {
  test = await createTestDatabase();
  log = new PlayerDecisionRepository(test.db);
});

afterAll(async () => {
  await test?.drop();
});

const at = (day: number, time: string) =>
  new Date(`2026-11-${String(day).padStart(2, '0')}T${time}:00Z`);

function entry(change: Partial<PlayerDecisionEntry>): Omit<PlayerDecisionEntry, 'id'> {
  return {
    at: at(24, '10:00'),
    scheduler: 'player',
    acted: true,
    printerId: null,
    printerName: 'Whiskers',
    kind: 'start',
    queueId: null,
    rowId: null,
    plateId: null,
    versionId: null,
    sentence:
      'Whiskers takes Wand handles x10 from Day: it ends at 14:00, the only plate that fits.',
    reasons: { rule: 'order' },
    input: { candidates: 1 },
    outcome: 'started',
    outcomeReason: null,
    ...change,
  };
}

describe('PlayerDecisionRepository (rethink spec 12.2)', () => {
  it('keeps decisions and lists them newest first, by printer and before a moment', async () => {
    await log.add(
      entry({ at: at(24, '09:00'), printerName: 'Mittens', kind: 'nothing', outcome: 'none' }),
    );
    await log.add(entry({ at: at(24, '10:00') }));
    await log.add(entry({ at: at(24, '11:00'), outcome: 'dropped', outcomeReason: 'row_closed' }));
    const all = await log.list({ limit: 10 });
    expect(all.map((row) => [row.at, row.printerName, row.outcome])).toEqual([
      [at(24, '11:00'), 'Whiskers', 'dropped'],
      [at(24, '10:00'), 'Whiskers', 'started'],
      [at(24, '09:00'), 'Mittens', 'none'],
    ]);
    expect(all[0]?.outcomeReason).toBe('row_closed');
    expect(all[1]?.reasons).toEqual({ rule: 'order' });
    expect((await log.list({ before: at(24, '11:00'), limit: 1 })).map((row) => row.at)).toEqual([
      at(24, '10:00'),
    ]);
  });

  it('prunes what is older than 30 days', async () => {
    await log.add(entry({ at: at(1, '10:00') }));
    expect(await log.prune(at(2, '00:00'))).toBe(1);
    expect((await log.list({ limit: 100 })).some((row) => row.at < at(2, '00:00'))).toBe(false);
  });

  it('the history of switches takes the simple player', async () => {
    const changes = new SchedulerModeChangeRepository(test.db);
    await changes.record({
      from: 'off',
      to: 'player',
      byId: null,
      by: 'whiskers',
      at: at(24, '09:40'),
    });
    expect((await changes.latest())?.to).toBe('player');
    const described = await sql<{ text: string | null }>`
      select obj_description('player_decisions'::regclass) as text`.execute(test.db);
    expect(described.rows[0]?.text).toContain('30 days');
  });
});
