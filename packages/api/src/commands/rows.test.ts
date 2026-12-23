import { Readable } from 'node:stream';
import type { Draft } from '@plastic-barrel/core';
import { GCODE_KIND } from '@plastic-barrel/db';
import { type SeededCatalog, seedCatalog } from '@plastic-barrel/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';
import { addToQueue } from './rows.ts';
import { chatPerson, chosen, commandContext, labels } from './test-support.ts';

const ALL = ['printers.view', 'catalog.view', 'orders.view', 'queues.view', 'queues.rows'];

let t: TestApp;
let seeded: SeededCatalog;
let admin: string;
let socks: string;
let catRoom: string;

type RowDraft = Extract<Draft, { action: 'add_to_queue' }>;
const named = (words: string) => ({ words, names: [] });
const draft = (said: Partial<RowDraft>): RowDraft => ({
  action: 'add_to_queue',
  part: null,
  plate: null,
  count: null,
  queue: null,
  printer: null,
  location: null,
  order: null,
  colour: null,
  material: null,
  ...said,
});
const ctx = (permissions = ALL, said: { own?: string; forwarded?: string } = {}) =>
  commandContext({ t }, chatPerson(socks, permissions), said);

const send = async (
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  url: string,
  payload?: object,
) => {
  const answer = await t.app.inject({
    method,
    url,
    cookies: { pb_session: admin },
    ...(payload === undefined ? {} : { payload }),
  });
  if (answer.statusCode >= 300) throw new Error(`${method} ${url}: ${answer.body}`);
  return answer.body === '' ? null : answer.json();
};

interface Queue {
  id: string;
  preset: string | null;
  rows: {
    id: string;
    orderId: string | null;
    plateIds: string[];
    targets: object;
    rules: object;
  }[];
}
const queues = (location = catRoom): Promise<Queue[]> =>
  send('GET', `/api/locations/${location}/queues`);
const queue = async (preset: string, location = catRoom) =>
  (await queues(location)).find((one) => one.preset === preset) as Queue;

const order = (name: string, count: number, rules: object[] = []) =>
  send('POST', '/api/orders', {
    name,
    deadline: null,
    target: { kind: 'part', partId: seeded.parts.handle, count },
    parts: [{ partId: seeded.parts.handle, margin: null, rules }],
  }) as Promise<{ id: string }>;

const start = (said: Partial<RowDraft>, context = ctx()) => addToQueue.start(draft(said), context);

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
  await t.database.db.deleteFrom('queue_rows').execute();
  await t.database.db.updateTable('orders').set({ state: 'cancelled' }).execute();
});

