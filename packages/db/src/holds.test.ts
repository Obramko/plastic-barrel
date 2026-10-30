import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AccountRepository } from './accounts.ts';
import { HoldRepository } from './holds.ts';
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
    });
    expect(await holds.open()).toEqual(started);

    const changed = await holds.change(started.id, {
      note: 'film crew',
      endsAt: null,
      setById: null,
      setBy: 'mittens',
    });
    expect(changed).toEqual({
      ...started,
      note: 'film crew',
      endsAt: null,
      setById: null,
      setBy: 'mittens',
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
    });
    await expect(
      holds.start({
        note: 'another',
        setById: null,
        setBy: 'whiskers',
        startedAt: at('13:05:00'),
        endsAt: null,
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

  it('grants clearing.hold to admin', async () => {
    const { rows } = await sql<{
      permissions: string[];
    }>`select permissions from roles where name = 'admin'`.execute(test.db);
    expect(rows[0]?.permissions).toContain('clearing.hold');
  });
});
