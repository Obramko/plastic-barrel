import type { Draft } from '@plastic-barrel/core';
import { ProposalRepository } from '@plastic-barrel/db';
import { type SeededCatalog, seedCatalog } from '@plastic-barrel/db/testing';
import type { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { newToken } from '../auth/tokens.ts';
import { type PrintFarm, printFarm, until } from '../print-test-support.ts';
import { SettingsService } from '../settings.ts';
import { CommandDesk, type ProposalView } from './desk.ts';

const MINUTE = 60_000;
const CHAT = { channel: 'telegram', address: '7001' };

let farm: PrintFarm;
let desk: CommandDesk;
let proposals: ProposalRepository;
let seeded: SeededCatalog;
let admin: string;
let socks: string;
let extensionToken: string;
let tiger: { id: string; sim: MoonrakerSim };
/** What the farm asked a model to read, and what it answers. */
let read: string[] = [];
let reads: { count: number | null; names: string[] } | null = null;
/** What the farm's routes answer to an act instead of doing it. */
let refuses: { status: number; body: object } | null = null;

const who = () => ({ userId: socks, ...CHAT });
const named = (words: string) => ({ words, names: [] });
const job = () => farm.t.farm.view(tiger.id)?.snapshot.job.state;

const send = async (
  method: 'GET' | 'POST' | 'PUT' | 'PATCH',
  url: string,
  payload?: object,
): Promise<{ status: number; body: ReturnType<typeof JSON.parse> }> => {
  const answer = await farm.t.app.inject({
    method,
    url,
    cookies: { pb_session: admin },
    ...(payload === undefined ? {} : { payload }),
  });
  return {
    status: answer.statusCode,
    body: answer.body === '' ? null : JSON.parse(answer.body),
  };
};

async function propose(
  draft: Draft,
  said: { own?: string; forwarded?: string } = {},
): Promise<ProposalView> {
  const { own = '', forwarded = null } = said;
  const [view] = await desk.propose([draft], who(), { mode: 'simple', own, forwarded });
  if (view === undefined) throw new Error('nothing proposed');
  return view;
}

const labels = (view: ProposalView) => view.rows.map((row) => row.map(({ label }) => label));

function choice(view: ProposalView, label: string) {
  const found = view.rows.flat().find((button) => button.label === label);
  if (found === undefined) throw new Error(`No ${label} in ${JSON.stringify(view)}`);
  return { revision: view.revision, choice: found.choice };
}

async function press(view: ProposalView, label: string): Promise<ProposalView> {
  const next = await desk.answer(view.id, who(), choice(view, label));
  if (next === null) throw new Error('no such proposal');
  return next;
}

async function type(view: ProposalView, text: string): Promise<ProposalView> {
  const next = await desk.answer(view.id, who(), { text });
  if (next === null) throw new Error('no such proposal');
  return next;
}

async function print(file = 'wand-handles.gcode'): Promise<void> {
  tiger.sim.files.put(file, new Uint8Array(1));
  tiger.sim.startPrint(file);
  await until('Tiger prints', () => job() === 'printing');
}

const handles = (change: Partial<Extract<Draft, { action: 'add_to_queue' }>> = {}): Draft => ({
  action: 'add_to_queue',
  part: named('handle'),
  plate: null,
  count: 40,
  queue: null,
  printer: null,
  location: null,
  order: null,
  colour: null,
  material: null,
  ...change,
});
const pause: Draft = { action: 'pause_print', printers: [named('tiger')] };
const cancel: Draft = { action: 'cancel_print', printers: [named('tiger')] };

async function rows(): Promise<{ targets: Record<string, number> }[]> {
  const { id } = await farm.t.locations.default();
  const queues = (await send('GET', `/api/locations/${id}/queues`)).body;
  return queues.flatMap((queue: { rows: { targets: Record<string, number> }[] }) => queue.rows);
}

beforeAll(async () => {
  farm = await printFarm();
  const { t } = farm;
  seeded = await seedCatalog(t.database.db, t.files);
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  socks = (await t.createUser('socks', 'meow-meow', ['manager'])).id;
  await t.createUser('nala', 'mew-mew-mew', ['manager']);
  admin = await t.login('whiskers', 'purr-purr');
  await send('PUT', '/api/settings/farm', { schedulerMode: 'off' });
  const token = await send('POST', '/api/tokens', {
    name: 'telegram',
    permissions: ['channels.link'],
  });
  extensionToken = token.body.token;
  for (const [name, password, address] of [
    ['socks', 'meow-meow', '7001'],
    ['nala', 'mew-mew-mew', '7002'],
  ] as const) {
    const code = await t.app.inject({
      method: 'POST',
      url: '/api/channel-links/codes',
      cookies: { pb_session: await t.login(name, password) },
      payload: { channel: 'telegram' },
    });
    await t.app.inject({
      method: 'POST',
      url: '/api/channel-links/redeem',
      headers: { authorization: `Bearer ${extensionToken}` },
      payload: { channel: 'telegram', address, code: code.json().code, chatKind: 'private' },
    });
  }
  tiger = await farm.addPrinter('Tiger');
  proposals = new ProposalRepository(t.database.db);
  desk = new CommandDesk({
    proposals,
    accounts: t.accounts,
    settings: new SettingsService(t.settings, t.clock),
    readAs: t.app.readAs,
    actAs: async (person, request) => refuses ?? t.app.actAs(person, request),
    clock: t.clock,
    onError: (error) => {
      throw error;
    },
    readAnswer: async (text) => {
      read.push(text);
      return reads;
    },
  });
}, 60_000);

afterAll(async () => {
  await farm?.close();
});

beforeEach(async () => {
  read = [];
  reads = null;
  refuses = null;
  if (job() === 'printing' || job() === 'paused') tiger.sim.finishPrint('complete');
  await until('no print', () => job() !== 'printing' && job() !== 'paused');
  const by = { userId: null, via: 'web' as const };
  await farm.t.farm.clearPlates([tiger.id], by);
  await farm.t.farm.clearNeedsCheck([tiger.id], by);
  const { db } = farm.t.database;
  await db.deleteFrom('proposals').execute();
  await db.deleteFrom('queue_rows').execute();
  await db.updateTable('orders').set({ state: 'cancelled' }).execute();
});

describe('from the words to the act', () => {
  it('asks, takes a typed number, does it at the button and takes it back', async () => {
    const ask = await propose(handles({ count: null }));
    expect(ask).toMatchObject({ state: 'asking', awaits: null });
    expect(await rows()).toEqual([]);
    const waits = await press(ask, 'Another number');
    expect(waits).toMatchObject({ state: 'asking', awaits: 'number' });
    expect(labels(waits)).toEqual([['Cancel']]);
    const card = await type(waits, '40');
    expect(card).toMatchObject({ state: 'ready', awaits: null });
    expect(labels(card)).toEqual([['Add', 'Change…', 'No']]);
    expect(card.rows.flat().map(({ recommended }) => recommended)).toEqual([true, false, false]);
    expect(await rows()).toEqual([]);

    const done = await press(card, 'Add');
    expect(done.state).toBe('done');
    expect(labels(done)).toEqual([['Remove from the queue']]);
    expect(await rows()).toMatchObject([{ targets: { [seeded.parts.handle]: 40 } }]);
    const undone = await press(done, 'Remove from the queue');
    expect(undone).toMatchObject({ state: 'done', rows: [] });
    expect(await rows()).toEqual([]);
    expect(read).toEqual([]);
  });

  it('stops at No and at Cancel, and nothing happens', async () => {
    const stopped = await press(await propose(handles()), 'No');
    expect(stopped).toMatchObject({
      state: 'cancelled',
      text: 'All right, nothing changes.',
      rows: [],
    });
    expect(await rows()).toEqual([]);
  });

  it('opens every question of Change… and comes back to the card', async () => {
    const card = await propose(handles());
    const menu = await press(card, 'Change…');
    expect(labels(menu)[0]).toHaveLength(3);
    expect(labels(menu)[1]).toHaveLength(2);
    for (const label of labels(menu).flat().slice(0, 5)) {
      const again = await press(await propose(handles()), 'Change…');
      expect(await press(again, label)).toMatchObject({ state: 'asking' });
    }
    expect(await press(menu, 'Back')).toMatchObject({ state: 'ready', text: card.text });
  });

  it('says at once why something cannot be done, without a button', async () => {
    const refused = await propose(pause);
    expect(refused).toMatchObject({ state: 'failed', rows: [] });
    expect(refused.text).toBe('Tiger: nothing prints there.');
  });
});

describe('typed answers', () => {
  it('reads a name the farm has without a model, and other words with one request', async () => {
    const ask = await propose(handles({ queue: named('purring') }));
    expect(ask.text).toMatch(/^The farm has no “purring”/);
    reads = { count: null, names: ['Night'] };
    const card = await type(ask, 'when it is dark');
    expect(card.text).toMatch(/^Add to the queue Night/);
    expect(read).toEqual(['when it is dark']);

    const other = await propose(handles({ queue: named('purring') }));
    expect((await type(other, 'day')).text).toMatch(/^Add to the queue Day/);
    expect(read).toHaveLength(1);
  });

  it('marks a number that was not written in digits', async () => {
    const ask = await propose(handles({ count: null }));
    reads = { count: 40, names: [] };
    const card = await type(await press(ask, 'Another number'), 'forty');
    expect(card.text).toMatch(/I understood the number from words: 40$/);
  });

  it('asks again when the words say nothing', async () => {
    const waits = await press(await propose(handles({ count: null })), 'Another number');
    const again = await type(waits, 'purr');
    expect(again).toMatchObject({ state: 'asking', awaits: 'number' });
    expect(again.text).toMatch(/I did not understand “purr”\.$/);
    expect(await type(again, '0')).toMatchObject({ state: 'asking', awaits: 'number' });
    expect(read).toEqual(['purr']);
  });
});

describe('a typed text that is not for the question', () => {
  it('is left alone with a password link in it, and nothing keeps it', async () => {
    const ask = await propose(handles({ queue: named('purring') }));
    const stored = await proposals.get(ask.id);
    const link = `https://farm.test/reset#${newToken().value}`;
    expect(await desk.answer(ask.id, who(), { text: link })).toEqual({ ...ask, taken: false });
    expect(await proposals.get(ask.id)).toEqual(stored);
    expect(read).toEqual([]);
  });

  it('is told apart from an answer', async () => {
    const card = await propose(handles());
    expect(await type(card, 'what is free?')).toMatchObject({ state: 'ready', taken: false });
    const ask = await propose(handles({ count: null }));
    expect(await type(ask, 'purr')).toMatchObject({ state: 'asking', taken: true });
    expect(await type(ask, '12')).toMatchObject({ state: 'ready', taken: true });
  });
});

describe('what a forwarded text gave', () => {
  const marked = (view: ProposalView) => /^From the forwarded text: (.*)$/m.exec(view.text)?.[1];

  it('is marked on the card of every action, and the person’s own words are not', async () => {
    const forwarded = 'Hi! 40 handles for the night please, Tiger is noisy and Grey wands wait.';
    const own = 'do what they ask';
    const row = await propose(handles({ queue: named('night') }), { own, forwarded });
    expect(marked(row)).toBe('Handle, 40, Night');
    const mine = await propose(handles({ queue: named('night') }), {
      own: 'put handles into night',
      forwarded,
    });
    expect(marked(mine)).toBe('40');
    expect(marked(await propose(handles(), { own: '40 handles' }))).toBeUndefined();

    const work: Draft = {
      action: 'pause_work',
      things: [{ what: named('handles'), queue: null }],
      until: null,
    };
    expect(marked(await propose(work, { own, forwarded }))).toBe('Handle');

    await send('POST', '/api/orders', {
      name: 'Grey wands',
      deadline: null,
      target: { kind: 'part', partId: seeded.parts.handle, count: 90 },
      parts: [],
    });
    const made: Draft = {
      action: 'set_parts_made',
      part: named('handles'),
      count: 40,
      mode: 'set',
      order: named('grey wands'),
    };
    expect(marked(await propose(made, { own, forwarded }))).toBe('Handle, 40, Grey wands');

    await print();
    expect(marked(await propose(pause, { own, forwarded }))).toBe('Tiger');
    const looked: Draft = { action: 'pause_print', printers: [{ words: '', names: ['Tiger'] }] };
    expect(marked(await propose(looked, { own, forwarded }))).toBe('Tiger');
  });

  it('is not marked any more once the person changed it', async () => {
    const card = await propose(handles(), { own: 'put it in', forwarded: '40 handles, please' });
    expect(marked(card)).toBe('Handle, 40');
    const change = await press(await press(card, 'Change…'), 'Number');
    const next = await type(await press(change, 'Another number'), '80');
    expect(next.text).toContain('Handle, 80 pcs');
    expect(marked(next)).toBe('Handle');
  });
});

describe('a press', () => {
  it('of an older message does nothing and shows what is current', async () => {
    const old = await propose(handles());
    const menu = await press(old, 'Change…');
    expect(await desk.answer(old.id, who(), choice(old, 'Add'))).toEqual({ ...menu, taken: false });
    expect(await rows()).toEqual([]);
  });

  it('runs it once, however often it comes', async () => {
    const card = await propose(handles());
    await Promise.all([press(card, 'Add'), press(card, 'Add'), press(card, 'Add')]);
    expect(await rows()).toHaveLength(1);
    expect(await press(card, 'Add')).toMatchObject({ state: 'done' });
    expect(await rows()).toHaveLength(1);
  });

  it('is out of date after ten minutes', async () => {
    const card = await propose(handles());
    farm.t.clock.advance(10 * MINUTE);
    expect(await press(card, 'Add')).toMatchObject({
      state: 'expired',
      text: 'This is out of date. Write it once more.',
      rows: [],
    });
    expect(await rows()).toEqual([]);
  });

  it('shows a new card when the farm changed since the last one', async () => {
    const { body: order } = await send('POST', '/api/orders', {
      name: 'Holiday wands',
      deadline: null,
      target: { kind: 'part', partId: seeded.parts.handle, count: 100 },
      parts: [],
    });
    const made = (count: number) =>
      send('PATCH', `/api/orders/${order.id}`, { made: { [seeded.parts.handle]: count } });
    await made(40);
    const card = await propose({
      action: 'set_parts_made',
      part: named('handle'),
      count: 37,
      mode: 'add',
      order: null,
    });
    expect(card.text).toMatch(/was 40, will be 77/);
    await made(48);
    const next = await press(card, 'Save');
    expect(next).toMatchObject({ state: 'ready' });
    expect(next.text).toMatch(/^This changed meanwhile, look once more\.\n.*was 48, will be 85/);
    expect(await press(next, 'Save')).toMatchObject({ state: 'done' });
  });

  it('tells of a permission lost since the card', async () => {
    const card = await propose(handles());
    await farm.t.accounts.setUserRoles(socks, ['viewer']);
    try {
      const refused = await press(card, 'Add');
      expect(refused).toMatchObject({ state: 'failed', rows: [] });
      expect(refused.text).toMatch(/^You may not do this/);
      expect(await rows()).toEqual([]);
    } finally {
      await farm.t.accounts.setUserRoles(socks, ['manager']);
    }
  });

  it('offers to take it back for a day', async () => {
    const done = await press(await propose(handles()), 'Add');
    farm.t.clock.advance(24 * 60 * MINUTE);
    expect(await press(done, 'Remove from the queue')).toMatchObject({ state: 'done', rows: [] });
    expect(await rows()).toHaveLength(1);
  });
});

describe('cancelling a print', () => {
  it('pauses first, then asks, and reminds once after half an hour', async () => {
    await print();
    const paused = await press(await propose(cancel), 'Pause');
    expect(paused.state).toBe('ready');
    expect(labels(paused)).toEqual([['Continue the print'], ['Cancel the print']]);
    expect(paused.rows.flat().map(({ tone }) => tone)).toEqual([null, 'danger']);
    await until('paused', () => job() === 'paused');

    const from = farm.t.clock.now();
    farm.t.clock.advance(30 * MINUTE);
    await desk.tick();
    const news = await desk.news('telegram', from);
    expect(news.map(({ state, address }) => [state, address])).toEqual([
      ['expired', '7001'],
      ['ready', '7001'],
    ]);
    const [, again] = news;
    if (again === undefined) throw new Error('no reminder');
    expect(again.id).not.toBe(paused.id);
    farm.t.clock.advance(30 * MINUTE);
    await desk.tick();
    expect(await desk.news('telegram', from)).toHaveLength(2);

    expect(await press(again, 'Cancel the print')).toMatchObject({ state: 'done', rows: [] });
    await until('cancelled', () => job() === 'cancelled');
  });
});

describe('a started cancel', () => {
  const started = async () => {
    await print();
    const card = await press(await propose(cancel), 'Pause');
    await until('paused', () => job() === 'paused');
    return card;
  };
  const goesOnElsewhere = async () => {
    tiger.sim.resumePrint();
    await until('printing', () => job() === 'printing');
    farm.t.clock.advance(MINUTE);
  };

  it('does not cancel a print that somebody went on with', async () => {
    const card = await started();
    await goesOnElsewhere();
    const next = await press(card, 'Cancel the print');
    expect(next.state).toBe('ready');
    expect(next.text).toMatch(/^This changed meanwhile, look once more\.\nPause Tiger first\?/);
    expect(job()).toBe('printing');
  });

  it('does not ask again about a print that goes on', async () => {
    const card = await started();
    await goesOnElsewhere();
    const from = farm.t.clock.now();
    farm.t.clock.advance(30 * MINUTE);
    await desk.tick();
    expect(await desk.news('telegram', from)).toMatchObject([
      { id: card.id, state: 'expired', text: 'This is out of date. Write it once more.', rows: [] },
    ]);
  });

  it('gives a new card at a pause that is not its own', async () => {
    const card = await started();
    await goesOnElsewhere();
    tiger.sim.pausePrint();
    await until('paused again', () => job() === 'paused');
    const next = await press(card, 'Cancel the print');
    expect(next.state).toBe('ready');
    expect(next.text).toMatch(/^This changed meanwhile, look once more\.\nTiger is paused/);
    expect(job()).toBe('paused');
  });

  it('keeps its buttons and its reminder when the printer refuses for a moment', async () => {
    const card = await started();
    const from = farm.t.clock.now();
    refuses = { status: 409, body: { code: 'action_in_progress', error: 'busy' } };
    const kept = await press(card, 'Cancel the print');
    expect(kept).toMatchObject({ state: 'ready' });
    expect(kept.text).toBe(
      'Tiger is paused. What next?\nTiger: another action is under way there.',
    );
    expect(labels(kept)).toEqual(labels(card));
    refuses = null;
    farm.t.clock.advance(30 * MINUTE);
    await desk.tick();
    expect(await desk.news('telegram', from)).toHaveLength(2);
  });

  it('waits with its reminder until the printer is back', async () => {
    const luna = await farm.addPrinter('Luna');
    luna.sim.files.put('bells.gcode', new Uint8Array(1));
    luna.sim.startPrint('bells.gcode');
    const luna_ = () => farm.t.farm.view(luna.id)?.snapshot;
    await until('Luna prints', () => luna_()?.job.state === 'printing');
    const ask = await propose({ action: 'cancel_print', printers: [named('Luna')] });
    const card = await press(ask, 'Pause');
    await until('paused', () => luna_()?.job.state === 'paused');
    const from = farm.t.clock.now();
    await luna.sim.stop();
    await until('offline', () => luna_()?.connection !== 'online');
    farm.t.clock.advance(30 * MINUTE);
    await desk.tick();
    expect(await desk.news('telegram', from)).toEqual([]);
    const kept = await press(card, 'Cancel the print');
    expect(kept.state).toBe('ready');
    expect(kept.text).toMatch(/\nLuna: the farm cannot reach it now\.$/);
    expect(labels(kept)).toEqual(labels(card));
    // A day after, its buttons are over, and it says so.
    farm.t.clock.advance(24 * 60 * MINUTE);
    await desk.tick();
    expect(await desk.news('telegram', from)).toMatchObject([{ id: card.id, state: 'expired' }]);
  });
});

describe('a pause Klipper takes later', () => {
  it('is said to wait, then to need a look, then to have worked', async () => {
    await print();
    tiger.sim.beginLongCommand();
    const pauses = () =>
      tiger.sim.received.filter(({ method }) => method === 'printer.print.pause');
    const before = pauses().length;
    const pressed = press(await propose(pause), 'Pause');
    await until('the pause at the printer', () => pauses().length > before);
    await farm.t.lightSchedule.advance(5000);
    const waits = await pressed;
    expect(waits).toMatchObject({ state: 'waiting', rows: [] });
    const from = farm.t.clock.now();
    await desk.tick();
    expect(await desk.news('telegram', from)).toEqual([]);
    farm.t.clock.advance(10 * MINUTE);
    await desk.tick();
    const [late] = await desk.news('telegram', from);
    expect(late).toMatchObject({ state: 'waiting' });
    expect(late?.text).toMatch(/Look at the printer\.$/);

    tiger.sim.finishLongCommand();
    await until('paused', () => job() === 'paused');
    farm.t.clock.advance(1000);
    await desk.tick();
    const [done] = await desk.news('telegram', from);
    expect(done).toMatchObject({ id: waits.id, state: 'done', text: 'Tiger is paused.' });
    if (done === undefined) return;
    expect(labels(done)).toEqual([['Resume']]);
  }, 30_000);

  it('says after a restart that it does not know how an action ended', async () => {
    const card = await propose(handles());
    await proposals.advance(
      card.id,
      { revision: card.revision, states: ['ready'] },
      { state: 'running', ranAt: farm.t.clock.now() },
      farm.t.clock.now(),
    );
    const from = new Date(farm.t.clock.now().getTime() - 1);
    await desk.recover();
    expect(await desk.news('telegram', from)).toMatchObject([{ id: card.id, state: 'failed' }]);
  });
});

describe('the routes of a channel', () => {
  const answer = (address: string, id: string, payload: object) =>
    farm.t.app.inject({
      method: 'POST',
      url: `/api/channel-links/telegram/${address}/proposals/${id}/answers`,
      headers: { authorization: `Bearer ${extensionToken}` },
      payload,
    });

  it('take the answer of the person who asked, and nobody else’s', async () => {
    const card = await propose(handles());
    const other = await answer('7002', card.id, choice(card, 'Add'));
    expect([other.statusCode, other.json().code]).toEqual([404, 'proposal_not_found']);
    expect(await rows()).toEqual([]);
    const done = await answer('7001', card.id, choice(card, 'Add'));
    expect(done.statusCode).toBe(200);
    expect(done.json()).toMatchObject({ id: card.id, state: 'done' });
    expect(await rows()).toHaveLength(1);
  });

  it('take a typed answer and list what changed by itself', async () => {
    const ask = await propose(handles({ count: null }));
    const card = await answer('7001', ask.id, { text: '12' });
    expect(card.json()).toMatchObject({ state: 'ready' });
    const feed = await farm.t.app.inject({
      url: `/api/channel-links/telegram/proposals?since=${farm.t.clock.now().toISOString()}`,
      headers: { authorization: `Bearer ${extensionToken}` },
    });
    expect([feed.statusCode, feed.json()]).toEqual([200, { proposals: [] }]);
  });
});
