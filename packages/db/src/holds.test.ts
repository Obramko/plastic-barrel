import type { Announcement } from '@plastic-barrel/core';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AccountRepository } from './accounts.ts';
import { HoldRepository } from './holds.ts';
import { migrateTo } from './migrations.ts';
import { createTestDatabase, type TestDatabase } from './test-db.ts';

let test: TestDatabase;
let holds: HoldRepository;
let accounts: AccountRepository;

beforeAll(async () => {
  test = await createTestDatabase();
  holds = new HoldRepository(test.db);
  accounts = new AccountRepository(test.db, () => []);
});

afterAll(async () => {
  await test?.drop();
});

const at = (time: string) => new Date(`2026-10-26T${time}Z`);
const NOBODY: Announcement = { recipients: 'nobody', groupChats: false };
const picked: Announcement = { recipients: { userIds: [crypto.randomUUID()] }, groupChats: false };

describe('HoldRepository', () => {
  it('starts, changes and ends a hold, keeping the ended one as history', async () => {
    const whiskers = await accounts.createUser('whiskers', 'hash', []);
    expect(await holds.open()).toBeNull();
    const started = await holds.start({
      note: 'visitors on site',
      setById: whiskers.id,
      setBy: 'whiskers',
      startedAt: at('10:00:00'),
      endsAt: at('17:00:00'),
      announce: picked,
    });
    expect(await holds.open()).toEqual(started);

    const changed = await holds.change(started.id, {
      note: 'film crew',
      endsAt: null,
      setById: null,
      setBy: 'mittens',
      announce: { recipients: 'admins', groupChats: true },
    });
    expect(started.announce).toEqual(picked);
    expect(changed).toEqual({
      ...started,
      note: 'film crew',
      endsAt: null,
      setById: null,
      setBy: 'mittens',
      announce: { recipients: 'admins', groupChats: true },
    });

    await holds.end(started.id, { endedAt: at('12:00:00'), endedBy: 'mittens' });
    expect(await holds.open()).toBeNull();
    const rows = await test.db.selectFrom('clearing_holds').selectAll().execute();
    expect(rows).toMatchObject([{ ended_at: at('12:00:00'), ended_by_name: 'mittens' }]);
  });

  it('keeps at most one open hold', async () => {
    await holds.start({
      note: 'visitors on site',
      setById: null,
      setBy: 'whiskers',
      startedAt: at('13:00:00'),
      endsAt: null,
      announce: NOBODY,
    });
    await expect(
      holds.start({
        note: 'another',
        setById: null,
        setBy: 'whiskers',
        startedAt: at('13:05:00'),
        endsAt: null,
        announce: NOBODY,
      }),
    ).rejects.toThrow();
  });

  it('keeps the name of a deleted person who set the hold', async () => {
    const tiger = await accounts.createUser('tiger', 'hash', []);
    const open = await holds.open();
    if (open === null) throw new Error('expected an open hold');
    await holds.change(open.id, { ...open, setById: tiger.id, setBy: 'tiger' });
    await accounts.deleteUser(tiger.id);
    expect(await holds.open()).toMatchObject({ setById: null, setBy: 'tiger' });
  });

  it('tells nobody for a hold stored without a choice', async () => {
    await sql`delete from clearing_holds`.execute(test.db);
    await sql`insert into clearing_holds (note, set_by_name, started_at)
      values ('visitors on site', 'whiskers', ${at('14:00:00')})`.execute(test.db);
    expect(await holds.open()).toMatchObject({ announce: NOBODY });
  });

  it('grants clearing.hold to admin', async () => {
    const { rows } = await sql<{
      permissions: string[];
    }>`select permissions from roles where name = 'admin'`.execute(test.db);
    expect(rows[0]?.permissions).toContain('clearing.hold');
  });
});

describe('upgrading holds to an announcement', () => {
  it('keeps telling everyone about a hold open during the upgrade, as before it', async () => {
    const old = await createTestDatabase({ migrateTo: '0037-manual-filament' });
    try {
      await sql`insert into clearing_holds (note, set_by_name, started_at, ended_at)
        values ('cat show', 'whiskers', '2026-10-30T18:00:00Z', null),
               ('vet visit', 'whiskers', '2026-10-29T08:00:00Z', '2026-10-29T12:00:00Z')`.execute(
        old.db,
      );
      await migrateTo(old.db, '0038-hold-announce');
      const rows = await sql<{ note: string; announce: unknown }>`
        select note, announce from clearing_holds order by note`.execute(old.db);
      expect(rows.rows).toEqual([
        { note: 'cat show', announce: { recipients: 'location', groupChats: true } },
        { note: 'vet visit', announce: { recipients: 'nobody', groupChats: false } },
      ]);
    } finally {
      await old.drop();
    }
  });
});
