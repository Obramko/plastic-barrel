import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

/**
 * The scheduler switch (scheduler switch spec, sections 3, 4, 7 and 10; rethink spec 11.4): `off` is
 * the only mode left, and the history keeps the old engine's switches.
 */
let t: TestApp;
let admin: string;
let operator: string;
let viewer: string;
let adminId: string;

beforeAll(async () => {
  t = await createTestApp();
  adminId = (await t.createUser('whiskers', 'purr-purr', ['admin'])).id;
  await t.createUser('tiger', 'roar-roar', ['operator']);
  await t.createUser('socks', 'mew-mew', ['viewer']);
  admin = await t.login('whiskers', 'purr-purr');
  operator = await t.login('tiger', 'roar-roar');
  viewer = await t.login('socks', 'mew-mew');
});

afterAll(async () => {
  await t?.close();
});

const inject = (session: string, method: 'GET' | 'PUT', url: string, payload?: object) =>
  t.app.inject({
    method,
    url,
    cookies: { pb_session: session },
    ...(payload === undefined ? {} : { payload }),
  });
const state = async (session = viewer) =>
  (await inject(session, 'GET', '/api/scheduler/mode')).json();
const switchTo = (session: string, mode: string) =>
  inject(session, 'PUT', '/api/scheduler/mode', { mode });
const setFarm = (mode: string) =>
  inject(admin, 'PUT', '/api/settings/farm', { schedulerMode: mode });

describe('scheduler mode routes', () => {
  it('starts with the scheduler off and no change recorded', async () => {
    expect(await state()).toEqual({ mode: 'off', changedAt: null, changedBy: null });
    expect((await inject(viewer, 'GET', '/api/scheduler/mode-changes')).json()).toEqual({
      changes: [],
    });
  });

  it('switching to off changes and records nothing (spec 3.4)', async () => {
    const switched = await switchTo(operator, 'off');
    expect(switched.statusCode).toBe(200);
    expect(switched.json()).toEqual({ mode: 'off', changedAt: null, changedBy: null });
    expect((await inject(viewer, 'GET', '/api/scheduler/mode-changes')).json().changes).toEqual([]);
  });

  it('refuses the old modes, from the switch and the settings (rethink spec 11.6c, 16.4)', async () => {
    for (const mode of ['player', 'shadow']) {
      expect((await switchTo(operator, mode)).statusCode).toBe(400);
      expect((await setFarm(mode)).statusCode).toBe(400);
    }
    expect((await state()).mode).toBe('off');
    expect(
      (await inject(viewer, 'GET', '/api/scheduler/mode-changes')).json().changes,
    ).toHaveLength(0);
  });

  it('lets an operator switch, and not a viewer (spec 4.1)', async () => {
    expect((await switchTo(viewer, 'off')).statusCode).toBe(403);
    expect((await switchTo(operator, 'off')).statusCode).toBe(200);
  });

  it('lists the changes recorded before, the old modes too, newest first, with a limit', async () => {
    for (const [from, to, time] of [
      ['off', 'shadow', '09:00'],
      ['shadow', 'on', '10:00'],
      ['on', 'off', '11:00'],
    ] as const) {
      await t.schedulerModeChanges.record({
        from,
        to,
        byId: adminId,
        by: 'whiskers',
        at: new Date(`2026-11-19T${time}:00Z`),
      });
    }
    const listed = await inject(viewer, 'GET', '/api/scheduler/mode-changes?limit=2');
    expect(listed.statusCode).toBe(200);
    expect(listed.json().changes).toEqual([
      { from: 'on', to: 'off', at: '2026-11-19T11:00:00.000Z', by: 'whiskers' },
      { from: 'shadow', to: 'on', at: '2026-11-19T10:00:00.000Z', by: 'whiskers' },
    ]);
    expect(await state()).toEqual({
      mode: 'off',
      changedAt: '2026-11-19T11:00:00.000Z',
      changedBy: 'whiskers',
    });
  });
  it('turns auto starts on and off, and records both (rethink spec 11.6c)', async () => {
    const on = await switchTo(operator, 'on');
    expect(on.statusCode).toBe(200);
    expect(on.json().mode).toBe('on');
    expect((await switchTo(operator, 'off')).json().mode).toBe('off');
    const changes = (await inject(viewer, 'GET', '/api/scheduler/mode-changes')).json().changes;
    expect(changes.slice(0, 2).map((change: { to: string }) => change.to)).toEqual(['off', 'on']);
  });
});