describe('what goes into the row', () => {
  it('takes every plate that makes only the part, in Manual, last', async () => {
    const small = await t.plates.create({
      name: 'Wand handles, small bed',
      printerProfileId: seeded.printerProfileId,
      requiredTags: [],
    });
    const version = await t.plates.addVersion(small.id, {
      yields: { [seeded.parts.handle]: 2 },
      slots: [{ slot: 0, filamentProfileId: seeded.profiles.pla, grams: 10 }],
      durationS: 3600,
      bedTempC: 60,
    });
    const stored = await t.files.put(Readable.from([Buffer.from('G28\n')]), GCODE_KIND);
    await t.database.db.transaction().execute(async (trx) => {
      await t.plateFiles.attach(trx, version.id, 'marked', stored.sha256);
    });
    try {
      const input = await start({ part: named('handles'), count: 20 });
      const card = await addToQueue.resolve(input, ctx());
      expect(card).toMatchObject({
        kind: 'card',
        text: [
          'Add to the queue Manual, last?',
          'Handle, 20 pcs, outside orders',
          'Plates: Wand handles x4, Wand handles, small bed',
          'Colour: any',
        ].join('\n'),
      });
      expect(labels(card)).toEqual([['Add', 'Change…', 'No']]);
      const result = await addToQueue.run(input, 'run', ctx());
      expect(result).toMatchObject({
        state: 'done',
        text: 'Added to Manual, last.',
        undo: 'Remove from the queue',
      });
      expect((await queue('manual')).rows).toMatchObject([
        { orderId: null, targets: { [seeded.parts.handle]: 20 } },
      ]);
      expect(await addToQueue.undo?.(result.outcome, ctx())).toMatchObject({
        state: 'done',
        text: 'Removed from Manual.',
      });
      expect((await queue('manual')).rows).toEqual([]);
    } finally {
      await t.plates.update(small.id, { archived: true });
    }
  });

  it('asks which plate when the part comes only with others, and takes that one', async () => {
    const input = await start({ part: named('Feather clip A'), count: 20 });
    const ask = await addToQueue.resolve(input, ctx());
    expect(ask).toMatchObject({
      kind: 'ask',
      text: 'Feather clip A prints only together with other parts. Which plate?',
    });
    expect(labels(ask)).toEqual([['Feather clips'], ['Cancel']]);
    const card = await addToQueue.resolve(chosen(input, ask, 'Feather clips'), ctx());
    expect(card.kind === 'card' && card.text).toMatch(
      /Feather clip A, 20 pcs, Feather clip B, 24 pcs, outside orders/,
    );
  });

  it('takes a named plate as the only one', async () => {
    const input = await start({ plate: named('Wand handles x4'), count: 8 });
    const card = await addToQueue.resolve(input, ctx());
    expect(card.kind === 'card' && card.text).toMatch(/Handle, 8 pcs.*\nPlates: Wand handles x4\n/);
  });

  it('asks how many outside an order', async () => {
    const input = await start({ part: named('handle') });
    const ask = await addToQueue.resolve(input, ctx());
    expect(ask).toMatchObject({ kind: 'ask', text: 'How many? Handle' });
    expect(labels(ask)).toEqual([
      ['4', '8', '20', '40'],
      ['Another number', 'Cancel'],
    ]);
    expect(await addToQueue.typed(input, 33, ctx())).toMatchObject({ count: 33 });
  });

  it('marks a number understood from words, and what a forwarded text gave', async () => {
    const words = ctx(ALL, { own: 'a couple dozen handles' });
    const guessed = await start({ part: named('handles'), count: 24 }, words);
    const card = await addToQueue.resolve(guessed, ctx());
    expect(card.kind === 'card' && card.text).toMatch(/\nI understood the number from words: 24$/);
    const both = ctx(ALL, { own: 'put this into the queue', forwarded: '30 handles please' });
    const forwarded = await start({ part: named('handles'), count: 30 }, both);
    const other = await addToQueue.resolve(forwarded, ctx());
    expect(other.kind === 'card' && other.text).toMatch(/\nFrom the forwarded text: Handle, 30$/);
  });
});

