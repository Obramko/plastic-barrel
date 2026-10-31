import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let admin: string;
let operator: string;
let stray: string;
let adminId: string;
let tigerId: string;

beforeAll(async () => {
  t = await createTestApp();
  adminId = (await t.createUser('whiskers', 'purr-purr', ['admin'])).id;
  tigerId = (await t.createUser('tiger', 'roar-roar', ['operator'])).id;
  await t.createUser('stray', 'hiss-hiss', []);
  admin = await t.login('whiskers', 'purr-purr');
  operator = await t.login('tiger', 'roar-roar');
  stray = await t.login('stray', 'hiss-hiss');
});

afterAll(async () => {
  await t?.close();
});

const hold = (session: string) =>
  t.app.inject({ method: 'GET', url: '/api/hold', cookies: { pb_session: session } });
const put = (session: string, payload: Record<string, unknown>) =>
  t.app.inject({ method: 'PUT', url: '/api/hold', cookies: { pb_session: session }, payload });
const end = (session: string, payload?: Record<string, unknown>) =>
  t.app.inject({
    method: 'DELETE',
    url: '/api/hold',
    cookies: { pb_session: session },
    ...(payload === undefined ? {} : { payload }),
  });
/** The clearing hold notifications a person has been sent, newest first. */
const heardBy = async (userId: string) =>
  (await t.notifications.list({ userId, limit: 50, unreadOnly: false }))
    .filter((n) => n.kind.startsWith('clearing_hold'))
    .map((n) => n.kind);
const admins = { recipients: 'admins', groupChats: false };

