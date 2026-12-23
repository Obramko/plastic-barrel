import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let whiskers: string;
let whiskersId: string;
let extension: Record<string, string>;

const NO_PRINTER = '00000000-0000-4000-8000-00000000dead';
const NO_RUN = '00000000-0000-4000-8000-00000000beef';

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('mittens', 'purr-purr', ['admin']);
  whiskersId = (await t.createUser('whiskers', 'meow-meow', ['operator'])).id;
  const admin = await t.login('mittens', 'purr-purr');
  whiskers = await t.login('whiskers', 'meow-meow');
  extension = {
    authorization: `Bearer ${
      (
        await t.app.inject({
          method: 'POST',
          url: '/api/tokens',
          cookies: { pb_session: admin },
          payload: { name: 'telegram', permissions: ['channels.link'] },
        })
      ).json().token
    }`,
  };
});

afterAll(async () => {
  await t?.close();
});

async function redeem(payload: Record<string, unknown>) {
  const code = (
    await t.app.inject({
      method: 'POST',
      url: '/api/channel-links/codes',
      cookies: { pb_session: whiskers },
      payload: { channel: 'telegram' },
    })
  ).json().code;
  return t.app.inject({
    method: 'POST',
    url: '/api/channel-links/redeem',
    headers: extension,
    payload: { channel: 'telegram', code, ...payload },
  });
}

describe('the presser’s id', () => {
  it('is kept when a private chat is linked, and listed with the link', async () => {
    expect((await redeem({ address: '4242', actor: '4242' })).statusCode).toBe(200);
    expect((await redeem({ address: '-100', chatKind: 'group', actor: '4242' })).statusCode).toBe(
      200,
    );
    const list = await t.app.inject({
      method: 'GET',
      url: '/api/channel-links?channel=telegram',
      headers: extension,
    });
    expect(
      Object.fromEntries(
        list
          .json()
          .map((link: { address: string; actor: string | null }) => [link.address, link.actor]),
      ),
    ).toEqual({ '4242': '4242', '-100': null });
  });

  /** Every route that acts for one person, with what it answers once it found the person. */
  const routes: Array<{
    name: string;
    method: 'GET' | 'POST' | 'PUT' | 'DELETE';
    path: string;
    payload?: Record<string, unknown>;
  }> = [
    { name: 'quiet hours', method: 'GET', path: 'quiet-until' },
    { name: 'do not disturb', method: 'PUT', path: 'quiet-until', payload: { until: null } },
    {
      name: 'presence',
      method: 'POST',
      path: 'presence',
      payload: { kind: 'leave_at', locationId: NO_PRINTER, at: '2026-10-26T05:00:00.000Z' },
    },
    { name: 'I’m going', method: 'POST', path: 'on-my-way' },
    { name: 'not going', method: 'DELETE', path: 'on-my-way' },
    {
      name: 'the question until when',
      method: 'POST',
      path: 'shift-end',
      payload: { locationId: NO_PRINTER, answer: 'unknown' },
    },
    {
      name: 'clearing',
      method: 'POST',
      path: `runs/${NO_RUN}/clear`,
      payload: { outcome: 'good' },
    },
    { name: 'a new spool', method: 'POST', path: `printers/${NO_PRINTER}/spool-replaced` },
    { name: 'the same spool', method: 'POST', path: `printers/${NO_PRINTER}/spool-kept` },
    { name: 'an empty bed', method: 'POST', path: `printers/${NO_PRINTER}/bed-empty` },
    {
      name: 'a mode',
      method: 'PUT',
      path: `printers/${NO_PRINTER}/mode`,
      payload: { mode: 'auto' },
    },
    { name: 'switching off', method: 'POST', path: `printers/${NO_PRINTER}/switch-off` },
    {
      name: 'a start confirmation',
      method: 'POST',
      path: `printers/${NO_PRINTER}/start-confirmation`,
      payload: {},
    },
  ];

  const call = (route: (typeof routes)[number], address: string, actor?: string) =>
    t.app.inject({
      method: route.method,
      url: `/api/channel-links/telegram/${address}/${route.path}${
        actor === undefined ? '' : `?actor=${encodeURIComponent(actor)}`
      }`,
      headers: extension,
      ...(route.payload === undefined ? {} : { payload: route.payload }),
    });
  const codeOf = async (response: Awaited<ReturnType<typeof call>>) =>
    response.statusCode < 300 ? 'ok' : (response.json().code as string);

  it.each(routes)('finds the presser in a group for $name', async (route) => {
    const own = await codeOf(await call(route, '4242'));
    expect(own).not.toBe('link_not_found');
    // Pressed in the group by the same person, the route acts for them alike.
    expect(await codeOf(await call(route, '-100', '4242'))).toBe(own);
    // A group alone is not one person, and nobody unknown acts.
    expect(await codeOf(await call(route, '-100'))).toBe('link_not_found');
    expect(await codeOf(await call(route, '-100', '9999'))).toBe('link_not_found');
    // The chat the press came from must be linked.
    expect(await codeOf(await call(route, '-555', '4242'))).toBe('link_not_found');
  });

  it('records a press in a group as the presser’s', async () => {
    const press = await t.app.inject({
      method: 'POST',
      url: '/api/channel-links/telegram/presses',
      headers: extension,
      payload: { address: '-100', actor: '4242', action: 'on_my_way' },
    });
    expect(press.statusCode).toBe(201);
    expect(press.json().press.userId).toBe(whiskersId);
    const stranger = await t.app.inject({
      method: 'POST',
      url: '/api/channel-links/telegram/presses',
      headers: extension,
      payload: { address: '-100', actor: '9999', action: 'on_my_way' },
    });
    expect(stranger.json().press).toMatchObject({ userId: null });
  });
});
