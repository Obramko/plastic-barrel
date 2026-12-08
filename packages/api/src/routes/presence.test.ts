import { builtinRole, type WeeklyStretch } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let admin: string;
let tiger: string;
let socks: string;
let stray: string;
let tigerId: string;
let adminId: string;
let socksId: string;
let nalaId: string;
let farmId: string;
let annexId: string;

const unknown = '00000000-0000-4000-8000-000000000000';
// The clock stands at Monday 2026-10-26T03:00:00Z. Paris is UTC+1 then: 09:00 there is 08:00Z.
const monday: WeeklyStretch[] = [{ day: 1, from: '09:00', to: '17:00' }];

beforeAll(async () => {
  t = await createTestApp();
  // Operators who may not say someone else's presence: the built-in operator holds presence.report.
  await t.accounts.createRole('shift_cats', {
    labels: { en: 'Shift cats' },
    permissions: (builtinRole('operator')?.permissions ?? []).filter(
      (permission) => permission !== 'presence.report',
    ),
  });
  adminId = (await t.createUser('whiskers', 'purr-purr', ['admin'])).id;
  tigerId = (await t.createUser('tiger', 'roar-roar', ['shift_cats'])).id;
  socksId = (await t.createUser('socks', 'meow-meow', ['viewer'])).id;
  nalaId = (await t.createUser('nala', 'purr-purr-purr', ['shift_cats'])).id;
  await t.createUser('stray', 'hiss-hiss', []);
  admin = await t.login('whiskers', 'purr-purr');
  tiger = await t.login('tiger', 'roar-roar');
  socks = await t.login('socks', 'meow-meow');
  stray = await t.login('stray', 'hiss-hiss');
  farmId = (await t.locations.list())[0]?.id ?? '';
  await t.locations.update(farmId, { timeZone: 'Europe/Paris' });
  annexId = (await t.locations.create({ name: 'Cat tree room', timeZone: 'Europe/Paris' })).id;
});

afterAll(async () => {
  await t?.close();
});

const call = (method: 'GET' | 'POST', session: string, url: string, body?: object) =>
  t.app.inject({
    method,
    url,
    cookies: { pb_session: session },
    ...(body === undefined ? {} : { payload: body }),
  });
const get = (session: string, query: string) => call('GET', session, `/api/presence?${query}`);
const post = (session: string, body: object) =>
  call('POST', session, '/api/presence/changes', body);
const dropIn = (minutes: number) =>
  t.app.inject({
    method: 'PUT',
    url: '/api/settings/farm',
    cookies: { pb_session: admin },
    payload: { dropInMin: minutes },
  });
const day = 'from=2026-10-26T00:00:00Z&to=2026-10-27T00:00:00Z';

describe('GET /api/presence', () => {
  it('lists the hours and the people', async () => {
    await t.schedules.setLocationHours(
      farmId,
      [{ day: 1, from: '08:00', to: '20:00' }],
      t.clock.now(),
    );
    await t.schedules.setPersonSchedule(tigerId, farmId, monday, t.clock.now());
    await t.schedules.setPersonSchedule(socksId, farmId, monday, t.clock.now());
    const response = await get(socks, `locationId=${farmId}&${day}`);
    expect(response.statusCode).toBe(200);
    // socks cannot operate printers, so their schedule makes no presence.
    expect(response.json()).toEqual([
      {
        userId: null,
        username: null,
        from: '2026-10-26T07:00:00.000Z',
        to: '2026-10-26T19:00:00.000Z',
        dayEnd: '2026-10-26T19:00:00.000Z',
      },
      {
        userId: tigerId,
        username: 'tiger',
        from: '2026-10-26T08:00:00.000Z',
        to: '2026-10-26T16:00:00.000Z',
        dayEnd: '2026-10-26T16:00:00.000Z',
      },
    ]);
  });

  it("counts people's hours alone on a day where someone may be there", async () => {
    const hours = [{ day: 1 as const, from: '08:00', to: '20:00' }];
    await t.schedules.setLocationHours(annexId, hours, t.clock.now(), [], [1]);
    const nobody = await get(tiger, `locationId=${annexId}&${day}`);
    expect(nobody.json()).toMatchObject([{ userId: null, from: '2026-10-26T07:00:00.000Z' }]);
    await t.schedules.setPersonSchedule(nalaId, annexId, monday, t.clock.now());
    expect((await get(tiger, `locationId=${annexId}&${day}`)).json()).toEqual([
      {
        userId: nalaId,
        username: 'nala',
        from: '2026-10-26T08:00:00.000Z',
        to: '2026-10-26T16:00:00.000Z',
        dayEnd: '2026-10-26T16:00:00.000Z',
      },
    ]);
    await t.schedules.setPersonSchedule(nalaId, annexId, [], t.clock.now());
    await t.schedules.setLocationHours(annexId, [], t.clock.now(), [], []);
  });

  it('shows the next 48 hours without a span, and refuses more than 14 days', async () => {
    const response = await get(tiger, `locationId=${farmId}`);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toHaveLength(2);
    const long = await get(
      tiger,
      `locationId=${farmId}&from=2026-10-26T00:00:00Z&to=2026-11-10T00:00:00Z`,
    );
    expect(long.statusCode).toBe(400);
    expect(long.json().code).toBe('invalid_request');
    expect(
      (await get(tiger, `locationId=${farmId}&from=2026-10-27T00:00:00Z&to=2026-10-26T00:00:00Z`))
        .statusCode,
    ).toBe(400);
    expect((await get(tiger, `locationId=${unknown}`)).json().code).toBe('location_not_found');
    expect((await get(stray, `locationId=${farmId}`)).statusCode).toBe(403);
  });

  it('applies exceptions on the local date of the location', async () => {
    await t.schedules.setException(farmId, {
      userId: tigerId,
      date: '2026-10-26',
      kind: 'off',
      from: null,
      to: null,
    });
    const response = await get(tiger, `locationId=${farmId}&${day}`);
    expect(response.json().map((p: { userId: string | null }) => p.userId)).toEqual([null]);
    const [exception] = await t.schedules.exceptions(farmId, '2026-10-26', '2026-10-26');
    await t.schedules.removeException(exception?.id ?? '');
  });
});

