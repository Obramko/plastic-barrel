import { builtinRole } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

// Whiskers is an admin. Tabby holds presence.report only (says on the spot what someone does),
// Ginger presence.manage only (plans people's weeks). Mittens and Socks operate printers.
let t: TestApp;
let whiskers: string;
let tabby: string;
let ginger: string;
let mittens: string;
let whiskersId: string;
let tabbyId: string;
let mittensId: string;
let socksId: string;
let farmId: string;

const day = 'from=2026-10-26T00:00:00Z&to=2026-10-27T00:00:00Z';

beforeAll(async () => {
  t = await createTestApp();
  // Operators who may not say someone else's presence: the built-in operator holds presence.report.
  await t.accounts.createRole('shift_cats', {
    labels: { en: 'Shift cats' },
    permissions: (builtinRole('operator')?.permissions ?? []).filter(
      (permission) => permission !== 'presence.report',
    ),
  });
  await t.accounts.createRole('reporters', {
    labels: { en: 'Reporters' },
    permissions: ['printers.view', 'printers.operate', 'presence.report'],
  });
  await t.accounts.createRole('planners', {
    labels: { en: 'Planners' },
    permissions: ['printers.view', 'presence.manage'],
  });
  whiskersId = (await t.createUser('whiskers', 'purr-purr', ['admin'])).id;
  tabbyId = (await t.createUser('tabby', 'purr-purr-purr', ['reporters'])).id;
  await t.createUser('ginger', 'mrrp-mrrp', ['planners']);
  mittensId = (await t.createUser('mittens', 'mew-mew-mew', ['shift_cats'])).id;
  socksId = (await t.createUser('socks', 'meow-meow', ['shift_cats'])).id;
  whiskers = await t.login('whiskers', 'purr-purr');
  tabby = await t.login('tabby', 'purr-purr-purr');
  ginger = await t.login('ginger', 'mrrp-mrrp');
  mittens = await t.login('mittens', 'mew-mew-mew');
  farmId = (await t.locations.list())[0]?.id ?? '';
  await t.schedules.setPersonSchedule(
    mittensId,
    farmId,
    [{ day: 1, from: '00:00', to: '20:00' }],
    t.clock.now(),
  );
});

afterAll(async () => {
  await t?.close();
});

