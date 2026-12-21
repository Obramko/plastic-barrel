import type { KioskKind } from '@plastic-barrel/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newToken } from '../auth/tokens.ts';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
const DAY = 24 * 3600 * 1000;
const UNKNOWN = '00000000-0000-4000-8000-0000000000ff';

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  // An owner-made role that holds more than a kiosk may.
  await t.accounts.createRole('cat_wranglers', {
    labels: { en: 'Cat wranglers' },
    permissions: [
      'notifications.view',
      'printers.operate',
      'printers.view',
      'settings.manage',
      'users.manage',
      'tokens.own',
    ],
  });
});

afterAll(async () => {
  await t?.close();
});

/** Makes a kiosk and signs one screen in as it; answers the kiosk and the screen's cookie. */
async function screen(name: string, kind: KioskKind, roles: string[]) {
  const kiosk = await t.kiosks.create({ name, kind, roles }, t.clock.now());
  const session = newToken();
  await t.kiosks.createScreenSession(
    { kioskId: kiosk.id, tokenHash: session.hash, name: 'By the rack', connectedBy: 'whiskers' },
    (n) => `Screen ${n}`,
    t.clock.now(),
    new Date(t.clock.now().getTime() + 14 * DAY),
  );
  return { kiosk, cookie: session.value };
}

const request = (cookie: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) =>
  t.app.inject({ method, url, cookies: { pb_session: cookie }, ...(payload ? { payload } : {}) });