describe('GET /api/presence dayEnd', () => {
  it('gives both halves of a day cut by a break the end of the second', async () => {
    const lunch = [{ days: [1 as const], from: '12:40', to: '13:40' }];
    await t.schedules.setPersonSchedule(tigerId, farmId, monday, t.clock.now(), lunch);
    const response = await get(socks, `locationId=${farmId}&${day}`);
    const tiger = response.json().filter((p: { userId: string | null }) => p.userId === tigerId);
    expect(tiger).toEqual([
      expect.objectContaining({
        to: '2026-10-26T11:40:00.000Z',
        dayEnd: '2026-10-26T16:00:00.000Z',
      }),
      expect.objectContaining({
        from: '2026-10-26T12:40:00.000Z',
        dayEnd: '2026-10-26T16:00:00.000Z',
      }),
    ]);
    // A span that ends before the second half still knows when the day ends.
    const morning = await get(
      socks,
      `locationId=${farmId}&from=2026-10-26T08:00:00Z&to=2026-10-26T09:00:00Z`,
    );
    expect(
      morning.json().find((p: { userId: string | null }) => p.userId === tigerId)?.dayEnd,
    ).toBe('2026-10-26T16:00:00.000Z');
    await t.schedules.setPersonSchedule(tigerId, farmId, monday, t.clock.now(), []);
  });
});

describe('GET /api/presence/breaks', () => {
  it('lists the breaks that cut the stretches, with the person', async () => {
    const lunch = [{ days: [1 as const], from: '12:40', to: '13:40' }];
    await t.schedules.setPersonSchedule(tigerId, farmId, monday, t.clock.now(), lunch);
    const response = await call('GET', socks, `/api/presence/breaks?locationId=${farmId}&${day}`);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual([
      {
        userId: tigerId,
        username: 'tiger',
        from: '2026-10-26T11:40:00.000Z',
        to: '2026-10-26T12:40:00.000Z',
      },
    ]);
    await t.schedules.setPersonSchedule(tigerId, farmId, monday, t.clock.now(), []);
    expect(
      (await call('GET', socks, `/api/presence/breaks?locationId=${farmId}&${day}`)).json(),
    ).toEqual([]);
    expect((await call('GET', stray, `/api/presence/breaks?locationId=${farmId}`)).statusCode).toBe(
      403,
    );
  });
});

