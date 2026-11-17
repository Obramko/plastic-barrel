import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AccountRepository } from './accounts.ts';
import { LocationRepository } from './locations.ts';
import { migrateToLatest } from './migrations.ts';
import { OnMyWayRepository } from './on-my-way.ts';
import { createTestDatabase, type TestDatabase } from './test-db.ts';

let test: TestDatabase;
let ways: OnMyWayRepository;
let accounts: AccountRepository;
let farm: string;
let home: string;

beforeAll(async () => {
  test = await createTestDatabase();
  ways = new OnMyWayRepository(test.db);
  accounts = new AccountRepository(test.db, () => []);
  const locations = new LocationRepository(test.db);
  farm = (await locations.default()).id;
  home = (await locations.create({ name: 'Home', timeZone: null })).id;
});

afterAll(async () => {
  await test?.drop();
});

const at = (time: string) => new Date(`2026-10-26T${time}Z`);

describe('OnMyWayRepository', () => {
  it('starts and ends an "on my way", keeping the ended one as history', async () => {
    const whiskers = await accounts.createUser('whiskers', 'hash', []);
    expect(await ways.open()).toEqual([]);
    expect(await ways.lastMissedAt()).toEqual(new Map());
    const started = await ways.start({
      locationId: farm,
      userId: whiskers.id,
      username: 'whiskers',
      since: at('10:00:00'),
      until: at('10:30:00'),
      via: 'bot',
    });
    expect(await ways.open()).toEqual([started]);

    await ways.end(started.id, { endedAt: at('10:20:00'), reason: 'visit', remindsAgain: false });
    await ways.end(started.id, {
      endedAt: at('10:25:00'),
      reason: 'cancelled',
      remindsAgain: true,
    });
    expect(await ways.open()).toEqual([]);
    const rows = await test.db.selectFrom('on_my_way').selectAll().execute();
    expect(rows).toMatchObject([
      { ended_at: at('10:20:00'), end_reason: 'visit', reminds_again: false },
    ]);
    // A visit is no miss.
    expect(await ways.lastMissedAt()).toEqual(new Map());
  });

  it('keeps at most one open per location', async () => {
    const way = {
      locationId: farm,
      userId: null,
      username: 'mittens',
      since: at('11:00:00'),
      until: at('11:30:00'),
      via: null,
    };
    await ways.start(way);
    await expect(ways.start(way)).rejects.toThrow();
    const elsewhere = await ways.start({ ...way, locationId: home, username: 'nala' });
    expect((await ways.open()).map((open) => open.username).sort()).toEqual(['mittens', 'nala']);
    await ways.end(elsewhere.id, { endedAt: at('11:05:00'), reason: 'visit', remindsAgain: false });
  });

  it('tells when an answer last reminded everyone again, per location', async () => {
    const [open] = await ways.open();
    if (open === undefined) throw new Error('expected an open one');
    await ways.end(open.id, { endedAt: at('11:30:00'), reason: 'timed_out', remindsAgain: true });
    const next = await ways.start({
      locationId: farm,
      userId: null,
      username: 'socks',
      since: at('11:40:00'),
      until: at('12:10:00'),
      via: null,
    });
    await ways.end(next.id, { endedAt: at('11:45:00'), reason: 'cancelled', remindsAgain: true });
    const replaced = await ways.start({
      locationId: farm,
      userId: null,
      username: 'socks',
      since: at('11:50:00'),
      until: at('12:20:00'),
      via: null,
    });
    await ways.end(replaced.id, {
      endedAt: at('11:55:00'),
      reason: 'cancelled',
      remindsAgain: false,
    });
    const missedAtHome = await ways.start({
      locationId: home,
      userId: null,
      username: 'pumpkin',
      since: at('11:00:00'),
      until: at('11:10:00'),
      via: null,
    });
    await ways.end(missedAtHome.id, {
      endedAt: at('11:10:00'),
      reason: 'timed_out',
      remindsAgain: true,
    });
    // A cancel that reminded nobody, such as one right after answering, does not count.
    expect(await ways.lastMissedAt()).toEqual(
      new Map([
        [farm, at('11:45:00')],
        [home, at('11:10:00')],
      ]),
    );
  });

  it('keeps the name of a deleted person', async () => {
    const tiger = await accounts.createUser('tiger', 'hash', []);
    await ways.start({
      locationId: farm,
      userId: tiger.id,
      username: 'tiger',
      since: at('13:00:00'),
      until: at('13:30:00'),
      via: null,
    });
    await accounts.deleteUser(tiger.id);
    expect(await ways.open()).toMatchObject([{ userId: null, username: 'tiger' }]);
  });
});

describe('on_my_way constraints', () => {
  const row = (values: {
    ended_at?: Date | null;
    end_reason?: 'visit' | 'cancelled' | null;
    until?: Date;
  }) =>
    test.db
      .insertInto('on_my_way')
      .values({
        location_id: farm,
        user_id: null,
        username: 'luna',
        since: at('14:00:00'),
        until: at('14:30:00'),
        ...values,
      })
      .execute();

  beforeAll(async () => {
    // The checks below must fail on their own constraint, not on the one-open index.
    await test.db
      .updateTable('on_my_way')
      .set({ ended_at: at('13:10:00'), end_reason: 'visit' })
      .where('ended_at', 'is', null)
      .execute();
  });

  it('ends with both a time and a reason, or with neither', async () => {
    await expect(row({ ended_at: at('14:10:00'), end_reason: null })).rejects.toThrow(
      /on_my_way_ended_check/,
    );
    await expect(row({ ended_at: null, end_reason: 'visit' })).rejects.toThrow(
      /on_my_way_ended_check/,
    );
    await row({ ended_at: at('14:10:00'), end_reason: 'cancelled' });
  });

  it('runs out after it began', async () => {
    const ended = { ended_at: at('14:10:00'), end_reason: 'visit' as const };
    await expect(row({ ...ended, until: at('14:00:00') })).rejects.toThrow(/on_my_way_until_check/);
    await expect(row({ ...ended, until: at('13:59:00') })).rejects.toThrow(/on_my_way_until_check/);
  });
});

describe('the on-my-way location migration', () => {
  it('puts an open "on my way" on the default location', async () => {
    const old = await createTestDatabase({ migrateTo: '0031-setting-levels' });
    try {
      await sql`insert into on_my_way (username, since, until)
        values ('whiskers', ${at('10:00:00')}, ${at('10:30:00')})`.execute(old.db);
      await migrateToLatest(old.db);
      const defaultId = (await new LocationRepository(old.db).default()).id;
      expect(await new OnMyWayRepository(old.db).open()).toMatchObject([
        { locationId: defaultId, username: 'whiskers' },
      ]);
    } finally {
      await old.drop();
    }
  });
});
