import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type PrintFarm, printFarm } from './print-test-support.ts';

let farm: PrintFarm;
let admin: string;

beforeAll(async () => {
  farm = await printFarm();
  await farm.t.createUser('barsik', 'purr-purr-purr', ['admin']);
  await farm.t.createUser('ginger', 'mew-mew-mew', ['operator']);
  admin = await farm.t.login('barsik', 'purr-purr-purr');
});

afterAll(async () => {
  await farm?.close();
});

async function send(method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) {
  const response = await farm.t.app.inject({
    method,
    url,
    cookies: { pb_session: admin },
    ...(payload === undefined ? {} : { payload }),
  });
  expect(response.statusCode, response.body).toBeLessThan(300);
  return response.json();
}

describe('a team in who is on shift (teams spec)', () => {
  it('changes what a printer starts as soon as the team changes', async () => {
    const users = await farm.t.database.db.selectFrom('users').select(['id', 'username']).execute();
    const idOf = (name: string) => users.find((user) => user.username === name)?.id ?? '';
    const locationId = (await farm.t.locations.default()).id;
    const now = farm.t.clock.now().getTime();
    await send('POST', '/api/presence/changes', {
      kind: 'coming',
      locationId,
      from: new Date(now).toISOString(),
      to: new Date(now + 20 * 3_600_000).toISOString(),
    });
    const whiskers = await farm.addPrinter('Whiskers');
    const plate = await farm.plateOf('Wand handles x4');
    const evening = await send('POST', '/api/teams', {
      name: 'Evening',
      userIds: [idOf('ginger')],
    });
    const queue = await send('POST', '/api/queues', {
      owner: { kind: 'printer', id: whiskers.id },
      name: 'Without the evening',
      conditions: {
        type: 'group',
        op: 'and',
        not: false,
        children: [{ type: 'noneOf', not: false, userIds: [], teamIds: [evening.id] }],
      },
    });
    await farm.t.queues.addRow(
      queue.id,
      { plateIds: [plate.id], targets: { [farm.handle]: 8 }, rules: {} },
      { newAt: 1 },
    );
    await farm.t.farm.setMode(whiskers.id, 'auto');
    const next = async () =>
      (await send('GET', `/api/printers/${whiskers.id}/next-row?asIfOn=true`)).decision;
    expect(await next()).toMatchObject({ kind: 'start', start: { queue: { id: queue.id } } });

    await send('PATCH', `/api/teams/${evening.id}`, { userIds: [idOf('ginger'), idOf('barsik')] });
    const held = await next();
    expect(held.kind).toBe('nothing');
    const passed = held.passedOver.find(
      (one: { queue: { id: string } }) => one.queue.id === queue.id,
    );
    expect(passed.why).toBe('conditions');
    expect(passed.tried.teams).toMatchObject([{ id: evening.id, name: 'Evening' }]);

    await send('PATCH', `/api/teams/${evening.id}`, { userIds: [idOf('ginger')] });
    expect((await next()).kind).toBe('start');
  });
});
