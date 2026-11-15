import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let admin: string;
let operator: string;
let kioskId: string;
const MINUTE = 60_000;

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('socks', 'meow-meow', ['operator']);
  admin = await t.login('whiskers', 'purr-purr');
  operator = await t.login('socks', 'meow-meow');
  const made = await t.app.inject({
    method: 'POST',
    url: '/api/kiosks',
    cookies: { pb_session: admin },
    payload: { name: 'Farm screen', kind: 'touch' },
  });
  kioskId = made.json().id;
});

afterAll(async () => {
  await t?.close();
});

const call = (cookie: string | null, method: 'GET' | 'POST', url: string, payload?: object) =>
  t.app.inject({
    method,
    url,
    ...(cookie === null ? {} : { cookies: { pb_session: cookie } }),
    ...(payload ? { payload } : {}),
  });

const pair = async () => {
  const response = await call(null, 'POST', '/api/kiosk/pairings');
  expect(response.statusCode).toBe(201);
  return response.json() as { code: string; secret: string; expiresAt: string };
};
const claim = (secret: string) => call(null, 'POST', '/api/kiosk/pairings/claim', { secret });
const approve = (cookie: string, code: string, screenName?: string) =>
  call(cookie, 'POST', `/api/kiosk/pairings/${code}/approve`, {
    kioskId,
    ...(screenName === undefined ? {} : { screenName }),
  });
const sessionOf = (response: { cookies: { name: string; value: string; httpOnly?: boolean }[] }) =>
  response.cookies.find((cookie) => cookie.name === 'pb_session');

describe('connecting a screen by QR code', () => {
  it('hands out a code anyone can see and a secret only the screen keeps', async () => {
    const pairing = await pair();
    expect(pairing.code).toMatch(/^[A-HJ-NP-Z2-9]{10}$/);
    expect(pairing.secret.length).toBeGreaterThan(30);
    expect(new Date(pairing.expiresAt).getTime()).toBe(t.clock.now().getTime() + 10 * MINUTE);
    const seen = await call(admin, 'GET', `/api/kiosk/pairings/${pairing.code}`);
    expect(seen.json()).toEqual({ expiresAt: pairing.expiresAt });
  });

  it('pairs a screen: the claim waits, then signs the screen in once', async () => {
    const pairing = await pair();
    const waiting = await claim(pairing.secret);
    expect(waiting.statusCode).toBe(202);
    expect(waiting.json()).toEqual({ status: 'waiting' });
    expect(sessionOf(waiting)).toBeUndefined();

    expect((await approve(admin, pairing.code, 'By the rack')).statusCode).toBe(204);
    const claimed = await claim(pairing.secret);
    expect(claimed.statusCode).toBe(200);
    expect(claimed.json()).toMatchObject({
      id: kioskId,
      permissions: [
        'notifications.view',
        'printers.control',
        'printers.maintain',
        'printers.operate',
        'printers.view',
        'prints.cancel',
        'prints.pause',
      ],
      kiosk: { id: kioskId, name: 'Farm screen', kind: 'touch', screenName: 'By the rack' },
    });
    const cookie = sessionOf(claimed);
    expect(cookie?.httpOnly).toBe(true);
    expect((await call(cookie?.value ?? '', 'GET', '/api/auth/me')).json().kiosk.screenName).toBe(
      'By the rack',
    );
    const screens = (await call(admin, 'GET', '/api/kiosks')).json()[0].screens;
    expect(screens).toEqual([
      expect.objectContaining({ name: 'By the rack', connectedBy: 'whiskers' }),
    ]);

    const again = await claim(pairing.secret);
    expect(again.statusCode).toBe(404);
    expect(sessionOf(again)).toBeUndefined();
  });

  it('a photo of the code gives nothing: a wrong secret gets 404 and no cookie', async () => {
    const pairing = await pair();
    await approve(admin, pairing.code, 'Window sill');
    const stolen = await claim(`${pairing.secret}x`);
    expect(stolen.statusCode).toBe(404);
    expect(stolen.json().code).toBe('pairing_not_found');
    expect(sessionOf(stolen)).toBeUndefined();
    expect((await claim(pairing.secret)).statusCode).toBe(200);
  });

  it('a pairing expires after 10 minutes', async () => {
    const pairing = await pair();
    t.clock.advance(10 * MINUTE + 1000);
    const late = await approve(admin, pairing.code);
    expect(late.statusCode).toBe(404);
    expect(late.json().code).toBe('pairing_not_found');
    expect((await claim(pairing.secret)).statusCode).toBe(404);
  });

  it('only kiosks.manage approves', async () => {
    const pairing = await pair();
    expect((await approve(operator, pairing.code)).statusCode).toBe(403);
    expect((await call(operator, 'GET', `/api/kiosk/pairings/${pairing.code}`)).statusCode).toBe(
      403,
    );
  });

  it('approving for a kiosk that does not exist is refused', async () => {
    const pairing = await pair();
    const response = await call(admin, 'POST', `/api/kiosk/pairings/${pairing.code}/approve`, {
      kioskId: '00000000-0000-4000-8000-0000000000ff',
    });
    expect(response.statusCode).toBe(404);
    expect(response.json().code).toBe('kiosk_not_found');
  });
});

