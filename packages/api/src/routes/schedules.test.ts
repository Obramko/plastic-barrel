import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let admin: string;
let tiger: string;
let socks: string;
let stray: string;
let tigerId: string;
let socksId: string;
let farmId: string;

const unknown = '00000000-0000-4000-8000-000000000000';
const weekly = [
  { day: 1, from: '09:00', to: '17:00' },
  { day: 3, from: '14:00', to: '22:00' },
];

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  // Tiger operates printers and sees no one else's week; the operator role has presence.view now.
  await t.accounts.createRole('feeders', {
    labels: { en: 'Feeders' },
    permissions: ['notifications.view', 'printers.operate', 'printers.view'],
  });
  tigerId = (await t.createUser('tiger', 'roar-roar', ['feeders'])).id;
  socksId = (await t.createUser('socks', 'meow-meow', ['viewer'])).id;
  await t.createUser('stray', 'hiss-hiss', []);
  admin = await t.login('whiskers', 'purr-purr');
  tiger = await t.login('tiger', 'roar-roar');
  socks = await t.login('socks', 'meow-meow');
  stray = await t.login('stray', 'hiss-hiss');
  farmId = (await t.locations.list())[0]?.id ?? '';
});

afterAll(async () => {
  await t?.close();
});

const call = (
  method: 'GET' | 'PUT' | 'POST' | 'DELETE',
  session: string,
  url: string,
  body?: object,
) =>
  t.app.inject({
    method,
    url,
    cookies: { pb_session: session },
    ...(body === undefined ? {} : { payload: body }),
  });

