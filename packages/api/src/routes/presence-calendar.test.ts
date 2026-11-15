import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

// The farm's first location is the cat tower, in UTC; the attic is in Paris, where summer time ends
// on Sunday 25 October 2026. 26 October 2026 is a Monday; the test clock stands at 03:00 UTC.
// Murka works the tower Monday to Friday 09:00-18:00 with lunch 13:00-14:00; Barsik Monday,
// Wednesday and Friday 14:00-20:00, maybe until 22:00; Pushok Saturday night 22:00-02:00; Ryzhyk
// the attic at the weekend 09:00-18:00.
let t: TestApp;
let admin: string;
let towerId: string;
let atticId: string;
let adminId: string;
let murkaId: string;
let barsikId: string;
let pushokId: string;
let ryzhykId: string;
let murkaOff: string;
let barsikExtra: string;
let towerClosed: string;

const get = (session: string, query: string) =>
  t.app.inject({
    method: 'GET',
    url: `/api/presence/calendar?${query}`,
    cookies: { pb_session: session },
  });

beforeAll(async () => {
  t = await createTestApp();
  adminId = (await t.createUser('whiskers', 'purr-purr', ['admin'])).id;
  murkaId = (await t.createUser('murka', 'mew-mew-mew', ['operator'])).id;
  barsikId = (await t.createUser('barsik', 'mew-mew-mew', ['operator'])).id;
  pushokId = (await t.createUser('pushok', 'mew-mew-mew', ['operator'])).id;
  ryzhykId = (await t.createUser('ryzhyk', 'mew-mew-mew', ['operator'])).id;
  admin = await t.login('whiskers', 'purr-purr');
  towerId = (await t.locations.list())[0]?.id ?? '';
  atticId = (await t.locations.create({ name: 'Attic', timeZone: 'Europe/Paris' })).id;
  const now = t.clock.now();
  const weekdays = [1, 2, 3, 4, 5] as const;
  await t.schedules.setLocationHours(
    towerId,
    weekdays.map((day) => ({ day, from: '09:00', to: '18:00' })),
    now,
  );
  await t.schedules.setPersonSchedule(
    murkaId,
    towerId,
    weekdays.map((day) => ({ day, from: '09:00', to: '18:00' })),
    now,
    [{ days: [...weekdays], from: '13:00', to: '14:00' }],
  );
  await t.schedules.setPersonSchedule(
    barsikId,
    towerId,
    ([1, 3, 5] as const).map((day) => ({ day, from: '14:00', to: '20:00', latest: '22:00' })),
    now,
  );
  await t.schedules.setPersonSchedule(
    pushokId,
    towerId,
    [{ day: 6, from: '22:00', to: '02:00' }],
    now,
  );
  await t.schedules.setPersonSchedule(
    ryzhykId,
    atticId,
    ([6, 7] as const).map((day) => ({ day, from: '09:00', to: '18:00' })),
    now,
  );
  const by = { id: adminId, name: 'whiskers' };
  const exception = (userId: string | null, date: string, kind: 'off' | 'present') => ({
    userId,
    date,
    kind,
    from: kind === 'present' ? '10:00' : null,
    to: kind === 'present' ? '12:00' : null,
    avoidRunouts: false,
  });
  murkaOff = await t.schedules.setException(towerId, exception(murkaId, '2026-10-30', 'off'), by);
  towerClosed = await t.schedules.setException(towerId, exception(null, '2026-10-30', 'off'), by);
  barsikExtra = await t.schedules.setException(
    towerId,
    exception(barsikId, '2026-10-27', 'present'),
    by,
  );
  await t.schedules.addChange(
    {
      kind: 'not_coming',
      userId: barsikId,
      locationId: towerId,
      from: new Date('2026-10-28T00:00:00Z'),
      to: new Date('2026-10-29T00:00:00Z'),
    },
    { id: barsikId, name: 'barsik' },
    new Date('2026-10-26T02:00:00Z'),
  );
  await t.schedules.addChange(
    {
      kind: 'stay_until',
      userId: barsikId,
      locationId: towerId,
      until: new Date('2026-10-26T21:00:00Z'),
    },
    { id: barsikId, name: 'barsik' },
    new Date('2026-10-26T19:00:00Z'),
  );
  await t.schedules.addChange(
    {
      kind: 'coming',
      userId: pushokId,
      locationId: towerId,
      from: new Date('2026-10-29T10:00:00Z'),
      to: new Date('2026-10-29T12:00:00Z'),
    },
    { id: pushokId, name: 'pushok' },
    new Date('2026-10-26T02:30:00Z'),
  );
});

afterAll(async () => {
  await t?.close();
});

