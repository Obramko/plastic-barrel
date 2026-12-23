import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let admin: string;
let operator: string;
let viewer: string;
let nobody: string;
let catRoom: string;
let barsik: string;
let murka: string;
const heard: string[] = [];

beforeAll(async () => {
  t = await createTestApp();
  await t.accounts.createRole('guests', {
    labels: { en: 'Guests' },
    permissions: ['printers.view'],
  });
  await t.accounts.createRole('planners', {
    labels: { en: 'Planners' },
    permissions: ['presence.view'],
  });
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('barsik', 'roar-roar', ['operator']);
  await t.createUser('murka', 'meow-meow', ['planners']);
  await t.createUser('ginger', 'mew-mew-mew', ['guests']);
  admin = await t.login('whiskers', 'purr-purr');
  operator = await t.login('barsik', 'roar-roar');
  viewer = await t.login('murka', 'meow-meow');
  nobody = await t.login('ginger', 'mew-mew-mew');
  catRoom = (await t.locations.default()).id;
  const users = await t.database.db.selectFrom('users').select(['id', 'username']).execute();
  const idOf = (name: string) => users.find((user) => user.username === name)?.id ?? '';
  barsik = idOf('barsik');
  murka = idOf('murka');
  t.hooks.queueChanged.tapPromise('test', async ({ queueId }) => {
    heard.push(queueId);
  });
});

afterAll(async () => {
  await t?.close();
});

beforeEach(async () => {
  await t.database.db.deleteFrom('queues').where('preset', 'is', null).execute();
  await t.database.db.deleteFrom('teams').execute();
  heard.length = 0;
});

const send = (
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  session: string,
  payload?: unknown,
) =>
  t.app.inject({
    method,
    url,
    cookies: { pb_session: session },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });

const only = (teamIds: string[], userIds: string[] = []) => ({
  type: 'group',
  op: 'and',
  not: false,
  children: [{ type: 'only', not: false, userIds, teamIds }],
});

async function evening(): Promise<string> {
  const made = await send('POST', '/api/teams', admin, { name: 'Evening', userIds: [barsik] });
  expect(made.statusCode).toBe(201);
  return made.json().id;
}

describe('team routes', () => {
  it('an admin makes, changes and deletes a team; an operator only reads', async () => {
    const id = await evening();
    const body = { name: 'Night', userIds: [barsik] };
    expect((await send('POST', '/api/teams', operator, body)).statusCode).toBe(403);
    expect((await send('PATCH', `/api/teams/${id}`, operator, body)).statusCode).toBe(403);
    expect((await send('DELETE', `/api/teams/${id}`, operator)).statusCode).toBe(403);
    expect((await send('GET', '/api/teams', operator)).json()).toEqual([
      { id, name: 'Evening', userIds: [barsik], queues: [] },
    ]);
    expect((await send('GET', '/api/teams', nobody)).statusCode).toBe(403);
    expect((await send('DELETE', `/api/teams/${id}`, admin)).statusCode).toBe(204);
    expect((await send('GET', '/api/teams', admin)).json()).toEqual([]);
  });

  it('refuses a taken name, nobody, and a team it does not have', async () => {
    const id = await evening();
    const taken = await send('POST', '/api/teams', admin, { name: 'evening', userIds: [murka] });
    expect([taken.statusCode, taken.json().code]).toEqual([409, 'team_exists']);
    const empty = await send('PATCH', `/api/teams/${id}`, admin, { userIds: [] });
    expect(empty.statusCode).toBe(400);
    const blank = await send('POST', '/api/teams', admin, { name: '  ', userIds: [murka] });
    expect(blank.statusCode).toBe(400);
    const gone = await send('DELETE', `/api/teams/${crypto.randomUUID()}`, admin);
    expect([gone.statusCode, gone.json().code]).toEqual([404, 'team_not_found']);
  });

  it('a queue names a team, and a change to the team tells the queue', async () => {
    const id = await evening();
    const made = await send('POST', '/api/queues', admin, {
      owner: { kind: 'location', id: catRoom },
      name: 'Late',
      conditions: only([id]),
    });
    expect(made.statusCode).toBe(201);
    const queue = made.json();
    expect(queue.conditions).toEqual(only([id]));
    expect(queue.teams).toEqual([{ id, name: 'Evening', userIds: [barsik] }]);
    heard.length = 0;

    const renamed = await send('PATCH', `/api/teams/${id}`, admin, { name: 'Evening staff' });
    expect(renamed.json()).toMatchObject({ name: 'Evening staff', userIds: [barsik] });
    expect(renamed.json().queues).toMatchObject([{ id: queue.id, name: 'Late' }]);
    const both = await send('PATCH', `/api/teams/${id}`, admin, { userIds: [barsik, murka] });
    expect(both.json().name).toBe('Evening staff');
    expect(heard).toEqual([queue.id, queue.id]);
    // Someone who may not see queues sees the team without them.
    expect((await send('GET', '/api/teams', viewer)).json()[0].queues).toEqual([]);

    heard.length = 0;
    expect((await send('DELETE', `/api/teams/${id}`, admin)).statusCode).toBe(204);
    expect(heard).toEqual([queue.id]);
    const after = (await send('GET', `/api/locations/${catRoom}/queues`, admin))
      .json()
      .find((one: { id: string }) => one.id === queue.id);
    expect(after.conditions.children[0].userIds.toSorted()).toEqual([barsik, murka].toSorted());
    expect(after.conditions.children[0].teamIds).toBeUndefined();
    expect(after.teams).toEqual([]);
  });

  it('refuses a queue that names a team deleted since', async () => {
    const id = await evening();
    await send('DELETE', `/api/teams/${id}`, admin);
    const refused = await send('POST', '/api/queues', admin, {
      owner: { kind: 'location', id: catRoom },
      name: 'Late',
      conditions: only([id]),
    });
    expect([refused.statusCode, refused.json().code]).toEqual([400, 'unknown_team']);
  });
});