describe('person schedules', () => {
  it('round-trips the own schedule of someone who can operate printers', async () => {
    const url = `/api/schedules/me/${farmId}`;
    expect((await call('GET', tiger, url)).json()).toMatchObject({ weekly: [], breaks: [] });
    const put = await call('PUT', tiger, url, { weekly });
    expect(put.statusCode).toBe(200);
    expect(put.json()).toMatchObject({ weekly, breaks: [] });
    expect((await call('GET', tiger, url)).json()).toMatchObject({ weekly, breaks: [] });
    expect((await t.schedules.personWeek(tigerId, farmId)).weekly).toEqual(weekly);
    await call('PUT', tiger, url, { weekly: [] });
    expect((await call('GET', tiger, url)).json()).toMatchObject({ weekly: [], breaks: [] });
  });

  it('refuses the own schedule without printers.operate', async () => {
    const url = `/api/schedules/me/${farmId}`;
    expect((await call('GET', socks, url)).statusCode).toBe(403);
    expect((await call('PUT', socks, url, { weekly })).statusCode).toBe(403);
  });

  it('answers 404 for an unknown location and 400 for a malformed stretch', async () => {
    const missing = await call('PUT', tiger, `/api/schedules/me/${unknown}`, { weekly });
    expect(missing.statusCode).toBe(404);
    expect(missing.json().code).toBe('location_not_found');
    const url = `/api/schedules/me/${farmId}`;
    expect(
      (await call('PUT', tiger, url, { weekly: [{ day: 8, from: '09:00', to: '17:00' }] }))
        .statusCode,
    ).toBe(400);
    expect(
      (await call('PUT', tiger, url, { weekly: [{ day: 1, from: '9am', to: '17:00' }] }))
        .statusCode,
    ).toBe(400);
  });

  it('keeps a flexible end and refuses one that is not after the end (shift-end spec 2)', async () => {
    const url = `/api/schedules/me/${farmId}`;
    const flexible = [
      { day: 5, from: '09:00', to: '18:00', latest: '23:00' },
      { day: 6, from: '20:00', to: '02:00', latest: '04:00' },
    ];
    const put = await call('PUT', tiger, url, { weekly: flexible });
    expect(put.statusCode).toBe(200);
    expect(put.json().weekly).toEqual(flexible);
    for (const latest of ['17:00', '18:00', '09:30']) {
      const wrong = await call('PUT', tiger, url, {
        weekly: [{ day: 5, from: '09:00', to: '18:00', latest }],
      });
      expect(wrong.statusCode, latest).toBe(400);
      expect(wrong.json().code).toBe('latest_end_out_of_order');
    }
    await call('PUT', tiger, url, { weekly: [] });
  });

  it('keeps the breaks of a week, and keeps them when a body leaves them out', async () => {
    const url = `/api/schedules/me/${farmId}`;
    const breaks = [{ days: [1, 3], from: '12:40', to: '13:40' }];
    const put = await call('PUT', tiger, url, { weekly, breaks });
    expect(put.statusCode).toBe(200);
    expect(put.json()).toMatchObject({ weekly, breaks });
    const without = await call('PUT', tiger, url, { weekly });
    expect(without.json()).toMatchObject({ weekly, breaks });
    expect((await call('GET', tiger, url)).json()).toMatchObject({ weekly, breaks });
    await call('PUT', tiger, url, { weekly: [], breaks: [] });
    expect((await call('GET', tiger, url)).json()).toMatchObject({ weekly: [], breaks: [] });
  });

  it('keeps the free hours of a week, and refuses ones that end before they start', async () => {
    const url = `/api/schedules/me/${farmId}`;
    const freeHours = [{ days: [1, 2, 3], from: '10:00', to: '16:00' }];
    const put = await call('PUT', tiger, url, { weekly, freeHours });
    expect(put.statusCode).toBe(200);
    expect(put.json()).toMatchObject({ weekly, freeHours });
    const without = await call('PUT', tiger, url, { weekly });
    expect(without.json()).toMatchObject({ weekly, freeHours });
    const late = await call('PUT', tiger, url, {
      weekly,
      freeHours: [{ days: [1], from: '16:00', to: '10:00' }],
    });
    expect(late.statusCode).toBe(400);
    expect(late.json().code).toBe('free_hours_end_before_start');
    await call('PUT', tiger, url, { weekly: [], freeHours: [] });
    expect((await call('GET', tiger, url)).json()).toMatchObject({ weekly: [], freeHours: [] });
  });

  it('refuses a break that does not end after it starts, or names no day', async () => {
    const url = `/api/schedules/me/${farmId}`;
    const late = await call('PUT', tiger, url, {
      weekly,
      breaks: [{ days: [1], from: '13:40', to: '12:40' }],
    });
    expect(late.statusCode).toBe(400);
    expect(late.json().code).toBe('break_ends_before_start');
    expect(
      (
        await call('PUT', tiger, url, {
          weekly,
          breaks: [{ days: [], from: '12:00', to: '13:00' }],
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await call('PUT', tiger, url, {
          weekly,
          breaks: [{ days: [8], from: '12:00', to: '13:00' }],
        })
      ).statusCode,
    ).toBe(400);
    expect((await call('GET', tiger, url)).json()).toMatchObject({ weekly: [], breaks: [] });
  });

  it("another person's schedule needs presence.manage", async () => {
    const url = `/api/schedules/users/${tigerId}/${farmId}`;
    expect((await call('PUT', tiger, url, { weekly })).statusCode).toBe(403);
    expect((await call('GET', tiger, url)).statusCode).toBe(403);
    expect((await call('PUT', admin, url, { weekly })).statusCode).toBe(200);
    expect((await call('GET', admin, url)).json()).toMatchObject({ weekly, breaks: [] });
    expect((await call('GET', tiger, `/api/schedules/me/${farmId}`)).json()).toMatchObject({
      weekly,
      breaks: [],
    });
    expect(
      (await call('PUT', admin, `/api/schedules/users/${unknown}/${farmId}`, { weekly })).json()
        .code,
    ).toBe('user_not_found');
    await call('PUT', admin, url, { weekly: [] });
  });
});

describe('staffed hours', () => {
  it('need locations.manage', async () => {
    const url = `/api/locations/${farmId}/hours`;
    expect((await call('GET', tiger, url)).statusCode).toBe(403);
    expect((await call('PUT', tiger, url, { weekly })).statusCode).toBe(403);
    expect((await call('GET', stray, url)).statusCode).toBe(403);
    const put = await call('PUT', admin, url, { weekly });
    expect(put.statusCode).toBe(200);
    expect(put.json()).toMatchObject({ weekly, breaks: [] });
    expect((await call('GET', admin, url)).json()).toMatchObject({ weekly, breaks: [] });
    expect(
      (await call('PUT', admin, `/api/locations/${unknown}/hours`, { weekly })).json().code,
    ).toBe('location_not_found');
    const breaks = [{ days: [1], from: '12:00', to: '13:00' }];
    expect((await call('PUT', admin, url, { weekly, breaks })).json()).toMatchObject({
      weekly,
      breaks,
    });
    const freeHours = [{ days: [1, 5], from: '10:00', to: '16:00' }];
    expect((await call('PUT', admin, url, { weekly, freeHours })).json()).toMatchObject({
      weekly,
      breaks,
      freeHours,
    });
    await call('PUT', admin, url, { weekly, freeHours: [] });
    expect((await call('PUT', tiger, url, { weekly, breaks })).statusCode).toBe(403);
    await call('PUT', admin, url, { weekly: [], breaks: [] });
  });
});

describe('schedule exceptions', () => {
  const own = { locationId: '', date: '2026-10-28', kind: 'off' };
  let tigerOff: string;

  it('lets someone who can operate printers set and remove their own', async () => {
    const created = await call('POST', tiger, '/api/schedules/exceptions', {
      ...own,
      locationId: farmId,
    });
    expect(created.statusCode).toBe(201);
    tigerOff = created.json().id;
    expect(created.json()).toEqual({
      id: expect.any(String),
      locationId: farmId,
      userId: tigerId,
      date: '2026-10-28',
      kind: 'off',
      from: null,
      to: null,
      avoidRunouts: false,
      latest: null,
      instead: false,
      setBy: { userId: tigerId, username: 'tiger' },
    });
    const listed = await call(
      'GET',
      tiger,
      `/api/schedules/exceptions?locationId=${farmId}&from=2026-10-01&to=2026-11-30`,
    );
    expect(listed.json()).toEqual([created.json()]);
    expect((await call('DELETE', tiger, `/api/schedules/exceptions/${tigerOff}`)).statusCode).toBe(
      204,
    );
    expect(await t.schedules.exception(tigerOff)).toBeNull();
    expect((await call('DELETE', tiger, `/api/schedules/exceptions/${tigerOff}`)).json().code).toBe(
      'exception_not_found',
    );
  });

  it('needs presence.manage for another person and presence.manage or locations.manage for the hours', async () => {
    const other = { ...own, locationId: farmId, userId: socksId };
    expect((await call('POST', tiger, '/api/schedules/exceptions', other)).statusCode).toBe(403);
    expect(
      (
        await call('POST', tiger, '/api/schedules/exceptions', {
          ...own,
          locationId: farmId,
          userId: null,
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (await call('POST', socks, '/api/schedules/exceptions', { ...own, locationId: farmId }))
        .statusCode,
    ).toBe(403);
    const forSocks = await call('POST', admin, '/api/schedules/exceptions', other);
    expect(forSocks.statusCode).toBe(201);
    const forHours = await call('POST', admin, '/api/schedules/exceptions', {
      ...own,
      locationId: farmId,
      userId: null,
      avoidRunouts: true,
    });
    expect(forHours.json()).toMatchObject({ userId: null, avoidRunouts: true });
    // Someone with only printers.operate cannot remove another's, nor read it.
    expect(
      (await call('DELETE', tiger, `/api/schedules/exceptions/${forSocks.json().id}`)).statusCode,
    ).toBe(403);
    expect(
      (await call('DELETE', tiger, `/api/schedules/exceptions/${forHours.json().id}`)).statusCode,
    ).toBe(403);
    const seen = await call(
      'GET',
      tiger,
      `/api/schedules/exceptions?locationId=${farmId}&from=2026-10-01&to=2026-11-30`,
    );
    expect(seen.json()).toEqual([]);
    const all = await call(
      'GET',
      admin,
      `/api/schedules/exceptions?locationId=${farmId}&from=2026-10-01&to=2026-11-30`,
    );
    expect(all.json()).toHaveLength(2);
    expect(
      (await call('DELETE', admin, `/api/schedules/exceptions/${forSocks.json().id}`)).statusCode,
    ).toBe(204);
    expect(
      (await call('DELETE', admin, `/api/schedules/exceptions/${forHours.json().id}`)).statusCode,
    ).toBe(204);
  });

  it('wants times for an extra stretch and none for a day off', async () => {
    const extra = { locationId: farmId, date: '2026-10-29', kind: 'present' };
    expect((await call('POST', tiger, '/api/schedules/exceptions', extra)).statusCode).toBe(400);
    expect(
      (
        await call('POST', tiger, '/api/schedules/exceptions', {
          ...extra,
          from: '10:00',
          to: '14:00',
        })
      ).statusCode,
    ).toBe(201);
    expect(
      (
        await call('POST', tiger, '/api/schedules/exceptions', {
          ...extra,
          kind: 'off',
          from: '10:00',
          to: '14:00',
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await call('POST', tiger, '/api/schedules/exceptions', {
          ...extra,
          date: '2026-02-30',
          from: '10:00',
          to: '14:00',
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await call('POST', tiger, '/api/schedules/exceptions', {
          ...extra,
          locationId: unknown,
          from: '10:00',
          to: '14:00',
        })
      ).json().code,
    ).toBe('location_not_found');
    // The same day again replaces it.
    await call('POST', tiger, '/api/schedules/exceptions', {
      ...extra,
      from: '12:00',
      to: '16:00',
    });
    const listed = await call(
      'GET',
      tiger,
      `/api/schedules/exceptions?locationId=${farmId}&from=2026-10-29&to=2026-10-29`,
    );
    expect(listed.json()).toEqual([expect.objectContaining({ from: '12:00', to: '16:00' })]);
    await t.schedules.removeException(listed.json()[0].id);
  });
});

describe('the week of a location', () => {
  // 26 October 2026 is a Monday; the test clock stands at 03:00 UTC that day.
  const url = (from = '2026-10-26') => `/api/schedules/week?locationId=${farmId}&from=${from}`;

  it('gives the staffed hours, every person with their week, the exceptions and the presence', async () => {
    await call('PUT', admin, `/api/locations/${farmId}/hours`, {
      weekly: [{ day: 1, from: '08:00', to: '18:00' }],
    });
    await call('PUT', admin, `/api/schedules/users/${tigerId}/${farmId}`, { weekly });
    const off = await call('POST', admin, '/api/schedules/exceptions', {
      locationId: farmId,
      userId: tigerId,
      date: '2026-10-28',
      kind: 'off',
    });
    expect(off.statusCode).toBe(201);
    const later = await call('POST', admin, '/api/schedules/exceptions', {
      locationId: farmId,
      userId: tigerId,
      date: '2026-11-10',
      kind: 'present',
      from: '09:00',
      to: '12:00',
    });
    expect(later.statusCode).toBe(201);
    const week = await call('GET', admin, url());
    expect(week.statusCode).toBe(200);
    const body = week.json();
    expect(body).toMatchObject({
      from: '2026-10-26',
      to: '2026-11-01',
      timeZone: 'UTC',
      hours: [{ day: 1, from: '08:00', to: '18:00' }],
      hoursBreaks: [],
      hoursFree: [],
    });
    expect(body.people).toContainEqual({
      userId: tigerId,
      username: 'tiger',
      weekly,
      breaks: [],
      freeHours: [],
      upcomingExceptions: 2,
      changedBy: { userId: expect.any(String), username: expect.any(String) },
      changedAt: expect.any(String),
    });
    expect(body.exceptions.map((e: { date: string }) => e.date)).toEqual(['2026-10-28']);
    const tigers = body.presence.filter((p: { userId: string | null }) => p.userId === tigerId);
    // Monday 09:00 to 17:00 only: Wednesday is off.
    expect(tigers).toEqual([
      {
        userId: tigerId,
        username: 'tiger',
        from: '2026-10-26T09:00:00.000Z',
        to: '2026-10-26T17:00:00.000Z',
      },
    ]);
    expect(body.presence.some((p: { userId: string | null }) => p.userId === null)).toBe(true);
  });

  it('cuts the weekly breaks out of the presence', async () => {
    await call('PUT', admin, `/api/schedules/users/${tigerId}/${farmId}`, {
      weekly,
      breaks: [{ days: [1], from: '12:40', to: '13:40' }],
    });
    const body = (await call('GET', admin, url())).json();
    expect(body.people).toContainEqual(
      expect.objectContaining({
        userId: tigerId,
        breaks: [{ days: [1], from: '12:40', to: '13:40' }],
      }),
    );
    const tigers = body.presence.filter((p: { userId: string | null }) => p.userId === tigerId);
    expect(tigers.map((p: { from: string; to: string }) => [p.from, p.to])).toEqual([
      ['2026-10-26T09:00:00.000Z', '2026-10-26T12:40:00.000Z'],
      ['2026-10-26T13:40:00.000Z', '2026-10-26T17:00:00.000Z'],
    ]);
    expect(body.breaks).toEqual([
      {
        userId: tigerId,
        username: 'tiger',
        from: '2026-10-26T12:40:00.000Z',
        to: '2026-10-26T13:40:00.000Z',
      },
    ]);
    await call('PUT', admin, `/api/schedules/users/${tigerId}/${farmId}`, {
      weekly,
      breaks: [],
    });
  });

  it('needs presence.manage and a calendar date', async () => {
    expect((await call('GET', tiger, url())).statusCode).toBe(403);
    expect((await call('GET', admin, url('2026-02-30'))).statusCode).toBe(400);
    const missing = await call(
      'GET',
      admin,
      `/api/schedules/week?locationId=${unknown}&from=2026-10-26`,
    );
    expect(missing.statusCode).toBe(404);
  });
});