type Body = {
  from: string;
  to: string;
  operators: Array<{ userId: string; username: string }>;
  locations: Array<{
    locationId: string;
    name: string;
    timeZone: string;
    people: Array<{ userId: string; username: string; weekly: unknown[]; breaks: unknown[] }>;
    days: Array<{
      date: string;
      staffed: Array<{ from: string; to: string }>;
      closed: boolean;
      exceptionId: string | null;
      people: Array<{
        userId: string;
        stretches: Array<{ from: string; to: string; latestEnd?: string }>;
        breaks: Array<{ from: string; to: string }>;
        away: { kind: string; by: unknown; at: string | null } | null;
        exceptionId: string | null;
        changes: Array<Record<string, unknown>>;
      }>;
    }>;
  }>;
};

describe('the presence calendar', () => {
  let body: Body;
  const tower = () => body.locations.find((l) => l.locationId === towerId);
  const attic = () => body.locations.find((l) => l.locationId === atticId);
  const day = (location: Body['locations'][number] | undefined, date: string) =>
    location?.days.find((d) => d.date === date);
  const person = (location: Body['locations'][number] | undefined, date: string, id: string) =>
    day(location, date)?.people.find((p) => p.userId === id);

  beforeAll(async () => {
    const response = await get(admin, 'from=2026-10-19&to=2026-11-01');
    expect(response.statusCode).toBe(200);
    body = response.json();
  });

  it('gives every date of every location, with the people who work there', () => {
    expect(body.from).toBe('2026-10-19');
    expect(body.to).toBe('2026-11-01');
    expect(body.locations.map((l) => l.locationId)).toEqual([towerId, atticId]);
    expect(attic()?.timeZone).toBe('Europe/Paris');
    expect(attic()?.name).toBe('Attic');
    for (const location of body.locations) {
      expect(location.days).toHaveLength(14);
      expect(location.days[0]?.date).toBe('2026-10-19');
      expect(location.days[13]?.date).toBe('2026-11-01');
    }
    expect(tower()?.people.map((p) => p.username)).toEqual(['barsik', 'murka', 'pushok']);
    expect(attic()?.people.map((p) => p.username)).toEqual(['ryzhyk']);
    expect(body.operators.map((p) => p.username)).toEqual([
      'barsik',
      'murka',
      'pushok',
      'ryzhyk',
      'whiskers',
    ]);
  });

  it('gives the staffed hours of a day and the stretches with their breaks', () => {
    expect(day(tower(), '2026-10-26')).toMatchObject({
      staffed: [{ from: '2026-10-26T09:00:00.000Z', to: '2026-10-26T18:00:00.000Z' }],
      closed: false,
      exceptionId: null,
    });
    expect(person(tower(), '2026-10-26', murkaId)).toEqual({
      userId: murkaId,
      stretches: [
        { from: '2026-10-26T09:00:00.000Z', to: '2026-10-26T13:00:00.000Z' },
        { from: '2026-10-26T14:00:00.000Z', to: '2026-10-26T18:00:00.000Z' },
      ],
      breaks: [{ from: '2026-10-26T13:00:00.000Z', to: '2026-10-26T14:00:00.000Z' }],
      away: null,
      exceptionId: null,
      changes: [],
    });
  });

  it('gives a flexible end until a change closes it, and names the change on its date', () => {
    expect(person(tower(), '2026-10-30', barsikId)?.stretches).toEqual([
      {
        from: '2026-10-30T14:00:00.000Z',
        to: '2026-10-30T20:00:00.000Z',
        latestEnd: '2026-10-30T22:00:00.000Z',
      },
    ]);
    const monday = person(tower(), '2026-10-26', barsikId);
    expect(monday?.stretches).toEqual([
      { from: '2026-10-26T14:00:00.000Z', to: '2026-10-26T21:00:00.000Z' },
    ]);
    expect(monday?.changes).toEqual([
      {
        kind: 'stay_until',
        at: '2026-10-26T21:00:00.000Z',
        saidBy: { userId: barsikId, username: 'barsik' },
        saidAt: '2026-10-26T19:00:00.000Z',
      },
    ]);
  });

  it('shows a present exception and a coming change as stretches', () => {
    expect(person(tower(), '2026-10-27', barsikId)).toMatchObject({
      stretches: [{ from: '2026-10-27T10:00:00.000Z', to: '2026-10-27T12:00:00.000Z' }],
      away: null,
      exceptionId: barsikExtra,
    });
    expect(person(tower(), '2026-10-29', pushokId)).toMatchObject({
      stretches: [{ from: '2026-10-29T10:00:00.000Z', to: '2026-10-29T12:00:00.000Z' }],
      away: null,
      exceptionId: null,
    });
  });

  it('says why someone with hours that day is away', () => {
    expect(person(tower(), '2026-10-30', murkaId)).toMatchObject({
      stretches: [],
      breaks: [],
      away: { kind: 'day_off', by: { userId: adminId, username: 'whiskers' }, at: null },
      exceptionId: murkaOff,
    });
    expect(person(tower(), '2026-10-28', barsikId)).toMatchObject({
      stretches: [],
      away: {
        kind: 'not_coming',
        by: { userId: barsikId, username: 'barsik' },
        at: '2026-10-26T02:00:00.000Z',
      },
      exceptionId: null,
    });
  });

  it('leaves out people without hours that day', () => {
    expect(person(tower(), '2026-10-26', pushokId)).toBeUndefined();
    expect(person(tower(), '2026-10-28', pushokId)).toBeUndefined();
  });

  it('marks a day the staffed hours are off as closed', () => {
    expect(day(tower(), '2026-10-30')).toMatchObject({
      staffed: [],
      closed: true,
      exceptionId: towerClosed,
    });
  });

  it('puts a stretch past midnight on both dates', () => {
    expect(person(tower(), '2026-10-31', pushokId)?.stretches).toEqual([
      { from: '2026-10-31T22:00:00.000Z', to: '2026-11-01T00:00:00.000Z' },
    ]);
    expect(person(tower(), '2026-11-01', pushokId)?.stretches).toEqual([
      { from: '2026-11-01T00:00:00.000Z', to: '2026-11-01T02:00:00.000Z' },
    ]);
  });

  it('keeps local hours across a change of summer time, in each location’s zone', () => {
    expect(person(attic(), '2026-10-24', ryzhykId)?.stretches).toEqual([
      { from: '2026-10-24T07:00:00.000Z', to: '2026-10-24T16:00:00.000Z' },
    ]);
    expect(person(attic(), '2026-10-25', ryzhykId)?.stretches).toEqual([
      { from: '2026-10-25T08:00:00.000Z', to: '2026-10-25T17:00:00.000Z' },
    ]);
    expect(person(tower(), '2026-10-25', ryzhykId)).toBeUndefined();
  });

  it('takes at most 42 days, in order, of real dates', async () => {
    expect((await get(admin, 'from=2026-10-19&to=2026-11-29')).statusCode).toBe(200);
    expect((await get(admin, 'from=2026-10-19&to=2026-11-30')).statusCode).toBe(400);
    expect((await get(admin, 'from=2026-10-19&to=2026-10-18')).statusCode).toBe(400);
    expect((await get(admin, 'from=2026-02-30&to=2026-03-01')).statusCode).toBe(400);
  });

  it('needs presence.view', async () => {
    await t.accounts.createRole('watchers', {
      labels: { en: 'Watchers' },
      permissions: ['printers.view'],
    });
    await t.createUser('tom', 'mrrp-mrrp', ['watchers']);
    const tom = await t.login('tom', 'mrrp-mrrp');
    expect((await get(tom, 'from=2026-10-19&to=2026-11-01')).statusCode).toBe(403);
  });
});