describe('clearing hold routes', () => {
  it('shows no hold on a new farm to anyone who sees printers', async () => {
    expect((await hold(operator)).json()).toEqual({ hold: null });
    expect((await hold(stray)).statusCode).toBe(403);
  });

  it('lets only clearing.hold set, change and end a hold', async () => {
    expect((await put(operator, { note: 'visitors on site', endsAt: null })).statusCode).toBe(403);
    expect((await end(operator)).statusCode).toBe(403);
  });

  it('sets a hold and shows it', async () => {
    const set = await put(admin, {
      note: 'visitors on site',
      endsAt: '2026-10-26T17:00:00Z',
      announce: admins,
    });
    expect(set.statusCode).toBe(200);
    const expected = {
      id: expect.any(String),
      note: 'visitors on site',
      setBy: 'whiskers',
      startedAt: '2026-10-26T03:00:00.000Z',
      endsAt: '2026-10-26T17:00:00.000Z',
      announce: admins,
    };
    expect(set.json()).toEqual({ hold: expected });
    expect((await hold(operator)).json()).toEqual({ hold: expected });
    const [announced] = await t.notifications.list({
      userId: adminId,
      limit: 1,
      unreadOnly: false,
    });
    expect(announced).toMatchObject({
      kind: 'clearing_hold_set',
      hold: { by: 'whiskers', note: 'visitors on site' },
    });
  });

  it('changes the hold in force, keeping its end without endsAt and clearing it with null, and its choice of whom to tell', async () => {
    // Notifications are listed by time; the change comes a minute later.
    t.clock.advance(60_000);
    const kept = await put(admin, { note: 'film crew' });
    expect(kept.json().hold).toMatchObject({
      note: 'film crew',
      endsAt: '2026-10-26T17:00:00.000Z',
    });
    const open = await put(admin, { note: 'film crew', endsAt: null });
    expect(open.json().hold).toMatchObject({ note: 'film crew', endsAt: null });
    const [announced] = await t.notifications.list({
      userId: adminId,
      limit: 1,
      unreadOnly: false,
    });
    expect(announced?.kind).toBe('clearing_hold_changed');
  });

  it('tells everyone who works anywhere when asked, and the chosen chats only', async () => {
    const farmId = t.farm.locations().find((location) => location.isDefault)?.id as string;
    await t.schedules.setPersonSchedule(
      tigerId,
      farmId,
      [{ day: 2, from: '08:00', to: '16:00' }],
      t.clock.now(),
    );
    expect(await heardBy(tigerId)).toEqual([]);
    t.clock.advance(60_000);
    const changed = await put(admin, {
      note: 'film crew',
      announce: { recipients: 'location', groupChats: false },
    });
    expect(changed.statusCode).toBe(200);
    expect(await heardBy(tigerId)).toEqual(['clearing_hold_changed']);
    const [heard] = await t.notifications.list({ userId: tigerId, limit: 1, unreadOnly: false });
    expect(heard).toMatchObject({ toGroupChats: false });
    expect(heard?.recipientIds).toEqual([tigerId]);
  });

  it('tells the people on shift while the hold lasts, not the admins', async () => {
    const before = [await heardBy(adminId), await heardBy(tigerId)];
    t.clock.advance(60_000);
    // Tiger works on Tuesday and the hold has no end, so it reaches into Tuesday.
    await put(admin, {
      note: 'film crew',
      endsAt: null,
      announce: { recipients: 'on_shift', groupChats: true },
    });
    expect(await heardBy(adminId)).toEqual(before[0]);
    expect(await heardBy(tigerId)).toHaveLength((before[1]?.length ?? 0) + 1);
    const [heard] = await t.notifications.list({ userId: tigerId, limit: 1, unreadOnly: false });
    expect(heard).toMatchObject({ toGroupChats: true });
  });

  it('takes an end weeks ahead', async () => {
    const later = await put(admin, { note: 'film crew', endsAt: '2026-11-20T09:00:00Z' });
    expect(later.statusCode).toBe(200);
    expect(later.json().hold).toMatchObject({ endsAt: '2026-11-20T09:00:00.000Z' });
  });

  it('refuses an empty note, a long note and an end time in the past', async () => {
    for (const payload of [
      { note: '   ' },
      { note: 'x'.repeat(201) },
      { note: 'visitors on site', endsAt: '2026-10-26T02:00:00Z' },
      { note: 'visitors on site', endsAt: 'tomorrow' },
    ]) {
      const response = await put(admin, payload);
      expect(response.statusCode, JSON.stringify(payload)).toBe(400);
      expect(response.json().error).toEqual(expect.any(String));
    }
    expect((await hold(admin)).json().hold.note).toBe('film crew');
  });

  it('ends the hold with the choice given, else the hold’s own', async () => {
    t.clock.advance(60_000);
    // The hold's own choice is now "location", set by the change above.
    expect((await end(admin, { announce: admins })).statusCode).toBe(204);
    expect(await heardBy(tigerId)).not.toContain('clearing_hold_ended');
    expect((await heardBy(adminId))[0]).toBe('clearing_hold_ended');
    await put(admin, { note: 'open day', announce: { recipients: 'location', groupChats: true } });
    t.clock.advance(60_000);
    expect((await end(admin)).statusCode).toBe(204);
    expect((await heardBy(tigerId)).slice(0, 2)).toEqual([
      'clearing_hold_ended',
      'clearing_hold_set',
    ]);
  });

  it('the default is nobody: a hold set and ended without a choice sends nothing', async () => {
    const before = [await heardBy(adminId), await heardBy(tigerId)];
    t.clock.advance(60_000);
    const set = await put(admin, { note: 'quiet visit', endsAt: null });
    expect(set.statusCode).toBe(200);
    await put(admin, { note: 'quiet visit, film crew' });
    t.clock.advance(60_000);
    expect((await end(admin)).statusCode).toBe(204);
    expect([await heardBy(adminId), await heardBy(tigerId)]).toEqual(before);
    await put(admin, { note: 'visitors on site', endsAt: null });
  });

  it('refuses a choice of whom to tell that is not one', async () => {
    for (const announce of [
      { recipients: 'everyone', groupChats: false },
      { recipients: 'admins' },
      { recipients: { userIds: ['not-an-id'] }, groupChats: false },
    ]) {
      const response = await put(admin, { note: 'visitors on site', announce });
      expect(response.statusCode, JSON.stringify(announce)).toBe(400);
    }
    expect((await end(admin, { announce: { recipients: 'everyone' } })).statusCode).toBe(400);
  });

  it('ends the hold, then has none to end', async () => {
    expect((await end(admin)).statusCode).toBe(204);
    expect((await hold(admin)).json()).toEqual({ hold: null });
    expect((await end(admin)).statusCode).toBe(404);
  });
});
