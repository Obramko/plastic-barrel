import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AccountRepository } from './accounts.ts';
import { QuietHoursRepository } from './quiet-hours.ts';
import { createTestDatabase, type TestDatabase } from './test-db.ts';

let test: TestDatabase;
let quiet: QuietHoursRepository;
let accounts: AccountRepository;

beforeAll(async () => {
  test = await createTestDatabase();
  quiet = new QuietHoursRepository(test.db);
  accounts = new AccountRepository(test.db, () => []);
});

afterAll(async () => {
  await test?.drop();
});

const at = (time: string) => new Date(`2026-11-16T${time}Z`);
const NIGHTS = [
  { day: 1 as const, from: '23:00', to: '07:00' },
  { day: 6 as const, from: '23:00', to: '10:00' },
];

describe('QuietHoursRepository', () => {
  it('reads no quiet hours for a person who set none', async () => {
    const ann = await accounts.createUser('ann', 'hash', []);
    expect(await quiet.get(ann.id)).toMatchObject({ weekly: [], until: null, dangerRings: true });
  });

  it('keeps the week and the switch apart from the one-off stretch', async () => {
    const bob = await accounts.createUser('bob', 'hash', []);
    await quiet.setUntil(bob.id, at('15:00:00'), at('12:00:00'));
    await quiet.setWeek(bob.id, NIGHTS, false, at('12:05:00'));
    expect(await quiet.get(bob.id)).toMatchObject({
      weekly: NIGHTS,
      until: at('15:00:00'),
      dangerRings: false,
    });

    await quiet.setUntil(bob.id, null, at('12:10:00'));
    await quiet.setWeek(bob.id, [], true, at('12:15:00'));
    expect(await quiet.get(bob.id)).toMatchObject({ weekly: [], until: null, dangerRings: true });
  });

  it('reads the quiet hours of several people at once', async () => {
    const mittens = await accounts.createUser('mittens', 'hash', []);
    const socks = await accounts.createUser('socks', 'hash', []);
    await quiet.setWeek(mittens.id, NIGHTS, true, at('12:00:00'));
    const all = await quiet.forUsers([mittens.id, socks.id]);
    expect(all.get(mittens.id)?.weekly).toEqual(NIGHTS);
    expect(all.get(socks.id)).toMatchObject({ weekly: [], until: null, dangerRings: true });
    expect(await quiet.forUsers([])).toEqual(new Map());
  });

  it('forgets the quiet hours of a deleted person', async () => {
    const tiger = await accounts.createUser('tiger', 'hash', []);
    await quiet.setWeek(tiger.id, NIGHTS, true, at('12:00:00'));
    await test.db.deleteFrom('users').where('id', '=', tiger.id).execute();
    const rows = await test.db.selectFrom('quiet_hours').where('user_id', '=', tiger.id).execute();
    expect(rows).toEqual([]);
  });

  it('reads silent modes and no reports for a person who set none', async () => {
    const kit = await accounts.createUser('kit', 'hash', []);
    expect(await quiet.get(kit.id)).toMatchObject({
      modes: { now: 'silent', visit: 'silent', dispatcher: 'silent' },
      reports: { evening: [], morning: [] },
    });
  });

  it('keeps the modes and reports with the week, and leaves them when not given', async () => {
    const puss = await accounts.createUser('puss', 'hash', []);
    const modes = { now: 'as_day', visit: 'report', dispatcher: 'silent' } as const;
    const reports = { evening: [], morning: ['telegram' as const] };
    await quiet.setWeek(puss.id, NIGHTS, true, at('12:00:00'), { modes, reports });
    await quiet.setWeek(puss.id, NIGHTS, false, at('12:05:00'));
    expect(await quiet.get(puss.id)).toMatchObject({ modes, reports, dangerRings: false });
  });

  it('lets a report be taken once', async () => {
    const report = {
      channel: 'telegram',
      address: '-100',
      kind: 'morning',
      dueAt: at('06:00:00'),
    };
    expect(await quiet.claimReport(report, at('06:00:30'))).toBe(true);
    expect(await quiet.claimReport(report, at('06:01:30'))).toBe(false);
    expect(await quiet.claimReport({ ...report, kind: 'evening' }, at('06:01:30'))).toBe(true);
  });
});
