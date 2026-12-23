import type { Draft, WorkThing } from '@plastic-barrel/core';
import { type SeededCatalog, seedCatalog } from '@plastic-barrel/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';
import { pausePrint } from './prints.ts';
import { chatPerson, chosen, commandContext, labels, stepOf } from './test-support.ts';
import { pauseWork, resumeWork } from './work.ts';

const ALL = [
  'printers.view',
  'catalog.view',
  'orders.view',
  'queues.view',
  'queues.rows',
  'queues.manage',
  'orders.manage',
];

let t: TestApp;
let seeded: SeededCatalog;
let admin: string;
let socks: string;
let catRoom: string;

const named = (words: string) => ({ words, names: [] });
const thing = (what: string, queue: string | null = null): WorkThing => ({
  what: named(what),
  queue: queue === null ? null : named(queue),
});
const pausing = (until: string | null, ...things: WorkThing[]) =>
  ({ action: 'pause_work', things, until }) as Extract<Draft, { action: 'pause_work' }>;
const resuming = (...things: WorkThing[]) =>
  ({ action: 'resume_work', things }) as Extract<Draft, { action: 'resume_work' }>;
const ctx = (permissions = ALL, timeZone = 'Europe/Berlin') => ({
  ...commandContext({ t }, chatPerson(socks, permissions)),
  timeZone,
});

const send = async (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) => {
  const answer = await t.app.inject({
    method,
    url,
    cookies: { pb_session: admin },
    ...(payload === undefined ? {} : { payload }),
  });
  if (answer.statusCode >= 300) throw new Error(`${method} ${url}: ${answer.body}`);
  return answer.body === '' ? null : answer.json();
};
const pauses = async () => (await send('GET', '/api/pauses')).pauses;
const text = (resolution: { kind: string }) =>
  'text' in resolution ? (resolution.text as string) : '';

beforeAll(async () => {
  t = await createTestApp();
  seeded = await seedCatalog(t.database.db, t.files);
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  socks = (await t.createUser('socks', 'meow-meow', ['operator'])).id;
  admin = await t.login('whiskers', 'purr-purr');
  catRoom = (await t.locations.default()).id;
  await send('PUT', '/api/settings/farm', { schedulerMode: 'off' });
}, 60_000);

afterAll(async () => {
  await t?.close();
});

beforeEach(async () => {
  await t.database.db.deleteFrom('pauses').execute();
  await t.database.db.deleteFrom('queue_rows').execute();
  await t.database.db.updateTable('orders').set({ state: 'cancelled' }).execute();
});