describe('other hours on a date (presence calendar spec 9.4)', () => {
  const post = (body: object) =>
    t.app.inject({
      method: 'POST',
      url: '/api/schedules/exceptions',
      cookies: { pb_session: admin },
      payload: body,
    });

  it('take the place of the week that date, with a flexible end', async () => {
    const created = await post({
      locationId: towerId,
      userId: barsikId,
      date: '2026-11-02',
      kind: 'present',
      from: '10:00',
      to: '12:00',
      latest: '13:30',
      instead: true,
    });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ latest: '13:30', instead: true });
    const body: Body = (await get(admin, 'from=2026-11-02&to=2026-11-02')).json();
    const barsik = body.locations[0]?.days[0]?.people.find((p) => p.userId === barsikId);
    expect(barsik).toMatchObject({
      stretches: [
        {
          from: '2026-11-02T10:00:00.000Z',
          to: '2026-11-02T12:00:00.000Z',
          latestEnd: '2026-11-02T13:30:00.000Z',
        },
      ],
      exceptionId: created.json().id,
    });
  });

  it('refuse a flexible end before the end, and extras on a day off', async () => {
    const base = { locationId: towerId, userId: barsikId, date: '2026-11-04' };
    expect(
      (await post({ ...base, kind: 'present', from: '10:00', to: '12:00', latest: '11:00' }))
        .statusCode,
    ).toBe(400);
    expect((await post({ ...base, kind: 'off', latest: '11:00' })).statusCode).toBe(400);
    expect((await post({ ...base, kind: 'off', instead: true })).statusCode).toBe(400);
  });
});
