import { type SeededCatalog, seedCatalog } from '@plastic-barrel/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let operator: string;
let starter: string;
let viewer: string;
let seeded: SeededCatalog;
let day: string;

beforeAll(async () => {
  t = await createTestApp();
  await t.accounts.createRole('starters', {
    labels: { en: 'Starters' },
    permissions: ['prints.start', 'printers.view'],
  });
  await t.createUser('tiger', 'roar-roar', ['operator']);
  await t.createUser('ginger', 'mew-mew-mew', ['starters']);
  await t.createUser('socks', 'meow-meow', ['viewer']);
  operator = await t.login('tiger', 'roar-roar');
  starter = await t.login('ginger', 'mew-mew-mew');
  viewer = await t.login('socks', 'meow-meow');
  seeded = await seedCatalog(t.database.db, t.files);
  const location = (await t.locations.default()).id;
  const found = (await t.queues.list({ kind: 'location', id: location })).find(
    (queue) => queue.preset === 'day',
  );
  if (found === undefined) throw new Error('no Day');
  day = found.id;
});

afterAll(async () => {
  await t?.close();
});

const preview = (queueId: string, session: string) =>
  t.app.inject({
    method: 'POST',
    url: `/api/queues/${queueId}/rows/preview`,
    cookies: { pb_session: session },
    payload: {
      rows: [{ plateIds: [seeded.plates.handles], targets: { [seeded.parts.handle]: 10 } }],
    },
  });

describe('the forecast of rows for a queue', () => {
  it('counts the plates and hours of wand handles put into Day, without an order', async () => {
    const answer = await preview(day, operator);
    expect(answer.statusCode).toBe(200);
    // 10 handles on plates of 4: 3 plates of 2 hours.
    expect(answer.json()).toMatchObject({ plates: 3, printS: 6 * 3600 });
    expect(answer.json()).toHaveProperty('startsAt');
    expect(answer.json()).toHaveProperty('endsAt');
  });

  it('adds nothing to the queue', async () => {
    await preview(day, operator);
    expect((await t.queues.get(day)).rows).toEqual([]);
  });

  it('answers who may add rows to that queue only', async () => {
    expect((await preview(day, starter)).statusCode).toBe(403);
    expect((await preview(day, viewer)).statusCode).toBe(403);
  });

  it('says so for a queue the farm does not know', async () => {
    const answer = await preview('6f0d3a5e-9a43-4c41-9d5c-2b8a7e1c0f11', operator);
    expect(answer.statusCode).toBe(404);
    expect(answer.json()).toMatchObject({ code: 'queue_not_found' });
  });
});
