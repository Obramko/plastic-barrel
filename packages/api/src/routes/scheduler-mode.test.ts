import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

/**
 * The scheduler switch (scheduler switch spec, sections 3, 4, 7 and 10): who may switch between Auto
 * and Shadow, what is recorded and who hears of it.
 */
let t: TestApp;
let admin: string;
let operator: string;
let viewer: string;
let adminId: string;
let operatorId: string;
let viewerId: string;

beforeAll(async () => {
  t = await createTestApp();
  adminId = (await t.createUser('whiskers', 'purr-purr', ['admin'])).id;
  operatorId = (await t.createUser('tiger', 'roar-roar', ['operator'])).id;
  viewerId = (await t.createUser('socks', 'mew-mew', ['viewer'])).id;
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
const heard = async (userId: string) =>
  (await t.notifications.list({ userId, limit: 50, unreadOnly: false })).filter(
    (n) => n.kind === 'scheduler_mode_changed',
  );

describe('scheduler mode routes', () => {
  it('starts with the scheduler off and no change recorded', async () => {
    expect(await state()).toEqual({ mode: 'off', changedAt: null, changedBy: null });
    expect((await inject(viewer, 'GET', '/api/scheduler/mode-changes')).json()).toEqual({
      changes: [],
    });
  });

  it('refuses to switch while the scheduler is off (spec 4.3)', async () => {
    const refused = await switchTo(operator, 'on');
    expect(refused.statusCode).toBe(409);
    expect(refused.json().code).toBe('scheduler_off');
    expect((await state()).mode).toBe('off');
  });

  it('records a change made in the farm settings (spec 9.3)', async () => {
    t.clock.set(new Date('2026-10-26T09:00:00Z'));
    expect((await setFarm('shadow')).statusCode).toBe(200);
    expect(await state()).toEqual({
      mode: 'shadow',
      changedAt: '2026-10-26T09:00:00.000Z',
      changedBy: 'whiskers',
    });
    // Saving other settings records nothing.
    expect((await inject(admin, 'PUT', '/api/settings/farm', { dropInMin: 25 })).statusCode).toBe(
      200,
    );
    expect(
      (await inject(viewer, 'GET', '/api/scheduler/mode-changes')).json().changes,
    ).toHaveLength(1);
  });

  it('lets an operator switch, and not a viewer (spec 4.1)', async () => {
    expect((await switchTo(viewer, 'on')).statusCode).toBe(403);
    t.clock.set(new Date('2026-10-26T10:00:00Z'));
    const switched = await switchTo(operator, 'on');
    expect(switched.statusCode).toBe(200);
    expect(switched.json()).toEqual({
      mode: 'on',
      changedAt: '2026-10-26T10:00:00.000Z',
      changedBy: 'tiger',
    });
    expect(t.schedulerLoop.mode()).toBe('on');
    const settings = (await inject(admin, 'GET', '/api/settings')).json();
    expect(settings.farm.schedulerMode).toBe('on');
  });

  it('refuses off through the switch', async () => {
    expect((await switchTo(operator, 'off')).statusCode).toBe(400);
  });

  it('records nothing for the mode already in force (spec 3.4)', async () => {
    const before = (await inject(viewer, 'GET', '/api/scheduler/mode-changes')).json().changes;
    expect((await switchTo(admin, 'on')).statusCode).toBe(200);
    const after = (await inject(viewer, 'GET', '/api/scheduler/mode-changes')).json().changes;
    expect(after).toEqual(before);
  });

  it('tells the group chats and those who may switch, not the one who switched (spec 7.3, 7.4)', async () => {
    t.clock.set(new Date('2026-10-26T19:30:00Z'));
    expect((await switchTo(operator, 'shadow')).statusCode).toBe(200);
    const [latest] = await heard(adminId);
    expect(latest).toMatchObject({
      kind: 'scheduler_mode_changed',
      reason: 'shadow',
      hold: { by: 'tiger', note: '', endsAt: null },
      printerId: null,
      toGroupChats: true,
    });
    expect(latest?.recipientIds).toContain(adminId);
    expect(latest?.recipientIds).not.toContain(operatorId);
    expect(latest?.recipientIds).not.toContain(viewerId);
    expect(await heard(viewerId)).toEqual([]);
  });

  it('closes the older notification when a newer change comes (spec 7.5)', async () => {
    const older = (await heard(adminId))[0];
    t.clock.set(new Date('2026-10-26T20:00:00Z'));
    expect((await switchTo(operator, 'on')).statusCode).toBe(200);
    const all = await heard(adminId);
    expect(all.find((n) => n.id === older?.id)?.closedAt).not.toBeNull();
    expect(all[0]?.reason).toBe('on');
    expect(all[0]?.closedAt).toBeNull();
  });

  it('lists the changes newest first, with a limit', async () => {
    const listed = await inject(viewer, 'GET', '/api/scheduler/mode-changes?limit=2');
    expect(listed.json().changes).toEqual([
      { from: 'shadow', to: 'on', at: expect.any(String), by: 'tiger' },
      { from: 'on', to: 'shadow', at: '2026-10-26T19:30:00.000Z', by: 'tiger' },
    ]);
  });
});
