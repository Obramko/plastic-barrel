import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AccountRepository } from './accounts.ts';
import { LocationRepository } from './locations.ts';
import { ScheduleRepository } from './schedules.ts';
import { createTestDatabase, type TestDatabase } from './test-db.ts';

const now = new Date('2026-10-26T12:00:00Z');

let test: TestDatabase;
let schedules: ScheduleRepository;
let accounts: AccountRepository;
let locations: LocationRepository;

beforeAll(async () => {
  test = await createTestDatabase();
  schedules = new ScheduleRepository(test.db);
  accounts = new AccountRepository(test.db, () => []);
  locations = new LocationRepository(test.db);
});

afterAll(async () => {
  await test?.drop();
});

const at = (time: string, day = '26') => new Date(`2026-10-${day}T${time}Z`);

describe('ScheduleRepository', () => {
  it('keeps a weekly schedule per person and location, replacing it when set again', async () => {
    const whiskers = await accounts.createUser('whiskers', 'hash', []);
    const farm = await locations.default();
    const home = await locations.create({ name: 'Home', timeZone: null });
    expect(await schedules.personWeek(whiskers.id, farm.id)).toMatchObject({
      weekly: [],
      breaks: [],
    });
    await schedules.setPersonSchedule(
      whiskers.id,
      farm.id,
      [{ day: 1, from: '09:00', to: '17:00' }],
      at('08:00'),
    );
    await schedules.setPersonSchedule(
      whiskers.id,
      farm.id,
      [
        { day: 2, from: '10:00', to: '18:00' },
        { day: 6, from: '22:00', to: '02:00' },
      ],
      at('09:00'),
    );
    expect((await schedules.personWeek(whiskers.id, farm.id)).weekly).toEqual([
      { day: 2, from: '10:00', to: '18:00' },
      { day: 6, from: '22:00', to: '02:00' },
    ]);
    expect(await schedules.personWeek(whiskers.id, home.id)).toMatchObject({
      weekly: [],
      breaks: [],
    });
  });

  it('keeps the staffed hours of a location', async () => {
    const home = await locations.create({ name: 'Cat cafe', timeZone: null });
    expect(await schedules.locationWeek(home.id)).toEqual({
      weekly: [],
      breaks: [],
      freeHours: [],
    });
    await schedules.setLocationHours(
      home.id,
      [{ day: 3, from: '08:00', to: '20:00' }],
      at('08:00'),
    );
    await schedules.setLocationHours(
      home.id,
      [{ day: 4, from: '08:00', to: '20:00' }],
      at('09:00'),
    );
    expect((await schedules.locationWeek(home.id)).weekly).toEqual([
      { day: 4, from: '08:00', to: '20:00' },
    ]);
  });

  it('keeps the free hours of a week, and keeps them when only the stretches are set', async () => {
    const tiger = await accounts.createUser('tiger-free', 'hash', []);
    const home = await locations.create({ name: 'Feather wand corner', timeZone: null });
    const week = [{ day: 1 as const, from: '08:00', to: '20:00' }];
    const quiet = { days: [1 as const], from: '10:00', to: '16:00' };
    await schedules.setPersonSchedule(tiger.id, home.id, week, at('08:00'), undefined, undefined, [
      quiet,
    ]);
    await schedules.setPersonSchedule(tiger.id, home.id, week, at('09:00'));
    expect(await schedules.personWeek(tiger.id, home.id)).toMatchObject({
      weekly: week,
      breaks: [],
      freeHours: [quiet],
    });
    await schedules.setPersonSchedule(
      tiger.id,
      home.id,
      week,
      at('10:00'),
      undefined,
      undefined,
      [],
    );
    expect((await schedules.personWeek(tiger.id, home.id)).freeHours).toEqual([]);

    await schedules.setLocationHours(home.id, week, at('08:00'), undefined, [quiet]);
    await schedules.setLocationHours(home.id, week, at('09:00'));
    expect((await schedules.locationWeek(home.id)).freeHours).toEqual([quiet]);
  });

  it('keeps the breaks of a week, and keeps them when only the stretches are set', async () => {
    const mittens = await accounts.createUser('mittens-breaks', 'hash', []);
    const home = await locations.create({ name: 'Scratching post', timeZone: null });
    const week = [{ day: 1 as const, from: '09:00', to: '18:00' }];
    const lunch = { days: [1 as const, 2 as const], from: '12:40', to: '13:40' };
    expect(await schedules.personWeek(mittens.id, home.id)).toMatchObject({
      weekly: [],
      breaks: [],
    });
    await schedules.setPersonSchedule(mittens.id, home.id, week, at('08:00'), [lunch]);
    await schedules.setPersonSchedule(mittens.id, home.id, week, at('09:00'));
    expect(await schedules.personWeek(mittens.id, home.id)).toMatchObject({
      weekly: week,
      breaks: [lunch],
    });
    await schedules.setPersonSchedule(mittens.id, home.id, week, at('10:00'), []);
    expect((await schedules.personWeek(mittens.id, home.id)).breaks).toEqual([]);

    expect(await schedules.locationWeek(home.id)).toEqual({
      weekly: [],
      breaks: [],
      freeHours: [],
    });
    await schedules.setLocationHours(home.id, week, at('08:00'), [lunch]);
    await schedules.setLocationHours(home.id, week, at('09:00'));
    expect(await schedules.locationWeek(home.id)).toEqual({
      weekly: week,
      breaks: [lunch],
      freeHours: [],
    });
  });

  it('lists exceptions in a date range and replaces the one of the same person and date', async () => {
    const mittens = await accounts.createUser('mittens', 'hash', []);
    const place = await locations.create({ name: 'Cat tree room', timeZone: null });
    const off = await schedules.setException(place.id, {
      userId: mittens.id,
      date: '2026-10-27',
      kind: 'off',
      from: null,
      to: null,
      avoidRunouts: false,
    });
    await schedules.setException(place.id, {
      userId: null,
      date: '2026-10-28',
      kind: 'off',
      from: null,
      to: null,
      avoidRunouts: true,
    });
    await schedules.setException(place.id, {
      userId: mittens.id,
      date: '2026-11-05',
      kind: 'present',
      from: '10:00',
      to: '14:00',
      avoidRunouts: false,
    });
    expect(await schedules.exceptions(place.id, '2026-10-27', '2026-10-28')).toEqual([
      {
        id: off,
        userId: mittens.id,
        date: '2026-10-27',
        kind: 'off',
        from: null,
        to: null,
        avoidRunouts: false,
        latest: null,
        instead: false,
        setBy: null,
      },
      expect.objectContaining({ userId: null, date: '2026-10-28', avoidRunouts: true }),
    ]);

    const replaced = await schedules.setException(place.id, {
      userId: mittens.id,
      date: '2026-10-27',
      kind: 'present',
      from: '12:00',
      to: '15:00',
      latest: '17:00',
      instead: true,
      avoidRunouts: false,
    });
    expect(replaced).toBe(off);
    const all = await schedules.exceptions(place.id, '2026-10-01', '2026-11-30');
    expect(all).toHaveLength(3);
    expect(all[0]).toEqual(
      expect.objectContaining({ kind: 'present', from: '12:00', to: '15:00' }),
    );

    expect(await schedules.exception(replaced)).toEqual({
      id: replaced,
      locationId: place.id,
      userId: mittens.id,
      date: '2026-10-27',
      kind: 'present',
      from: '12:00',
      to: '15:00',
      avoidRunouts: false,
      latest: '17:00',
      instead: true,
      setBy: null,
    });

    await schedules.removeException(off);
    expect(await schedules.exceptions(place.id, '2026-10-27', '2026-10-27')).toEqual([]);
    expect(await schedules.exception(off)).toBeNull();
  });

  it('refuses two location rows for one date', async () => {
    const place = await locations.create({ name: 'Garage', timeZone: null });
    const row = {
      date: '2026-10-30',
      kind: 'off' as const,
      from: null,
      to: null,
      avoidRunouts: false,
    };
    await test.db
      .insertInto('schedule_exceptions')
      .values({ location_id: place.id, user_id: null, date: row.date, kind: 'off' })
      .execute();
    await expect(
      test.db
        .insertInto('schedule_exceptions')
        .values({ location_id: place.id, user_id: null, date: row.date, kind: 'off' })
        .execute(),
    ).rejects.toThrow();
    // Through the repository the second one replaces the first.
    await schedules.setException(place.id, { ...row, userId: null });
    expect(await schedules.exceptions(place.id, row.date, row.date)).toHaveLength(1);
  });

  it('round-trips every kind of change, oldest first, and prunes old ones', async () => {
    const socks = await accounts.createUser('socks', 'hash', []);
    const place = await locations.create({ name: 'Attic', timeZone: null });
    const base = { locationId: place.id };
    const by = { id: socks.id, name: 'socks' };
    await schedules.addChange(
      { ...base, kind: 'leave_at', userId: socks.id, at: at('18:00') },
      by,
      at('12:05'),
    );
    await schedules.addChange(
      { ...base, kind: 'stay_until', userId: socks.id, until: at('23:00') },
      by,
      at('12:00'),
    );
    await schedules.addChange(
      { ...base, kind: 'not_coming', userId: null, from: at('00:00', '27'), to: at('00:00', '28') },
      by,
      at('12:10'),
    );
    await schedules.addChange(
      { ...base, kind: 'coming', userId: socks.id, from: at('14:00', '28'), to: at('14:00', '28') },
      { id: null, name: 'automation' },
      at('12:20'),
    );
    const stored = await schedules.changes(place.id, at('12:00'));
    expect(stored.map((change) => change.kind)).toEqual([
      'stay_until',
      'leave_at',
      'not_coming',
      'coming',
    ]);
    expect(stored[0]).toEqual({
      id: expect.any(String),
      ...base,
      kind: 'stay_until',
      userId: socks.id,
      until: at('23:00'),
      saidAt: at('12:00'),
      saidById: socks.id,
      saidByName: 'socks',
      via: null,
    });
    expect(stored[2]).toEqual(
      expect.objectContaining({ kind: 'not_coming', userId: null, from: at('00:00', '27') }),
    );
    expect(stored[3]).toEqual(
      expect.objectContaining({ saidById: null, saidByName: 'automation', to: at('14:00', '28') }),
    );
    expect(await schedules.changes(place.id, at('12:10'))).toHaveLength(2);

    expect(await schedules.pruneChanges(at('12:10'))).toBe(2);
    expect(await schedules.changes(place.id, at('00:00'))).toHaveLength(2);
    expect(await schedules.pruneChanges(at('12:10'))).toBe(0);
  });

  it('round-trips free and busy (scheduler spec 17.4)', async () => {
    const pumpkin = await accounts.createUser('marmalade', 'hash', []);
    const place = await locations.create({ name: 'Cellar', timeZone: null });
    const base = { locationId: place.id, userId: pumpkin.id };
    const by = { id: pumpkin.id, name: 'marmalade' };
    await schedules.addChange(
      { ...base, kind: 'free', from: at('09:00'), to: at('14:00') },
      by,
      at('09:00'),
    );
    await schedules.addChange({ ...base, kind: 'busy', at: at('11:00') }, by, at('11:00'));
    const stored = await schedules.changes(place.id, at('00:00'));
    expect(stored).toEqual([
      expect.objectContaining({ ...base, kind: 'free', from: at('09:00'), to: at('14:00') }),
      expect.objectContaining({ ...base, kind: 'busy', at: at('11:00') }),
    ]);
  });

  it('deleting a user deletes their schedule, exceptions and changes', async () => {
    const tiger = await accounts.createUser('tiger', 'hash', []);
    const place = await locations.create({ name: 'Shed', timeZone: null });
    await schedules.setPersonSchedule(
      tiger.id,
      place.id,
      [{ day: 1, from: '09:00', to: '12:00' }],
      at('08:00'),
    );
    await schedules.setException(place.id, {
      userId: tiger.id,
      date: '2026-10-27',
      kind: 'off',
      from: null,
      to: null,
      avoidRunouts: false,
    });
    await schedules.addChange(
      { kind: 'leave_at', userId: tiger.id, locationId: place.id, at: at('18:00') },
      { id: tiger.id, name: 'tiger' },
      at('12:00'),
    );
    await accounts.deleteUser(tiger.id);
    expect(await schedules.personWeek(tiger.id, place.id)).toMatchObject({
      weekly: [],
      breaks: [],
    });
    expect(await schedules.exceptions(place.id, '2026-10-01', '2026-10-31')).toEqual([]);
    expect(await schedules.changes(place.id, at('00:00'))).toEqual([]);
  });

  it('keeps a change for the location when the one who said it is deleted', async () => {
    const ginger = await accounts.createUser('ginger', 'hash', []);
    const place = await locations.create({ name: 'Porch', timeZone: null });
    await schedules.addChange(
      {
        kind: 'not_coming',
        userId: null,
        locationId: place.id,
        from: at('00:00'),
        to: at('23:00'),
      },
      { id: ginger.id, name: 'ginger' },
      at('12:00'),
    );
    await accounts.deleteUser(ginger.id);
    expect(await schedules.changes(place.id, at('00:00'))).toEqual([
      expect.objectContaining({ saidById: null, saidByName: 'ginger' }),
    ]);
  });

  it('keeps who changed a week and set an exception, also after that account is gone', async () => {
    const marble = await accounts.createUser('marble', 'hash', []);
    const boss = await accounts.createUser('boss-cat', 'hash', []);
    const place = await locations.create({ name: 'Cat flap', timeZone: null });
    const week = [{ day: 2 as const, from: '09:00', to: '12:00' }];
    await schedules.setPersonSchedule(marble.id, place.id, week, at('08:00'), [], {
      id: boss.id,
      name: 'boss-cat',
    });
    const id = await schedules.setException(
      place.id,
      {
        userId: marble.id,
        date: '2026-10-27',
        kind: 'off',
        from: null,
        to: null,
        avoidRunouts: false,
      },
      { id: boss.id, name: 'boss-cat' },
    );
    expect(await schedules.personWeek(marble.id, place.id)).toMatchObject({
      changedBy: { userId: boss.id, username: 'boss-cat' },
      changedAt: at('08:00'),
    });
    await accounts.deleteUser(boss.id);
    expect((await schedules.personWeek(marble.id, place.id)).changedBy).toEqual({
      userId: null,
      username: 'boss-cat',
    });
    expect((await schedules.exception(id))?.setBy).toEqual({ userId: null, username: 'boss-cat' });
  });

  it('deleting a location deletes its schedules, hours, exceptions and changes', async () => {
    const nala = await accounts.createUser('nala', 'hash', []);
    const place = await locations.create({ name: 'Balcony', timeZone: null });
    await schedules.setPersonSchedule(
      nala.id,
      place.id,
      [{ day: 1, from: '09:00', to: '12:00' }],
      at('08:00'),
    );
    await schedules.setLocationHours(
      place.id,
      [{ day: 1, from: '09:00', to: '12:00' }],
      at('08:00'),
    );
    await schedules.setException(place.id, {
      userId: null,
      date: '2026-10-27',
      kind: 'off',
      from: null,
      to: null,
      avoidRunouts: false,
    });
    await schedules.addChange(
      { kind: 'leave_at', userId: nala.id, locationId: place.id, at: at('18:00') },
      { id: nala.id, name: 'nala' },
      at('12:00'),
    );
    await locations.remove(place.id, now);
    for (const table of [
      'person_schedules',
      'location_hours',
      'schedule_exceptions',
      'presence_changes',
    ] as const) {
      expect(
        await test.db.selectFrom(table).selectAll().where('location_id', '=', place.id).execute(),
      ).toEqual([]);
    }
  });

  it('peopleAt lists anyone with a schedule, an exception or a change since the date given', async () => {
    const place = await locations.create({ name: 'Cat condo', timeZone: null });
    const [a, b, c, d, e] = await Promise.all(
      ['pumpkin', 'smokey', 'luna', 'oreo', 'felix'].map((name) =>
        accounts.createUser(name, 'hash', []),
      ),
    );
    const ids = [a, b, c, d, e].map((user) => user?.id as string);
    const [withSchedule, withException, withChange, tooOld, withoutAnything] = ids as [
      string,
      string,
      string,
      string,
      string,
    ];
    void withoutAnything;
    await schedules.setPersonSchedule(
      withSchedule,
      place.id,
      [{ day: 1, from: '09:00', to: '12:00' }],
      at('08:00'),
    );
    // A schedule with no stretches is not a schedule.
    await schedules.setPersonSchedule(withoutAnything, place.id, [], at('08:00'));
    await schedules.setException(place.id, {
      userId: withException,
      date: '2026-10-20',
      kind: 'off',
      from: null,
      to: null,
      avoidRunouts: false,
    });
    await schedules.setException(place.id, {
      userId: null,
      date: '2026-10-25',
      kind: 'off',
      from: null,
      to: null,
      avoidRunouts: false,
    });
    await schedules.addChange(
      { kind: 'stay_until', userId: withChange, locationId: place.id, until: at('23:00') },
      { id: withChange, name: 'luna' },
      at('12:00'),
    );
    await schedules.addChange(
      { kind: 'stay_until', userId: tooOld, locationId: place.id, until: at('23:00', '01') },
      { id: tooOld, name: 'oreo' },
      at('12:00', '01'),
    );
    const since = at('00:00', '15');
    expect(await schedules.peopleAt(place.id, since)).toEqual(
      [withSchedule, withException, withChange].sort(),
    );
    // Somewhere else nobody works.
    const other = await locations.create({ name: 'Empty room', timeZone: null });
    expect(await schedules.peopleAt(other.id, since)).toEqual([]);
  });
});
