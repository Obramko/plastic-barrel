import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let admin: string;
let operator: string;
let stray: string;
let adminId: string;

beforeAll(async () => {
  t = await createTestApp();
  adminId = (await t.createUser('whiskers', 'purr-purr', ['admin'])).id;
  await t.createUser('tiger', 'roar-roar', ['operator']);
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
const end = (session: string) =>
  t.app.inject({ method: 'DELETE', url: '/api/hold', cookies: { pb_session: session } });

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
    const set = await put(admin, { note: 'visitors on site', endsAt: '2026-10-26T17:00:00Z' });
    expect(set.statusCode).toBe(200);
    const expected = {
      id: expect.any(String),
      note: 'visitors on site',
      setBy: 'whiskers',
      startedAt: '2026-10-26T03:00:00.000Z',
      endsAt: '2026-10-26T17:00:00.000Z',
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

  it('changes the hold in force, keeping its end without endsAt and clearing it with null', async () => {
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

  it('ends the hold, then has none to end', async () => {
    expect((await end(admin)).statusCode).toBe(204);
    expect((await hold(admin)).json()).toEqual({ hold: null });
    expect((await end(admin)).statusCode).toBe(404);
  });
});
