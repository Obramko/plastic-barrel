import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

/** Outside schedulers register themselves, and queues name their scheduler (rethink spec 11.6b, 11.6h). */
let t: TestApp;
let admin: string;
let operator: string;

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('tiger', 'roar-roar', ['operator']);
  admin = await t.login('whiskers', 'purr-purr');
  operator = await t.login('tiger', 'roar-roar');
});

afterAll(async () => {
  await t?.close();
});

async function tokenWith(permissions: string[]): Promise<{ id: string; token: string }> {
  const made = await t.app.inject({
    method: 'POST',
    url: '/api/tokens',
    cookies: { pb_session: admin },
    payload: { name: `scheduler ${Math.random()}`, permissions },
  });
  return made.json();
}

const asToken = (token: string, method: 'GET' | 'PUT' | 'DELETE', url: string, payload?: object) =>
  t.app.inject({
    method,
    url,
    headers: { authorization: `Bearer ${token}` },
    ...(payload === undefined ? {} : { payload }),
  });
const asSession = (
  session: string,
  method: 'GET' | 'PUT' | 'DELETE',
  url: string,
  payload?: object,
) =>
  t.app.inject({
    method,
    url,
    cookies: { pb_session: session },
    ...(payload === undefined ? {} : { payload }),
  });

const longest = { name: 'Longest plate first', imagines: true };

describe('outside schedulers (rethink spec 11.6h)', () => {
  it('a token with only scheduler.decide registers one, and reads no printer', async () => {
    const { token } = await tokenWith(['scheduler.decide']);
    const registered = await asToken(token, 'PUT', '/api/schedulers/longest-plate-first', longest);
    expect(registered.statusCode).toBe(200);
    expect(registered.json()).toMatchObject({
      id: 'longest-plate-first',
      name: 'Longest plate first',
      builtIn: false,
      imagines: true,
    });
    expect((await asToken(token, 'GET', '/api/printers')).statusCode).toBe(403);
    const listed = (await asSession(operator, 'GET', '/api/schedulers')).json().schedulers;
    expect(listed.map((one: { id: string; builtIn: boolean }) => [one.id, one.builtIn])).toEqual([
      ['player', true],
      ['longest-plate-first', false],
    ]);
  });

  it('keeps the id with its token until that token is revoked', async () => {
    const first = await tokenWith(['scheduler.decide']);
    const second = await tokenWith(['scheduler.decide']);
    expect(
      (await asToken(first.token, 'PUT', '/api/schedulers/round-robin', longest)).statusCode,
    ).toBe(200);
    const taken = await asToken(second.token, 'PUT', '/api/schedulers/round-robin', longest);
    expect(taken.statusCode).toBe(409);
    expect(taken.json().code).toBe('scheduler_taken');
    await asSession(admin, 'DELETE', `/api/tokens/${first.id}`);
    expect(
      (await asToken(second.token, 'PUT', '/api/schedulers/round-robin', longest)).statusCode,
    ).toBe(200);
  });

  it('refuses a session, a token without the permission and the id of the player', async () => {
    const without = await tokenWith(['printers.view']);
    expect((await asToken(without.token, 'PUT', '/api/schedulers/tabby', longest)).statusCode).toBe(
      403,
    );
    const session = await asSession(admin, 'PUT', '/api/schedulers/tabby', longest);
    expect(session.statusCode).toBe(400);
    expect(session.json().code).toBe('token_needed');
    const { token } = await tokenWith(['scheduler.decide']);
    expect((await asToken(token, 'PUT', '/api/schedulers/player', longest)).statusCode).toBe(400);
    expect((await asToken(token, 'PUT', '/api/schedulers/Not%20an%20id', longest)).statusCode).toBe(
      400,
    );
  });

  it('a queue names its scheduler; removing the scheduler moves its queues to the player', async () => {
    const { token } = await tokenWith(['scheduler.decide']);
    await asToken(token, 'PUT', '/api/schedulers/night-owl', longest);
    const locations = (await asSession(admin, 'GET', '/api/locations')).json();
    const queuesUrl = `/api/locations/${locations[0].id}/queues`;
    const queues = (await asSession(admin, 'GET', queuesUrl)).json();
    const manual = queues.find((queue: { preset: string }) => queue.preset === 'manual');
    const night = queues.find((queue: { preset: string }) => queue.preset === 'night');
    expect(night.schedulerId).toBe('player');
    const set = await asSession(admin, 'PUT', `/api/queues/${night.id}/scheduler`, {
      schedulerId: 'night-owl',
    });
    expect(set.statusCode).toBe(200);
    expect(set.json().schedulerId).toBe('night-owl');
    // Manual takes no other change, but its scheduler is a person's choice like any queue's.
    expect(
      (
        await asSession(admin, 'PUT', `/api/queues/${manual.id}/scheduler`, {
          schedulerId: 'night-owl',
        })
      ).statusCode,
    ).toBe(200);
    const unknown = await asSession(admin, 'PUT', `/api/queues/${night.id}/scheduler`, {
      schedulerId: 'nobody-here',
    });
    expect(unknown.statusCode).toBe(400);
    expect(unknown.json().code).toBe('unknown_scheduler');
    // An operator lays out rows but does not change a location's queues.
    expect(
      (
        await asSession(operator, 'PUT', `/api/queues/${night.id}/scheduler`, {
          schedulerId: 'player',
        })
      ).statusCode,
    ).toBe(403);
    expect((await asSession(operator, 'DELETE', '/api/schedulers/night-owl')).statusCode).toBe(204);
    const after = (await asSession(admin, 'GET', queuesUrl)).json();
    expect(after.every((queue: { schedulerId: string }) => queue.schedulerId === 'player')).toBe(
      true,
    );
  });
});