const call = (
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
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

describe('saying someone else’s presence', () => {
  it('needs presence.report; planning weeks with presence.manage is not enough', async () => {
    const leave = {
      kind: 'leave_at',
      locationId: farmId,
      userId: mittensId,
      at: '2026-10-26T12:00:00Z',
    };
    expect((await call('POST', ginger, '/api/presence/changes', leave)).statusCode).toBe(403);
    expect(
      (await call('POST', mittens, '/api/presence/changes', { ...leave, userId: socksId }))
        .statusCode,
    ).toBe(403);
    expect((await call('POST', tabby, '/api/presence/changes', leave)).statusCode).toBe(201);
    // "Nobody tomorrow" and the staffed hours stay with the people who plan.
    const off = {
      kind: 'not_coming',
      locationId: farmId,
      from: '2026-10-27T00:00:00Z',
      to: '2026-10-28T00:00:00Z',
    };
    expect(
      (await call('POST', tabby, '/api/presence/changes', { ...off, nobody: true })).statusCode,
    ).toBe(403);
    expect(
      (await call('POST', tabby, '/api/presence/changes', { ...off, userId: null })).statusCode,
    ).toBe(403);
  });

  it('records who said it, apart from whose presence it is, and lists it', async () => {
    const response = await call(
      'GET',
      tabby,
      `/api/presence/changes?locationId=${farmId}&userId=${mittensId}`,
    );
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual([
      {
        id: expect.any(String),
        locationId: farmId,
        userId: mittensId,
        kind: 'leave_at',
        at: '2026-10-26T12:00:00.000Z',
        saidAt: '2026-10-26T03:00:00.000Z',
        saidBy: { userId: tabbyId, username: 'tabby' },
        via: 'web',
      },
    ]);
    // The person it is about reads their own; another person's needs presence.view.
    const own = await call('GET', mittens, `/api/presence/changes?locationId=${farmId}`);
    expect(own.json()).toHaveLength(1);
    await t.accounts.createRole('clearers', {
      labels: { en: 'Clearers' },
      permissions: ['printers.view', 'printers.operate'],
    });
    await t.createUser('pumpkin', 'prrr-prrr', ['clearers']);
    const pumpkin = await t.login('pumpkin', 'prrr-prrr');
    const others = `/api/presence/changes?locationId=${farmId}&userId=${mittensId}`;
    expect((await call('GET', pumpkin, others)).statusCode).toBe(403);
    expect(
      (await call('GET', pumpkin, `/api/presence/changes?locationId=${farmId}`)).json(),
    ).toEqual([]);
  });

  it('counts for presence exactly as if the person said it', async () => {
    const shown = await call('GET', mittens, `/api/presence?locationId=${farmId}&${day}`);
    expect(shown.json()).toContainEqual({
      userId: mittensId,
      username: 'mittens',
      from: '2026-10-26T00:00:00.000Z',
      to: '2026-10-26T12:00:00.000Z',
      dayEnd: '2026-10-26T12:00:00.000Z',
    });
  });
});

describe('changing someone else’s week and exceptions', () => {
  it('needs presence.manage, and records who changed the week', async () => {
    const week = { weekly: [{ day: 2, from: '10:00', to: '18:00', latest: '20:00' }], breaks: [] };
    const url = `/api/schedules/users/${socksId}/${farmId}`;
    expect((await call('PUT', tabby, url, week)).statusCode).toBe(403);
    const saved = await call('PUT', ginger, url, week);
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({
      weekly: week.weekly,
      changedBy: { username: 'ginger' },
      changedAt: '2026-10-26T03:00:00.000Z',
    });
    const socks = await t.login('socks', 'meow-meow');
    // Socks sees on their own week who changed it.
    expect((await call('GET', socks, `/api/schedules/me/${farmId}`)).json().changedBy).toEqual({
      userId: expect.any(String),
      username: 'ginger',
    });
    const own = await call('PUT', socks, `/api/schedules/me/${farmId}`, week);
    expect(own.json().changedBy).toEqual({ userId: socksId, username: 'socks' });
  });

  it('records who set an exception', async () => {
    const created = await call('POST', whiskers, '/api/schedules/exceptions', {
      locationId: farmId,
      userId: socksId,
      date: '2026-10-28',
      kind: 'off',
    });
    expect(created.statusCode).toBe(201);
    expect(created.json().setBy).toEqual({ userId: whiskersId, username: 'whiskers' });
    const listed = await call(
      'GET',
      whiskers,
      `/api/schedules/exceptions?locationId=${farmId}&from=2026-10-28&to=2026-10-28`,
    );
    expect(listed.json()[0].setBy).toEqual({ userId: whiskersId, username: 'whiskers' });
  });

  it('lists everyone who can operate printers to pick from', async () => {
    const week = await call(
      'GET',
      tabby,
      `/api/schedules/week?locationId=${farmId}&from=2026-10-26`,
    );
    expect(week.statusCode).toBe(200);
    expect(week.json().operators.map((one: { username: string }) => one.username)).toEqual([
      'mittens',
      'pumpkin',
      'socks',
      'tabby',
      'whiskers',
    ]);
  });

  it('gives a first week to someone who never had one here, who then works here', async () => {
    // Biscuit operates printers but has no week, exception or change at this location yet.
    const biscuitId = (await t.createUser('biscuit', 'mew-mew-mew', ['shift_cats'])).id;
    const weekUrl = `/api/schedules/week?locationId=${farmId}&from=2026-10-26`;
    const before = (await call('GET', ginger, weekUrl)).json();
    expect(before.people.map((one: { userId: string }) => one.userId)).not.toContain(biscuitId);
    expect(before.operators.map((one: { userId: string }) => one.userId)).toContain(biscuitId);

    const weekly = [{ day: 1, from: '06:00', to: '10:00' }];
    const saved = await call('PUT', ginger, `/api/schedules/users/${biscuitId}/${farmId}`, {
      weekly,
      breaks: [],
    });
    expect(saved.statusCode).toBe(200);

    const after = (await call('GET', ginger, weekUrl)).json();
    expect(after.people).toContainEqual(
      expect.objectContaining({
        userId: biscuitId,
        username: 'biscuit',
        weekly,
        changedBy: { userId: expect.any(String), username: 'ginger' },
      }),
    );
    expect(after.presence).toContainEqual(
      expect.objectContaining({ userId: biscuitId, from: '2026-10-26T06:00:00.000Z' }),
    );
  });
});