describe('connecting a screen by a typed code', () => {
  const newCode = async () => {
    const response = await call(admin, 'POST', `/api/kiosks/${kioskId}/codes`);
    expect(response.statusCode).toBe(201);
    return response.json() as { code: string; expiresAt: string };
  };
  const redeem = (code: string, address = '10.0.0.1') =>
    t.app.inject({
      method: 'POST',
      url: '/api/kiosk/redeem',
      payload: { code },
      remoteAddress: address,
    });

  it('signs a screen in with the 8 digits, named after the first free number', async () => {
    const { code, expiresAt } = await newCode();
    expect(code).toMatch(/^\d{8}$/);
    expect(new Date(expiresAt).getTime()).toBe(t.clock.now().getTime() + 10 * MINUTE);
    const signed = await redeem(code);
    expect(signed.statusCode).toBe(200);
    expect(signed.json().kiosk.screenName).toBe('Screen 1');
    expect(sessionOf(signed)).toBeDefined();
  });

  it('a code works once', async () => {
    const { code } = await newCode();
    expect((await redeem(code)).statusCode).toBe(200);
    const again = await redeem(code);
    expect(again.statusCode).toBe(400);
    expect(again.json().code).toBe('wrong_code');
  });

  it('a code expires after 10 minutes, and an earlier code stays good until then', async () => {
    const first = await newCode();
    t.clock.advance(5 * MINUTE);
    const second = await newCode();
    expect((await redeem(first.code)).statusCode).toBe(200);
    t.clock.advance(5 * MINUTE + 1000);
    expect((await redeem(second.code)).statusCode).toBe(200);
    const late = await newCode();
    t.clock.advance(10 * MINUTE + 1000);
    expect((await redeem(late.code)).json().code).toBe('wrong_code');
  });

  it('five wrong codes in a minute, then 429 from that address, and free again later', async () => {
    t.clock.advance(5 * MINUTE);
    for (let i = 0; i < 4; i++) {
      expect((await redeem('00000000', '10.0.0.9')).statusCode).toBe(400);
    }
    expect((await redeem('00000000', '10.0.0.9')).statusCode).toBe(429);
    const { code } = await newCode();
    const locked = await redeem(code, '10.0.0.9');
    expect(locked.statusCode).toBe(429);
    expect(locked.headers['retry-after']).toBeDefined();
    expect((await redeem('00000000', '10.0.0.10')).statusCode).toBe(400);
    t.clock.advance(MINUTE + 1000);
    expect((await redeem(code, '10.0.0.9')).statusCode).toBe(200);
  });

  it('only kiosks.manage makes codes, for a kiosk that exists', async () => {
    expect((await call(operator, 'POST', `/api/kiosks/${kioskId}/codes`)).statusCode).toBe(403);
    const missing = await call(
      admin,
      'POST',
      '/api/kiosks/00000000-0000-4000-8000-0000000000ff/codes',
    );
    expect(missing.statusCode).toBe(404);
  });
});