describe('pausing work', () => {
  it('pauses a part in every queue until the start of a day of the person', async () => {
    // The test clock stands on Monday 26 October 2026.
    const input = await pauseWork.start(pausing('2026-10-30', thing('handles')), ctx());
    const card = await pauseWork.resolve(input, ctx());
    expect(text(card)).toBe(
      'Pause Handle in every queue until Fri 30 Oct, 00:00?\nWhat prints now is finished.',
    );
    expect(labels(card)).toEqual([['Pause', 'No']]);
    const result = await pauseWork.run(input, 'run', ctx());
    expect(result).toMatchObject({
      state: 'done',
      text: 'Paused until Fri 30 Oct, 00:00: Handle in every queue.',
      undo: 'Resume',
    });
    // Midnight in Berlin, already on winter time.
    expect(await pauses()).toMatchObject([
      { kind: 'part', targetId: seeded.parts.handle, until: '2026-10-29T23:00:00.000Z' },
    ]);
    expect(await pauseWork.undo?.(result.outcome, ctx())).toMatchObject({
      state: 'done',
      text: 'Goes on: Handle in every queue.',
    });
    expect(await pauses()).toEqual([]);
  });

  it('pauses only the row when a queue is named with the part', async () => {
    const queues = await send('GET', `/api/locations/${catRoom}/queues`);
    const night = queues.find(({ preset }: { preset: string }) => preset === 'night');
    const row = await send('POST', `/api/queues/${night.id}/rows`, {
      plateIds: [seeded.plates.handles],
      targets: { [seeded.parts.handle]: 8 },
      rules: {},
      group: { newAt: 1 },
    });
    const input = await pauseWork.start(pausing(null, thing('handles', 'night')), ctx());
    expect(text(await pauseWork.resolve(input, ctx()))).toMatch(/^Pause Handle in Night\?/);
    await pauseWork.run(input, 'run', ctx());
    expect(await pauses()).toMatchObject([{ kind: 'row', targetId: row.id, until: null }]);

    const none = await pauseWork.start(pausing(null, thing('handles', 'day')), ctx());
    expect(await pauseWork.resolve(none, ctx())).toEqual({
      kind: 'refuse',
      text: 'Day has no Handle.',
    });
  });

  it('says that an order waits without an end', async () => {
    const order = await send('POST', '/api/orders', {
      name: 'Holiday toys',
      deadline: null,
      target: { kind: 'part', partId: seeded.parts.handle, count: 20 },
      parts: [],
    });
    const input = await pauseWork.start(pausing('2026-10-30', thing('holiday toys')), ctx());
    const card = await pauseWork.resolve(input, ctx());
    expect(text(card)).toBe(
      'Pause the order “Holiday toys”?\nWhat prints now is finished.\nAn order waits until someone resumes it, without an end.',
    );
    const result = await pauseWork.run(input, 'run', ctx());
    const state = async () =>
      (await send('GET', '/api/orders')).find(({ id }: { id: string }) => id === order.id).state;
    expect(await state()).toBe('paused');
    await pauseWork.undo?.(result.outcome, ctx());
    expect(await state()).toBe('active');

    // A pause somebody set later is another one, so the old button leaves it.
    t.clock.advance(60_000);
    await send('POST', `/api/orders/${order.id}/pause`);
    expect(await pauseWork.undo?.(result.outcome, ctx())).toMatchObject({
      state: 'failed',
      text: 'That pause is over already: the order “Holiday toys”.',
    });
    expect(await state()).toBe('paused');
  });

  it('names what the farm refused to pause or to let go', async () => {
    const both = [thing('handle'), thing('feather clip a')];
    const refusing = (id: string) => {
      const at = ctx();
      const act: typeof at.act = async (request) =>
        request.url.endsWith(id) ? { status: 409, body: {} } : at.act(request);
      return { ...at, act };
    };
    const { handle } = seeded.parts;
    const input = await pauseWork.start(pausing(null, ...both), ctx());
    const paused = await pauseWork.run(input, 'run', refusing(handle));
    expect(paused).toMatchObject({ state: 'done' });
    expect(paused.text).toMatch(
      /^Paused: Feather clip A[^\n]*\.\nThis did not work, something at the farm changed: Handle in every queue\.$/,
    );
    await pauseWork.run(input, 'run', ctx());
    const all = await resumeWork.start(resuming(...both), ctx());
    const gone = await resumeWork.run(all, 'run', refusing(handle));
    expect(gone.text).toMatch(
      /^Goes on: Feather clip A[^\n]*\.\nThis did not work, .*: Handle in every queue\.$/,
    );
  });

  it('asks what a word means when several things have it', async () => {
    const input = await pauseWork.start(pausing(null, thing('mouse')), ctx());
    const ask = await pauseWork.resolve(input, ctx());
    expect(ask).toMatchObject({ kind: 'ask', text: '“mouse” fits several. What to pause?' });
    expect(labels(ask)).toEqual([
      ['Laser mouse (part)'],
      ['Laser mouse (product)'],
      ['Something else', 'Cancel'],
    ]);
    const card = await pauseWork.resolve(chosen(input, ask, 'Laser mouse (product)'), ctx());
    expect(text(card)).toMatch(/^Pause everything for Laser mouse\?/);
  });

  it('asks when the word is also a printer, and turns to its print', async () => {
    const mouse = await t.printers.create({
      name: 'Handle',
      adapter: 'moonraker',
      baseUrl: 'http://127.0.0.1:1',
      apiKey: 'cat-key',
      profileId: seeded.printerProfileId,
    });
    await t.farm.reload(mouse.id);
    try {
      const input = await pauseWork.start(pausing(null, thing('handle')), ctx());
      const ask = await pauseWork.resolve(input, ctx());
      expect(labels(ask)).toEqual([
        ['Handle (part)'],
        ['The print on Handle'],
        ['Something else', 'Cancel'],
      ]);
      expect(stepOf(ask, 'The print on Handle')).toEqual({
        do: 'become',
        draft: { action: 'pause_print', printers: [{ words: 'Handle', names: [] }] },
        patch: { work: null },
      });
    } finally {
      await t.printers.archive(mouse.id, { at: t.clock.now() });
      await t.farm.reload(mouse.id);
    }
  });

  it('asks each target for its own permission', async () => {
    const rowsOnly = ctx(ALL.filter((one) => one !== 'queues.manage' && one !== 'orders.manage'));
    const night = await pauseWork.start(pausing(null, thing('night')), rowsOnly);
    expect(await pauseWork.resolve(night, rowsOnly)).toEqual({
      kind: 'refuse',
      text: 'You may not do this: it takes the permission “Manage queues”.',
    });
    const part = await pauseWork.start(pausing(null, thing('handle')), rowsOnly);
    expect(await pauseWork.resolve(part, rowsOnly)).toMatchObject({ kind: 'card' });
  });

  it('refuses a time that has passed', async () => {
    const input = await pauseWork.start(pausing('2026-10-01', thing('handle')), ctx());
    expect(await pauseWork.resolve(input, ctx())).toEqual({
      kind: 'refuse',
      text: 'Thu 1 Oct, 00:00 has already passed.',
    });
  });
});