describe('the queue', () => {
  it('finds a preset by its name in either language', async () => {
    for (const words of ['Night', 'ніч']) {
      const input = await start({ part: named('handle'), count: 4, queue: named(words) });
      const card = await addToQueue.resolve(input, ctx());
      expect(card.kind === 'card' && card.text).toMatch(/^Add to the queue Night, last\?/);
    }
  });

  it('asks which location when there are several, the one with the person first', async () => {
    const attic = await send('POST', '/api/locations', { name: 'Attic' });
    try {
      const input = await start({ part: named('handle'), count: 4 });
      const ask = await addToQueue.resolve(input, ctx());
      expect(ask).toMatchObject({ kind: 'ask', text: 'At which location?' });
      const card = await addToQueue.resolve(chosen(input, ask, 'Attic'), ctx());
      expect(card.kind === 'card' && card.text).toMatch(/^Add to the queue Manual, Attic, last\?/);
      const said = await start({ part: named('handle'), count: 4, location: named('attic') });
      expect(await addToQueue.resolve(said, ctx())).toMatchObject({ kind: 'card' });
    } finally {
      await send('DELETE', `/api/locations/${attic.id}`);
    }
  });

  it('takes a printer’s own queue only when the printer is named', async () => {
    const mittens = await t.printers.create({
      name: 'Mittens',
      adapter: 'moonraker',
      baseUrl: 'http://127.0.0.1:1',
      apiKey: 'cat-key',
      profileId: seeded.printerProfileId,
    });
    await t.farm.reload(mittens.id);
    const may = ctx([...ALL.filter((one) => one !== 'queues.rows'), 'prints.start']);
    const input = await start({ part: named('handle'), count: 4, printer: named('mittens') }, may);
    const card = await addToQueue.resolve(input, may);
    expect(card.kind === 'card' && card.text).toMatch(/^Add to the queue Manual, Mittens, last\?/);
    expect(await addToQueue.run(input, 'run', may)).toMatchObject({ state: 'done' });
    expect((await queue('manual')).rows).toEqual([]);
  });

  it('asks for a queue it does not know, and takes a typed one', async () => {
    const input = await start({ part: named('handle'), count: 4, queue: named('purring') });
    const ask = await addToQueue.resolve(input, ctx());
    expect(ask).toMatchObject({ kind: 'ask', text: 'The farm has no “purring”. Which queue?' });
    expect(labels(ask)).toEqual([['Manual'], ['Day'], ['Night'], ['The rest'], ['Cancel']]);
    const next = await addToQueue.typed(input, named('day'), ctx());
    const card = next === null ? null : await addToQueue.resolve(next, ctx());
    expect(card?.kind === 'card' && card.text).toMatch(/^Add to the queue Day/);
  });

  it('needs the permission to add rows', async () => {
    const may = ctx(ALL.filter((one) => one !== 'queues.rows'));
    const input = await start({ part: named('handle'), count: 4 }, may);
    expect(await addToQueue.resolve(input, may)).toEqual({
      kind: 'refuse',
      text: 'You may not do this: it takes the permission “Add rows to queues”.',
    });
  });
});