describe('POST /api/presence/changes', () => {
  it('lets someone say they stay longer, and shows it', async () => {
    const response = await post(tiger, {
      kind: 'leave_at',
      locationId: farmId,
      at: '2026-10-26T12:00:00Z',
    });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toEqual({ ids: [expect.any(String)] });
    const [stored] = await t.schedules.changes(farmId, new Date('2026-10-26T00:00:00Z'));
    expect(stored).toMatchObject({
      kind: 'leave_at',
      userId: tigerId,
      saidByName: 'tiger',
      saidById: tigerId,
    });
    const [id] = response.json().ids as string[];
    const row = await t.database.db
      .selectFrom('presence_changes')
      .select('via')
      .where('id', '=', id as string)
      .executeTakeFirstOrThrow();
    expect(row.via).toBe('web');
    const shown = await get(tiger, `locationId=${farmId}&${day}`);
    expect(shown.json()[1]).toMatchObject({ userId: tigerId, to: '2026-10-26T12:00:00.000Z' });
  });

  it("another person's change, and the hours', need presence.manage", async () => {
    const change = {
      kind: 'not_coming',
      locationId: farmId,
      from: '2026-10-27T00:00:00Z',
      to: '2026-10-27T12:00:00Z',
    };
    expect((await post(tiger, { ...change, userId: nalaId })).statusCode).toBe(403);
    expect((await post(tiger, { ...change, userId: null })).statusCode).toBe(403);
    expect((await post(socks, change)).statusCode).toBe(403);
    expect((await post(tiger, { ...change, userId: tigerId })).statusCode).toBe(201);
    expect((await post(admin, { ...change, userId: nalaId })).statusCode).toBe(201);
    expect((await post(admin, { ...change, userId: null })).statusCode).toBe(201);
    expect((await post(admin, { ...change, userId: unknown })).json().code).toBe('user_not_found');
    expect((await post(admin, { ...change, locationId: unknown })).json().code).toBe(
      'location_not_found',
    );
  });

  it("the built-in operator says another person's change, never the hours'", async () => {
    await t.createUser('oreo', 'mrow-mrow', ['operator']);
    const oreo = await t.login('oreo', 'mrow-mrow');
    const change = {
      kind: 'not_coming',
      locationId: farmId,
      from: '2026-10-28T00:00:00Z',
      to: '2026-10-28T12:00:00Z',
    };
    expect((await post(oreo, { ...change, userId: null })).statusCode).toBe(403);
    expect((await post(oreo, { ...change, userId: nalaId })).statusCode).toBe(201);
  });

  it('turns a drop-in into a short stretch of the drop-in length', async () => {
    await dropIn(30);
    const response = await post(tiger, {
      kind: 'coming',
      locationId: farmId,
      from: '2026-10-26T18:00:00Z',
      to: '2026-10-26T18:00:00Z',
    });
    expect(response.statusCode).toBe(201);
    const shown = await get(tiger, `locationId=${farmId}&${day}`);
    expect(shown.json().at(-1)).toMatchObject({
      userId: tigerId,
      from: '2026-10-26T18:00:00.000Z',
      to: '2026-10-26T18:30:00.000Z',
    });
    await dropIn(20);
  });

  it('refuses a reversed span', async () => {
    const response = await post(tiger, {
      kind: 'coming',
      locationId: farmId,
      from: '2026-10-26T18:00:00Z',
      to: '2026-10-26T17:00:00Z',
    });
    expect(response.statusCode).toBe(400);
  });

  it('"nobody tomorrow" writes one not_coming per person and one for the hours', async () => {
    await t.schedules.setLocationHours(
      annexId,
      [{ day: 2, from: '08:00', to: '20:00' }],
      t.clock.now(),
    );
    await t.schedules.setPersonSchedule(
      tigerId,
      annexId,
      [{ day: 2, from: '09:00', to: '17:00' }],
      t.clock.now(),
    );
    await t.schedules.setException(annexId, {
      userId: nalaId,
      date: '2026-10-27',
      kind: 'present',
      from: '10:00',
      to: '12:00',
    });
    await t.schedules.addChange(
      {
        kind: 'coming',
        userId: adminId,
        locationId: annexId,
        from: new Date('2026-10-27T13:00:00Z'),
        to: new Date('2026-10-27T14:00:00Z'),
      },
      { id: adminId, name: 'whiskers' },
      new Date(t.clock.now().getTime() - 3_600_000),
    );
    const body = {
      kind: 'not_coming',
      locationId: annexId,
      from: '2026-10-26T23:00:00Z',
      to: '2026-10-27T23:00:00Z',
      nobody: true,
    };
    expect((await post(tiger, body)).statusCode).toBe(403);
    const response = await post(admin, body);
    expect(response.statusCode).toBe(201);
    expect(response.json().ids).toHaveLength(4);
    const written = (await t.schedules.changes(annexId, new Date('2026-10-01T00:00:00Z'))).filter(
      (c) => (response.json().ids as string[]).includes(c.id),
    );
    expect(written.map((c) => c.kind)).toEqual([
      'not_coming',
      'not_coming',
      'not_coming',
      'not_coming',
    ]);
    expect(written.map((c) => c.userId).sort()).toEqual([adminId, nalaId, tigerId, null].sort());
    expect(written.every((c) => c.saidByName === 'whiskers')).toBe(true);
    const shown = await get(
      admin,
      `locationId=${annexId}&from=2026-10-27T00:00:00Z&to=2026-10-28T00:00:00Z`,
    );
    expect(shown.json()).toEqual([]);
  });

  it('refuses "nobody" for a body that names someone', async () => {
    const response = await post(admin, {
      kind: 'not_coming',
      locationId: annexId,
      userId: tigerId,
      from: '2026-10-26T23:00:00Z',
      to: '2026-10-27T23:00:00Z',
      nobody: true,
    });
    expect(response.statusCode).toBe(400);
  });

  it('announces a change on the presenceChanged hook', async () => {
    const seen: unknown[] = [];
    t.hooks.presenceChanged.tapPromise('test', async (event) => {
      seen.push(event);
    });
    await post(tiger, { kind: 'stay_until', locationId: farmId, until: '2026-10-26T20:00:00Z' });
    await call('POST', tiger, '/api/schedules/exceptions', {
      locationId: farmId,
      date: '2026-11-02',
      kind: 'off',
    });
    expect(seen).toEqual([
      {
        locationId: farmId,
        change: {
          kind: 'stay_until',
          userId: tigerId,
          locationId: farmId,
          until: new Date('2026-10-26T20:00:00Z'),
        },
      },
      { locationId: farmId, change: null },
    ]);
  });
});