describe('resuming work', () => {
  it('finds what is paused, asks first, and does not take back a pause set since', async () => {
    const pause = await pauseWork.start(pausing(null, thing('handle')), ctx());
    const done = await pauseWork.run(pause, 'run', ctx());
    const input = await resumeWork.start(resuming(thing('handles')), ctx());
    const card = await resumeWork.resolve(input, ctx());
    expect(text(card)).toBe('Go on with Handle in every queue?');
    expect(labels(card)).toEqual([['Resume', 'No']]);
    expect(await resumeWork.run(input, 'run', ctx())).toMatchObject({
      state: 'done',
      text: 'Goes on: Handle in every queue.',
    });
    expect(await pauses()).toEqual([]);

    t.clock.advance(60_000);
    await send('PUT', `/api/pauses/part/${seeded.parts.handle}`, { until: null });
    expect(await pauseWork.undo?.(done.outcome, ctx())).toMatchObject({ state: 'failed' });
    expect(await pauses()).toHaveLength(1);
  });

  it('says so when nothing of it is paused', async () => {
    const input = await resumeWork.start(resuming(thing('handles')), ctx());
    expect(await resumeWork.resolve(input, ctx())).toEqual({
      kind: 'refuse',
      text: 'Handle in every queue: not paused.',
    });
  });
});

describe('a name that a printer and work share', () => {
  it('is asked about when a message was taken for the print', async () => {
    const twin = await t.printers.create({
      name: 'Handle',
      adapter: 'moonraker',
      baseUrl: 'http://127.0.0.1:1',
      apiKey: 'cat-key',
      profileId: seeded.printerProfileId,
    });
    await t.farm.reload(twin.id);
    try {
      const may = ctx([...ALL, 'prints.pause']);
      const input = await pausePrint.start(
        { action: 'pause_print', printers: [named('handle')] },
        may,
      );
      const ask = await pausePrint.resolve(input, may);
      expect(labels(ask)).toEqual([['The print on Handle'], ['Handle (part)'], ['Cancel']]);
      const step = stepOf(ask, 'Handle (part)');
      if (step.do !== 'become' || step.draft.action !== 'pause_work') throw new Error('no work');
      const work = { ...(await pauseWork.start(step.draft, may)), ...step.patch };
      expect(await pauseWork.resolve(work, may)).toMatchObject({ kind: 'card' });
    } finally {
      await t.printers.archive(twin.id, { at: t.clock.now() });
      await t.farm.reload(twin.id);
    }
  });
});
