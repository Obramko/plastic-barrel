import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

/** The decision requests of outside schedulers and their answers (rethink spec 11.6d, 11.6f). */
let t: TestApp;
let admin: string;

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  admin = await t.login('whiskers', 'purr-purr');
});

afterAll(async () => {
  await t?.close();
});

async function token(): Promise<string> {
  const made = await t.app.inject({
    method: 'POST',
    url: '/api/tokens',
    cookies: { pb_session: admin },
    payload: { name: `night owl ${Math.random()}`, permissions: ['scheduler.decide'] },
  });
  return made.json().token;
}

const as = (bearer: string, method: 'GET' | 'PUT' | 'POST', url: string, payload?: object) =>
  t.app.inject({
    method,
    url,
    headers: { authorization: `Bearer ${bearer}` },
    ...(payload === undefined ? {} : { payload }),
  });

describe('decision requests (rethink spec 11.6d)', () => {
  it('a token that registered no scheduler reads no request', async () => {
    const bearer = await token();
    const read = await as(bearer, 'GET', '/api/scheduler/request');
    expect(read.statusCode).toBe(409);
    expect(read.json().code).toBe('scheduler_not_registered');
  });

  it('with no printer waiting there is no request, and an answer is dropped as off or not waiting', async () => {
    const bearer = await token();
    await as(bearer, 'PUT', '/api/schedulers/night-owl', { name: 'Night owl', imagines: false });
    expect((await as(bearer, 'GET', '/api/scheduler/request')).json()).toEqual({ request: null });
    const answer = {
      requestId: 'no-request',
      decisions: [{ printerId: 'whiskers', kind: 'nothing', sentence: 'Whiskers waits.' }],
    };
    const off = await as(bearer, 'POST', '/api/scheduler/decisions', answer);
    expect(off.json()).toEqual({
      outcomes: [{ printerId: 'whiskers', outcome: 'dropped', reason: 'off' }],
    });
    await t.app.inject({
      method: 'PUT',
      url: '/api/scheduler/mode',
      cookies: { pb_session: admin },
      payload: { mode: 'on' },
    });
    const late = await as(bearer, 'POST', '/api/scheduler/decisions', answer);
    expect(late.json().outcomes[0]).toEqual({
      printerId: 'whiskers',
      outcome: 'dropped',
      reason: 'not_waiting',
    });
    const listed = (
      await t.app.inject({ method: 'GET', url: '/api/schedulers', cookies: { pb_session: admin } })
    ).json().schedulers;
    expect(listed.find((one: { id: string }) => one.id === 'night-owl').lastSeenAt).not.toBeNull();
  });

  it('refuses a malformed answer', async () => {
    const bearer = await token();
    await as(bearer, 'PUT', '/api/schedulers/tabby-picks', {
      name: 'Tabby picks',
      imagines: false,
    });
    const bad = await as(bearer, 'POST', '/api/scheduler/decisions', {
      requestId: 'x',
      decisions: [{ printerId: 'whiskers', kind: 'start', sentence: 'No row.' }],
    });
    expect(bad.statusCode).toBe(400);
  });
});