describe('POST /api/channel-links/{channel}/{address}/presence', () => {
  let extension: string;
  const tigerChat = '6001';
  const groupChat = '-6002';
  const socksChat = '6003';

  async function link(session: string, address: string, chatKind: 'private' | 'group') {
    const code = await call('POST', session, '/api/channel-links/codes', { channel: 'telegram' });
    const redeemed = await t.app.inject({
      method: 'POST',
      url: '/api/channel-links/redeem',
      headers: { authorization: `Bearer ${extension}` },
      payload: { channel: 'telegram', address, code: code.json().code, chatKind },
    });
    expect(redeemed.statusCode).toBe(200);
  }

  const forChat = (address: string, body: object, headers?: Record<string, string>) =>
    t.app.inject({
      method: 'POST',
      url: `/api/channel-links/telegram/${address}/presence`,
      headers: headers ?? { authorization: `Bearer ${extension}` },
      payload: body,
    });

  const change = {
    kind: 'stay_until',
    locationId: '',
    until: '2026-10-26T21:00:00Z',
  };

  beforeAll(async () => {
    const created = await call('POST', admin, '/api/tokens', {
      name: 'telegram',
      permissions: ['channels.link'],
    });
    extension = created.json().token;
    await link(tiger, tigerChat, 'private');
    await link(tiger, groupChat, 'group');
    await link(socks, socksChat, 'private');
    change.locationId = farmId;
  });

  it('announces a change for the linked chat’s user', async () => {
    const response = await forChat(tigerChat, change);
    expect(response.statusCode).toBe(201);
    const [id] = response.json().ids as string[];
    const stored = (await t.schedules.changes(farmId, new Date('2026-10-26T00:00:00Z'))).find(
      (c) => c.id === id,
    );
    expect(stored).toMatchObject({
      kind: 'stay_until',
      userId: tigerId,
      saidByName: 'tiger',
      saidById: tigerId,
    });
    const row = await t.database.db
      .selectFrom('presence_changes')
      .select('via')
      .where('id', '=', id as string)
      .executeTakeFirstOrThrow();
    expect(row.via).toBe('bot');
  });

  it('refuses a group chat, an unknown chat and a user who cannot operate printers', async () => {
    const group = await forChat(groupChat, change);
    expect(group.statusCode).toBe(404);
    expect(group.json().code).toBe('link_not_found');
    expect((await forChat('6999', change)).statusCode).toBe(404);
    const viewer = await forChat(socksChat, change);
    expect(viewer.statusCode).toBe(403);
    expect(viewer.json().code).toBe('missing_permission');
  });

  it('is only for channel extensions', async () => {
    const response = await call(
      'POST',
      tiger,
      `/api/channel-links/telegram/${tigerChat}/presence`,
      {
        ...change,
      },
    );
    expect(response.statusCode).toBe(403);
  });

  it('refuses a body of the wrong shape and an unknown location', async () => {
    expect((await forChat(tigerChat, { ...change, kind: 'leave_at' })).statusCode).toBe(400);
    const gone = await forChat(tigerChat, { ...change, locationId: unknown });
    expect(gone.statusCode).toBe(404);
    expect(gone.json().code).toBe('location_not_found');
  });

  it('ignores a person or "nobody": the change is always the chat’s user’s', async () => {
    const response = await forChat(tigerChat, { ...change, userId: nalaId, nobody: true });
    expect(response.statusCode).toBe(201);
    expect(response.json().ids).toHaveLength(1);
    const stored = (await t.schedules.changes(farmId, new Date('2026-10-26T00:00:00Z'))).find(
      (c) => c.id === response.json().ids[0],
    );
    expect(stored?.userId).toBe(tigerId);
  });
});