describe('kiosk sessions', () => {
  it('a kiosk holds only kiosk-safe permissions even with a stronger role', async () => {
    const { kiosk, cookie } = await screen('Mittens screen', 'touch', ['cat_wranglers']);
    const me = await request(cookie, 'GET', '/api/auth/me');
    expect(me.statusCode).toBe(200);
    expect(me.json()).toMatchObject({
      id: kiosk.id,
      roles: ['cat_wranglers'],
      permissions: ['notifications.view', 'printers.operate', 'printers.view'],
      kiosk: { id: kiosk.id, name: 'Mittens screen', kind: 'touch', screenName: 'By the rack' },
    });
  });

  it('a display board holds printers.view only', async () => {
    const { cookie } = await screen('Office board', 'board', ['cat_wranglers']);
    expect((await request(cookie, 'GET', '/api/auth/me')).json().permissions).toEqual([
      'printers.view',
    ]);
  });

  it('a person has no kiosk in their answer', async () => {
    const cookie = await t.login('whiskers', 'purr-purr');
    expect((await request(cookie, 'GET', '/api/auth/me')).json().kiosk).toBeNull();
  });

  it('a kiosk is refused outside its allowlist, whatever its roles hold', async () => {
    const { cookie } = await screen('Scratch screen', 'touch', ['cat_wranglers']);
    for (const [method, url, payload] of [
      ['PUT', '/api/settings/mine', { language: 'uk' }],
      ['PUT', '/api/settings/farm', { language: 'uk' }],
      ['POST', '/api/tokens', { name: 'cat bot', permissions: [] }],
      ['GET', '/api/users', undefined],
      // A thumbnail is the kiosk's to read; the files themselves never are (spec 4.16.2).
      ['GET', `/api/printers/${UNKNOWN}/gcode-files`, undefined],
      ['POST', `/api/printers/${UNKNOWN}/restart`, {}],
      // Batch reads are for bots and the like; a screen reads what it shows one GET at a time.
      ['POST', '/api/reads', { reads: ['/api/printers'] }],
    ] as const) {
      const response = await request(cookie, method, url, payload);
      expect(response.statusCode, `${method} ${url}`).toBe(403);
      expect(response.json().code, `${method} ${url}`).toBe('kiosk_forbidden');
    }
  });

  it('a kiosk reaches the routes on its allowlist', async () => {
    const { cookie } = await screen('Bowl screen', 'touch', ['kiosk']);
    expect((await request(cookie, 'GET', '/api/printers')).statusCode).toBe(200);
    expect((await request(cookie, 'GET', '/api/settings')).statusCode).toBe(200);
    const cleared = await request(cookie, 'POST', '/api/printers/plate-cleared', {
      printers: [{ id: UNKNOWN }],
    });
    // Past the kiosk check and the permission check, to the printer that does not exist.
    expect(cleared.statusCode).toBe(404);
  });

  it('a kiosk reads what its pages show', async () => {
    const { cookie } = await screen('Tile screen', 'touch', ['kiosk']);
    for (const url of [
      // The tiles' "receiving file" bar and the plate pictures.
      '/api/printers/receiving',
      // The filament card: whether the farm has a Spoolman, and the runout advice.
      '/api/external-services',
      '/api/visits/forecast',
      // The names of archived printers in the notifications.
      '/api/archive/printers',
      // The spool picker.
      '/api/spools',
      '/api/spoolman/filaments',
      '/api/filament-profiles',
    ]) {
      expect((await request(cookie, 'GET', url)).statusCode, url).toBe(200);
    }
    const thumbnail = await request(
      cookie,
      'GET',
      `/api/printers/${UNKNOWN}/gcode-files/thumbnail?path=wand.gcode`,
    );
    expect(thumbnail.json().code).not.toBe('kiosk_forbidden');
    expect(thumbnail.statusCode).toBe(404);
  });

  it('a display board sees the plate pictures too', async () => {
    const { cookie } = await screen('Wall board', 'board', ['kiosk']);
    const thumbnail = await request(
      cookie,
      'GET',
      `/api/printers/${UNKNOWN}/gcode-files/thumbnail?path=wand.gcode`,
    );
    expect(thumbnail.statusCode).toBe(404);
    expect((await request(cookie, 'GET', '/api/printers/receiving')).statusCode).toBe(200);
  });

  it('a kiosk chooses the spool on a printer', async () => {
    const { cookie } = await screen('Spool screen', 'touch', ['kiosk']);
    expect((await request(cookie, 'POST', '/api/spoolman/refresh')).statusCode).toBe(200);
    for (const [method, url, payload] of [
      ['PUT', `/api/printers/${UNKNOWN}/filament`, { spoolId: '11' }],
      ['PUT', `/api/printers/${UNKNOWN}/loaded`, { kind: 'empty' }],
      // The spool for the slot a paused print changes to.
      ['POST', `/api/print-runs/${UNKNOWN}/next-spool`, { spoolId: '11' }],
    ] as const) {
      // Past the kiosk check and the permission check, to the printer that does not exist.
      expect((await request(cookie, method, url, payload)).statusCode, url).toBe(404);
    }
  });

  it('a kiosk still needs the route’s permission', async () => {
    const { cookie } = await screen('Window board', 'board', ['kiosk']);
    const picked = await request(cookie, 'POST', `/api/print-runs/${UNKNOWN}/next-spool`, {
      spoolId: '11',
    });
    expect(picked.statusCode).toBe(403);
    expect(picked.json().code).toBe('missing_permission');
    const cleared = await request(cookie, 'POST', '/api/printers/plate-cleared', {
      printers: [{ id: UNKNOWN }],
    });
    expect(cleared.statusCode).toBe(403);
    expect(cleared.json().code).toBe('missing_permission');
  });

  it('a kiosk session renews itself and its cookie while the screen is in use', async () => {
    const { cookie } = await screen('Nap screen', 'touch', ['kiosk']);
    t.clock.advance(13 * DAY);
    const renewed = await request(cookie, 'GET', '/api/auth/me');
    expect(renewed.statusCode).toBe(200);
    const sent = renewed.cookies.find((c) => c.name === 'pb_session');
    expect(sent?.value).toBe(cookie);
    expect(sent?.expires).toEqual(new Date(t.clock.now().getTime() + 14 * DAY));
    t.clock.advance(13 * DAY);
    expect((await request(cookie, 'GET', '/api/auth/me')).statusCode).toBe(200);
    t.clock.advance(15 * DAY);
    expect((await request(cookie, 'GET', '/api/auth/me')).statusCode).toBe(401);
  });

  it('a kiosk follows its own session length', async () => {
    const { kiosk, cookie } = await screen('Short nap screen', 'touch', ['kiosk']);
    await t.settings.setUser(kiosk.id, { kioskSessionDays: 2 });
    t.clock.advance(60_000);
    expect((await request(cookie, 'GET', '/api/auth/me')).statusCode).toBe(200);
    t.clock.advance(3 * DAY);
    expect((await request(cookie, 'GET', '/api/auth/me')).statusCode).toBe(401);
  });

  it('a person’s session does not renew', async () => {
    const cookie = await t.login('whiskers', 'purr-purr');
    t.clock.advance(13 * DAY);
    const me = await request(cookie, 'GET', '/api/auth/me');
    expect(me.statusCode).toBe(200);
    expect(me.cookies.find((c) => c.name === 'pb_session')).toBeUndefined();
    t.clock.advance(2 * DAY);
    expect((await request(cookie, 'GET', '/api/auth/me')).statusCode).toBe(401);
  });

  it('nobody signs in as a kiosk with a password', async () => {
    const { kiosk } = await screen('Locked screen', 'touch', ['kiosk']);
    const user = await t.accounts.getUser(kiosk.id);
    for (const password of ['!', '', 'purr-purr']) {
      const response = await t.app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { username: user?.username, password },
      });
      expect(response.statusCode).toBeGreaterThanOrEqual(400);
      expect(response.cookies.find((c) => c.name === 'pb_session')).toBeUndefined();
    }
  });
});
