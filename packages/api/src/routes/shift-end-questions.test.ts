import type { SchedulerInput, ShiftEndView } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let ann: string;
let annId: string;
let bob: string;
let bobId: string;
let farmId: string;
let extensionToken: string;

const hours = (n: number) => new Date(t.clock.now().getTime() + n * 3_600_000);

/**
 * A decision run in which Ann's end is open, five hours from now, with Mittens depending on it: too
 * early for a chat to ask with the default lead of three hours.
 */
function runFor(userId: string, endIn = 5) {
  const view: ShiftEndView = {
    userId,
    locationId: farmId,
    earliestEnd: hours(endIn),
    latestEnd: hours(8),
    dependent: ['mittens'],
    choices: [
      { until: hours(endIn), printerIds: [] },
      { until: hours(6), printerIds: ['mittens'] },
    ],
    waitsUntil: null,
  };
  const input = {
    zones: { [farmId]: 'UTC' },
    printers: [],
    plates: [],
  } as unknown as SchedulerInput;
  return t.shiftEnds.update([view], new Map(), input, 'shadow');
}

const call = (
  method: 'GET' | 'POST',
  url: string,
  auth: { session?: string; token?: string },
  body?: object,
) =>
  t.app.inject({
    method,
    url,
    ...(auth.session === undefined ? {} : { cookies: { pb_session: auth.session } }),
    ...(auth.token === undefined ? {} : { headers: { authorization: `Bearer ${auth.token}` } }),
    ...(body === undefined ? {} : { payload: body }),
  });

async function link(session: string, address: string) {
  const code = await call('POST', '/api/channel-links/codes', { session }, { channel: 'telegram' });
  const redeemed = await call(
    'POST',
    '/api/channel-links/redeem',
    { token: extensionToken },
    { channel: 'telegram', address, code: code.json().code, chatKind: 'private' },
  );
  expect(redeemed.statusCode).toBe(200);
}

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  annId = (await t.createUser('ann', 'purr-purr', ['operator'])).id;
  bobId = (await t.createUser('bob', 'purr-purr', ['operator'])).id;
  const admin = await t.login('whiskers', 'purr-purr');
  ann = await t.login('ann', 'purr-purr');
  bob = await t.login('bob', 'purr-purr');
  farmId = (await t.locations.list())[0]?.id ?? '';
  extensionToken = (
    await call(
      'POST',
      '/api/tokens',
      { session: admin },
      { name: 'telegram', permissions: ['channels.link'] },
    )
  ).json().token;
  await link(ann, '4001');
});

afterAll(async () => {
  await t?.close();
});

describe('the question until when (shift-end spec 7, 8)', () => {
  it('shows Ann her open question, and nobody else', async () => {
    await runFor(annId);
    const mine = await call('GET', '/api/presence/shift-end', { session: ann });
    expect(mine.statusCode).toBe(200);
    expect(mine.json().questions).toMatchObject([
      {
        location: { id: farmId },
        timeZone: 'UTC',
        choices: [{ until: hours(5).toISOString() }, { until: hours(6).toISOString() }],
        askedAt: null,
        answer: null,
      },
    ]);
    expect((await call('GET', '/api/presence/shift-end', { session: bob })).json()).toEqual({
      questions: [],
    });
  });

  it('lists only questions a chat asked in the channel feed', async () => {
    const url = '/api/channel-links/shift-end-questions?channel=telegram';
    expect((await call('GET', url, { token: extensionToken })).json()).toEqual([]);
  });

  it('refuses a time without until, and an answer where there is no question', async () => {
    const url = '/api/presence/shift-end/answer';
    const bare = await call('POST', url, { session: ann }, { locationId: farmId, answer: 'time' });
    expect(bare.statusCode).toBe(400);
    const none = await call(
      'POST',
      url,
      { session: bob },
      { locationId: farmId, answer: 'unknown' },
    );
    expect(none.statusCode).toBe(404);
    expect(none.json().code).toBe('question_not_found');
  });

  it('takes an answer from the chat as Ann, records bot and closes the question', async () => {
    const until = hours(6).toISOString();
    const answered = await call(
      'POST',
      '/api/channel-links/telegram/4001/shift-end',
      { token: extensionToken },
      { locationId: farmId, answer: 'time', until },
    );
    expect(answered.statusCode).toBe(204);
    expect((await call('GET', '/api/presence/shift-end', { session: ann })).json()).toEqual({
      questions: [],
    });
    const [change] = await t.schedules.changes(farmId, hours(-1));
    expect(change).toMatchObject({ kind: 'stay_until', userId: annId, until: hours(6) });
    const stored = await t.database.db
      .selectFrom('presence_changes')
      .select('via')
      .where('id', '=', change?.id ?? '')
      .executeTakeFirst();
    expect(stored?.via).toBe('bot');
    const unknownChat = await call(
      'POST',
      '/api/channel-links/telegram/4999/shift-end',
      { token: extensionToken },
      { locationId: farmId, answer: 'unknown' },
    );
    expect(unknownChat.statusCode).toBe(404);
  });

  it('lists Bob in the feed once a chat asked him, with the wait', async () => {
    await link(bob, '4002');
    await runFor(bobId, 2);
    const feed = (
      await call('GET', '/api/channel-links/shift-end-questions?channel=telegram', {
        token: extensionToken,
      })
    ).json();
    expect(feed).toMatchObject([
      {
        address: '4002',
        language: 'en',
        question: { asks: 1, waiting: [{ id: 'mittens' }], answer: null, outcome: null },
      },
    ]);
    expect(feed[0].question.askedAt).toBe(t.clock.now().toISOString());
  });
});
