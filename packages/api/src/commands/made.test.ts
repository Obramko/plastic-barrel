import type { Draft } from '@plastic-barrel/core';
import { type SeededCatalog, seedCatalog } from '@plastic-barrel/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';
import { setPartsMade } from './made.ts';
import { chatPerson, chosen, commandContext, labels } from './test-support.ts';

const ALL = ['catalog.view', 'orders.view', 'orders.manage'];

let t: TestApp;
let seeded: SeededCatalog;
let admin: string;
let socks: string;

type MadeDraft = Extract<Draft, { action: 'set_parts_made' }>;
const said = (count: number, change: Partial<MadeDraft> = {}): MadeDraft => ({
  action: 'set_parts_made',
  part: { words: 'handles', names: [] },
  count,
  mode: 'set',
  order: null,
  ...change,
});
const ctx = (permissions = ALL, own = '') =>
  commandContext({ t }, chatPerson(socks, permissions), { own });
const send = async (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) => {
  const answer = await t.app.inject({
    method,
    url,
    cookies: { pb_session: admin },
    ...(payload === undefined ? {} : { payload }),
  });
  if (answer.statusCode >= 300) throw new Error(`${method} ${url}: ${answer.body}`);
  return answer.json();
};

/** An order for handles, some of them made. */
async function order(name: string, count: number, made: number): Promise<string> {
  const { id } = await send('POST', '/api/orders', {
    name,
    deadline: null,
    target: { kind: 'part', partId: seeded.parts.handle, count },
    parts: [],
  });
  await send('PATCH', `/api/orders/${id}`, { made: { [seeded.parts.handle]: made } });
  return id;
}
const read = async (id: string) => {
  const { state, needs } = await send('GET', `/api/orders/${id}`);
  return [state, needs[0].made];
};
const text = (resolution: { kind: string }) =>
  'text' in resolution ? (resolution.text as string) : '';

beforeAll(async () => {
  t = await createTestApp();
  seeded = await seedCatalog(t.database.db, t.files);
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  socks = (await t.createUser('socks', 'meow-meow', ['operator'])).id;
  admin = await t.login('whiskers', 'purr-purr');
}, 60_000);

afterAll(async () => {
  await t?.close();
});

beforeEach(async () => {
  await t.database.db.updateTable('orders').set({ state: 'cancelled' }).execute();
});

describe('a counted number of parts', () => {
  it('sets the total, shows both numbers, and puts the old one back', async () => {
    const id = await order('Holiday wands', 100, 40);
    const input = await setPartsMade.start(said(37), ctx());
    const card = await setPartsMade.resolve(input, ctx());
    expect(text(card)).toBe('Handle made for “Holiday wands”: was 40, will be 37.');
    expect(labels(card)).toEqual([['Save', 'Add 37 instead', 'No']]);
    const result = await setPartsMade.run(input, 'run', ctx());
    expect(result).toMatchObject({
      state: 'done',
      text: 'Saved. Handle made for “Holiday wands”: 37.',
      undo: 'Put 40 back',
    });
    expect(await read(id)).toEqual(['active', 37]);
    expect(await setPartsMade.undo?.(result.outcome, ctx())).toMatchObject({ state: 'done' });
    expect(await read(id)).toEqual(['active', 40]);
  });

  it('adds “37 more”, and offers the other meaning', async () => {
    await order('Holiday wands', 100, 40);
    const input = await setPartsMade.start(said(37, { mode: 'add' }), ctx());
    const card = await setPartsMade.resolve(input, ctx());
    expect(text(card)).toMatch(/was 40, will be 77\.$/);
    expect(labels(card)).toEqual([['Save', '37 in all', 'No']]);
    expect(text(await setPartsMade.resolve(chosen(input, card, '37 in all'), ctx()))).toMatch(
      /was 40, will be 37\.$/,
    );
  });

  it('leaves a number alone that changed since', async () => {
    const id = await order('Holiday wands', 100, 40);
    const input = await setPartsMade.start(said(37), ctx());
    const { outcome } = await setPartsMade.run(input, 'run', ctx());
    await send('PATCH', `/api/orders/${id}`, { made: { [seeded.parts.handle]: 45 } });
    expect(await setPartsMade.undo?.(outcome, ctx())).toMatchObject({
      state: 'failed',
      text: 'The number has changed since, it is 45 now. It stays.',
    });
    expect(await read(id)).toEqual(['active', 45]);
  });

  it('warns that the order will be done, or open again', async () => {
    const id = await order('Holiday wands', 40, 30);
    const full = await setPartsMade.start(said(40), ctx());
    expect(text(await setPartsMade.resolve(full, ctx()))).toMatch(/\nThe order will be done\.$/);
    await setPartsMade.run(full, 'run', ctx());
    expect(await read(id)).toEqual(['done', 40]);

    const less = await setPartsMade.start(said(37), ctx());
    expect(text(await setPartsMade.resolve(less, ctx()))).toBe(
      'Handle made for “Holiday wands”: was 40, will be 37.\nThe order is done and will open again.',
    );
  });

  it('asks which order when several have the part, paused ones too', async () => {
    const wands = await order('Holiday wands', 100, 40);
    await order('Spare wands', 50, 5);
    await send('POST', `/api/orders/${wands}/pause`);
    const input = await setPartsMade.start(said(37), ctx());
    const ask = await setPartsMade.resolve(input, ctx());
    expect(ask).toMatchObject({ kind: 'ask', text: 'Handle, 37: which order is it for?' });
    expect(labels(ask)).toEqual([['Spare wands, now 5'], ['Holiday wands, now 40'], ['Cancel']]);
    const card = await setPartsMade.resolve(chosen(input, ask, 'Spare wands, now 5'), ctx());
    expect(text(card)).toMatch(/“Spare wands”: was 5/);
  });

  it('says that no order has the part', async () => {
    const input = await setPartsMade.start(said(37), ctx());
    expect(await setPartsMade.resolve(input, ctx())).toEqual({
      kind: 'refuse',
      text: 'No open order has Handle, and none done in the last 30 days had it. Nothing changes.',
    });
  });

  it('says who may, when this person may not', async () => {
    await order('Holiday wands', 100, 40);
    const may = ctx(ALL.filter((one) => one !== 'orders.manage'));
    const input = await setPartsMade.start(said(37), may);
    expect(await setPartsMade.resolve(input, may)).toEqual({
      kind: 'refuse',
      text: 'You may not do this: it takes the permission “Manage orders”. These people have it: whiskers.',
    });
  });
});