describe('orders', () => {
  it('asks about an order that needs the part, and copies its colours', async () => {
    const rule = {
      roleId: seeded.roles.handle,
      materials: ['PETG'],
      mode: 'named',
      values: [seeded.colours.black],
    };
    const wands = await order('Holiday wands', 28, [rule]);
    const input = await start({ part: named('handles'), count: 20, queue: named('night') });
    const ask = await addToQueue.resolve(input, ctx());
    expect(ask).toMatchObject({
      kind: 'ask',
      text: 'Is it for the order “Holiday wands”? It still needs 28 pcs: Handle',
    });
    expect(labels(ask)).toEqual([['For the order'], ['Outside orders'], ['Cancel']]);
    const forOrder = chosen(input, ask, 'For the order');
    const card = await addToQueue.resolve(forOrder, ctx());
    expect(card.kind === 'card' && card.text).toBe(
      [
        'Add to the queue Night, last?',
        'Handle for “Holiday wands”, at most 20 of the 28 it needs',
        'Plates: Wand handles x4',
        'Colour: black PETG, as in the order',
      ].join('\n'),
    );
    await addToQueue.run(forOrder, 'run', ctx());
    expect((await queue('night')).rows).toMatchObject([
      {
        orderId: wands.id,
        targets: { [seeded.parts.handle]: 20 },
        rules: { [seeded.parts.handle]: [{ mode: 'named', values: [seeded.colours.black] }] },
      },
    ]);
    const outside = await addToQueue.resolve(chosen(input, ask, 'Outside orders'), ctx());
    expect(outside.kind === 'card' && outside.text).toMatch(/outside orders\n.*\nColour: any$/);
  });

  it('gives a row of an order without a count no limit', async () => {
    await order('Holiday wands', 28);
    const input = await start({ part: named('handles'), order: named('holiday') });
    const card = await addToQueue.resolve(input, ctx());
    expect(card.kind === 'card' && card.text).toMatch(
      /\nHandle for “Holiday wands”, all 28 it needs\n/,
    );
  });

  it('asks what a number means when another queue prints for the order already', async () => {
    const wands = await order('Holiday wands', 28);
    await send('POST', `/api/orders/${wands.id}/queue`, {
      queueId: (await queue('day')).id,
      group: { newAt: 1 },
      rows: [{ plateIds: [seeded.plates.handles], targets: { [seeded.parts.handle]: null } }],
    });
    const said = { part: named('handles'), count: 20, order: named('holiday') };
    const input = await start({ ...said, queue: named('night') });
    const ask = await addToQueue.resolve(input, ctx());
    expect(ask).toMatchObject({
      kind: 'ask',
      text: 'Day already prints Handle for “Holiday wands”, and the queues share its count. What did you mean?',
    });
    expect(labels(ask)).toEqual([
      ['Night may make up to 20'],
      ['20 more outside the order'],
      ['Cancel'],
    ]);
    const limit = chosen(input, ask, 'Night may make up to 20');
    expect(await addToQueue.resolve(limit, ctx())).toMatchObject({ kind: 'card' });
    const more = await addToQueue.resolve(chosen(input, ask, '20 more outside the order'), ctx());
    expect(more.kind === 'card' && more.text).toMatch(/Handle, 20 pcs, outside orders/);
  });

  it('changes the limit of a row of the same queue and never adds a second one', async () => {
    const wands = await order('Holiday wands', 28);
    await send('POST', `/api/orders/${wands.id}/queue`, {
      queueId: (await queue('night')).id,
      group: { newAt: 1 },
      rows: [{ plateIds: [seeded.plates.handles], targets: { [seeded.parts.handle]: 8 } }],
    });
    const said = { part: named('handles'), order: named('holiday'), queue: named('night') };
    const input = await start({ ...said, count: 20 });
    const ask = await addToQueue.resolve(input, ctx());
    expect(labels(ask)).toEqual([
      ['Change its limit to 20'],
      ['20 more outside the order'],
      ['Cancel'],
    ]);
    const change = chosen(input, ask, 'Change its limit to 20');
    const card = await addToQueue.resolve(change, ctx());
    expect(card.kind === 'card' && card.text).toMatch(/^Change the limit in Night from 8 to 20\?/);
    const result = await addToQueue.run(change, 'run', ctx());
    expect(result).toMatchObject({ state: 'done', undo: 'Put 8 back' });
    expect((await queue('night')).rows).toMatchObject([{ targets: { [seeded.parts.handle]: 20 } }]);
    await addToQueue.undo?.(result.outcome, ctx());
    expect((await queue('night')).rows).toMatchObject([{ targets: { [seeded.parts.handle]: 8 } }]);
  });
});

describe('Change…', () => {
  it('opens each part of the card as a question and returns to the card', async () => {
    const input = await start({ part: named('handles'), count: 20 });
    const card = await addToQueue.resolve(input, ctx());
    const menu = chosen(input, card, 'Change…');
    const what = await addToQueue.resolve(menu, ctx());
    expect(labels(what)).toEqual([['Number', 'Queue', 'Order'], ['Colour', 'Plates'], ['Back']]);
    const colour = chosen(menu, what, 'Colour');
    const colours = await addToQueue.resolve(colour, ctx());
    expect(labels(colours).flat()).toEqual(expect.arrayContaining(['Any', 'black', 'pink']));
    const pink = await addToQueue.resolve(chosen(colour, colours, 'pink'), ctx());
    expect(pink.kind === 'card' && pink.text).toMatch(/\nColour: pink$/);
    const queueAsk = await addToQueue.resolve(chosen(menu, what, 'Queue'), ctx());
    const night = await addToQueue.resolve(chosen(menu, queueAsk, 'Night'), ctx());
    expect(night.kind === 'card' && night.text).toMatch(/^Add to the queue Night/);
  });

  it('takes a colour and a material said at once', async () => {
    const input = await start({
      part: named('handles'),
      count: 4,
      colour: named('pink'),
      material: named('petg'),
    });
    const card = await addToQueue.resolve(input, ctx());
    expect(card.kind === 'card' && card.text).toMatch(/\nColour: pink PETG$/);
  });
});
