import type { Draft, Named } from '@plastic-barrel/core';
import { ProposalRepository } from '@plastic-barrel/db';
import { catSpoolStock, type MoonrakerSim, SimSpoolmanServer } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type PrintFarm, printFarm, until } from '../print-test-support.ts';
import { SettingsService } from '../settings.ts';
import { CommandDesk, type ProposalView } from './desk.ts';
import { setSpool } from './spools.ts';
import { chatPerson, chosen, commandContext, labels, stepOf } from './test-support.ts';

/**
 * Tiger has two heads that keep a spool each, Luna has one nozzle. On the shelf: pink spools 1 and 5,
 * started, and 9, new; black ones 4 and 8, started, and 12, new; grey PETG 2, 6 and 10.
 */
let farm: PrintFarm;
let spoolman: SimSpoolmanServer;
let socks: string;
let admin: string;
const cats: Record<string, { id: string; sim: MoonrakerSim }> = {};

type SpoolDraft = Extract<Draft, { action: 'set_spool' }>;
const cat = (name: string) => cats[name] as { id: string; sim: MoonrakerSim };
const named = (words: string, ...names: string[]): Named => ({ words, names });
const draft = (change: Partial<SpoolDraft>): SpoolDraft => ({
  action: 'set_spool',
  printer: named('Tiger'),
  tool: 0,
  filament: null,
  spool: null,
  ...change,
});
const ctx = (permissions = ['printers.view', 'printers.operate']) =>
  commandContext(farm, chatPerson(socks, permissions));
const onHead = (tool: number) =>
  farm.t.farm.view(cat('Tiger').id)?.tools?.find((one) => one.tool === tool)?.spool?.id ?? null;
const onLuna = () => farm.t.farm.view(cat('Luna').id)?.spool?.id ?? null;

/** Links a private chat of the person who writes, as the bot does. */
async function linkChat({ channel, address }: { channel: string; address: string }) {
  const { app } = farm.t;
  const token = await app.inject({
    method: 'POST',
    url: '/api/tokens',
    cookies: { pb_session: admin },
    payload: { name: 'telegram', permissions: ['channels.link'] },
  });
  const code = await app.inject({
    method: 'POST',
    url: '/api/channel-links/codes',
    cookies: { pb_session: await farm.t.login('socks', 'meow-meow') },
    payload: { channel },
  });
  const linked = await app.inject({
    method: 'POST',
    url: '/api/channel-links/redeem',
    headers: { authorization: `Bearer ${token.json().token}` },
    payload: { channel, address, code: code.json().code, chatKind: 'private' },
  });
  expect(linked.statusCode, linked.body).toBeLessThan(300);
}

async function put(name: string, spoolId: string, tool?: number) {
  const answer = await farm.t.app.inject({
    method: 'PUT',
    url: `/api/printers/${cat(name).id}/filament`,
    cookies: { pb_session: admin },
    payload: { spoolId, ...(tool === undefined ? {} : { tool }) },
  });
  expect(answer.statusCode, answer.body).toBe(200);
}

beforeAll(async () => {
  spoolman = await new SimSpoolmanServer(catSpoolStock(12)).start();
  farm = await printFarm();
  const { t } = farm;
  socks = (await t.createUser('socks', 'meow-meow', ['operator'])).id;
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  admin = await t.login('whiskers', 'purr-purr');
  await t.app.inject({
    method: 'POST',
    url: '/api/external-services',
    cookies: { pb_session: admin },
    payload: { type: 'spoolman', name: 'Shelf Spoolman', url: spoolman.url },
  });
  cats.Tiger = await farm.addPrinter(
    'Tiger',
    {},
    undefined,
    (sim) => {
      sim.giveTools([{ spoolId: null }, { spoolId: null }]);
      sim.addSecondNozzle();
    },
    { spoolman: spoolman.asPrinterSpoolman(null) },
  );
  cats.Luna = await farm.addPrinter('Luna', {}, undefined, () => {}, {
    spoolman: spoolman.asPrinterSpoolman(null),
  });
}, 60_000);

beforeEach(async () => {
  // Tiger first: a test may have left Luna's spool on it.
  await put('Tiger', '4', 0);
  await put('Tiger', '6', 1);
  await put('Luna', '2');
});

afterAll(async () => {
  await farm?.close();
  await spoolman?.close();
});

describe('writing down a changed spool', () => {
  it('offers every spool that fits, and the press on one writes it down', async () => {
    const input = await setSpool.start(draft({ filament: named('cat pink') }), ctx());
    const card = await setSpool.resolve(input, ctx());
    expect(card).toMatchObject({
      kind: 'card',
      text: 'Which spool is on Tiger, T0 now? Cat PLA Pink\nNow there: №4 Cat PLA Black',
    });
    expect(labels(card)).toEqual([
      ['№9, new, 1000 g left'],
      ['№1, 900 g left'],
      ['№5, 700 g left'],
      ['Something else', 'Cancel'],
    ]);
    expect(onHead(0)).toBe('4');

    const step = stepOf(card, '№9, new, 1000 g left');
    expect(step).toEqual({ do: 'run', how: '9' });
    const result = await setSpool.run(input, '9', ctx());
    expect(result).toMatchObject({
      state: 'done',
      text: 'Written down: Tiger, T0 has №9 Cat PLA Pink.',
      undo: 'Put №4 back',
    });
    expect(onHead(0)).toBe('9');
    expect(onHead(1)).toBe('6');

    expect(await setSpool.undo?.(result.outcome, ctx())).toMatchObject({
      state: 'done',
      text: 'Written down: Tiger, T0 has №4 Cat PLA Black.',
    });
    expect(onHead(0)).toBe('4');
  });

  it('asks once about the only spool, and finds it by its number', async () => {
    const input = await setSpool.start(draft({ spool: 9 }), ctx());
    const card = await setSpool.resolve(input, ctx());
    expect(card).toMatchObject({
      kind: 'card',
      text: 'Write down that Tiger, T0 has №9 Cat PLA Pink now?\nNow there: №4 Cat PLA Black',
    });
    expect(labels(card)).toEqual([['Write it down', 'No']]);
    expect(await setSpool.run(input, 'run', ctx())).toMatchObject({ state: 'done' });
    expect(onHead(0)).toBe('9');
  });

  it('means another spool of the same filament when none is named', async () => {
    const input = await setSpool.start(draft({}), ctx());
    const card = await setSpool.resolve(input, ctx());
    expect(labels(card)).toEqual([
      ['№12, new, 1000 g left'],
      ['№8, 550 g left'],
      ['Something else', 'Cancel'],
    ]);
  });

  it('asks which head, and says what each has', async () => {
    const input = await setSpool.start(draft({ tool: null, spool: 9 }), ctx());
    const ask = await setSpool.resolve(input, ctx());
    expect(ask).toMatchObject({ kind: 'ask', text: 'Which head of Tiger?' });
    expect(labels(ask)).toEqual([['T0: №4 Cat PLA Black'], ['T1: №6 Tabby PETG Grey'], ['Cancel']]);
    expect(chosen(input, ask, 'T1: №6 Tabby PETG Grey')).toMatchObject({ tool: 1 });
    expect(await setSpool.typed(input, named('T1'), ctx())).toMatchObject({ tool: 1 });
    expect(await setSpool.typed(input, 7, ctx())).toBeNull();

    const third = await setSpool.start(draft({ tool: 2, spool: 9 }), ctx());
    expect(await setSpool.resolve(third, ctx())).toMatchObject({
      kind: 'ask',
      text: 'Tiger has no head T2. Which head of Tiger?',
    });
  });

  it('asks which printer when none is named', async () => {
    const input = await setSpool.start(draft({ printer: null, tool: null, spool: 9 }), ctx());
    const ask = await setSpool.resolve(input, ctx());
    expect(ask).toMatchObject({ kind: 'ask', text: 'Which printer?' });
    const card = await setSpool.resolve(chosen(input, ask, 'Luna'), ctx());
    expect(card).toMatchObject({ kind: 'card' });
    expect(card.kind === 'card' && card.text).toMatch(/^Write down that Luna has №9/);
  });

  it('takes a spool off another printer when its button says so', async () => {
    const input = await setSpool.start(draft({ filament: named('petg grey') }), ctx());
    const card = await setSpool.resolve(input, ctx());
    expect(labels(card)[0]).toEqual(['№10, 950 g left']);
    expect(labels(card)).toContainEqual(['№2, 850 g left, on Luna now']);
    const result = await setSpool.run(input, '2', ctx());
    expect(result).toMatchObject({ state: 'done' });
    // The other printer would stay without a spool.
    expect(result.undo).toBeUndefined();
    expect(onHead(0)).toBe('2');
    expect(onLuna()).toBeNull();
  });

  it('leaves out a spool another printer prints from', async () => {
    const { sim } = cat('Luna');
    sim.files.put('ball.gcode', new Uint8Array(1));
    sim.startPrint('ball.gcode');
    const state = () => farm.t.farm.view(cat('Luna').id)?.snapshot.job.state;
    await until('Luna prints', () => state() === 'printing');
    const input = await setSpool.start(draft({ spool: 2 }), ctx());
    expect(await setSpool.resolve(input, ctx())).toEqual({
      kind: 'refuse',
      text: '№2 Tabby PETG Grey is on Luna, which prints from it.',
    });
    sim.finishPrint('complete');
    await until('Luna is done', () => state() === 'complete');
  });

  it('says what the head has already', async () => {
    const input = await setSpool.start(draft({ spool: 4 }), ctx());
    expect(await setSpool.resolve(input, ctx())).toEqual({
      kind: 'refuse',
      text: 'Tiger, T0 already has №4 Cat PLA Black.',
    });
  });

  it('asks again about a filament and a number nobody has, and reads what is typed', async () => {
    const input = await setSpool.start(draft({ filament: named('galaxy red') }), ctx());
    const ask = await setSpool.resolve(input, ctx());
    expect(ask).toMatchObject({
      kind: 'ask',
      text: 'Spoolman has no filament “galaxy red”. Which spool is on Tiger, T0 now?',
    });
    expect(labels(ask)).toEqual([['Something else', 'Cancel']]);
    const number = await setSpool.typed(input, 99, ctx());
    expect(number).toMatchObject({ spool: 99, filament: null });
    expect(number && (await setSpool.resolve(number, ctx()))).toMatchObject({
      text: 'Spoolman has no spool №99. Which spool is on Tiger, T0 now?',
    });
    expect(await setSpool.typed(input, named('№9'), ctx())).toMatchObject({ spool: 9 });
    expect(await setSpool.typed(input, named('рожевий', 'Cat PLA Pink'), ctx())).toMatchObject({
      spool: null,
      filament: { known: true, ids: ['2'] },
    });
  });

  it('gives a new card when the spool went elsewhere meanwhile', async () => {
    const input = await setSpool.start(draft({ spool: 9 }), ctx());
    const before = await setSpool.resolve(input, ctx());
    await put('Luna', '9');
    const after = await setSpool.resolve(input, ctx());
    expect(before.kind === 'card' && after.kind === 'card').toBe(true);
    if (before.kind !== 'card' || after.kind !== 'card') return;
    expect(after.same).not.toBe(before.same);
    expect(after.text).toContain('It comes off Luna.');
  });

  it('puts nothing back once somebody changed the spool again', async () => {
    const input = await setSpool.start(draft({ spool: 9 }), ctx());
    const { outcome } = await setSpool.run(input, 'run', ctx());
    await put('Tiger', '12', 0);
    expect(await setSpool.undo?.(outcome, ctx())).toMatchObject({
      state: 'failed',
      text: 'Tiger, T0 has another spool by now. I leave it as it is.',
    });
    expect(onHead(0)).toBe('12');
  });

  it('says which permission is missing', async () => {
    const may = ctx(['printers.view']);
    const input = await setSpool.start(draft({ spool: 9 }), may);
    expect(await setSpool.resolve(input, may)).toMatchObject({
      kind: 'refuse',
      text: 'You may not do this: it takes the permission “Operate printers”.',
    });
  });
});

describe('in a chat', () => {
  it('writes a spool down at the first press on its button and puts the old one back', async () => {
    const { t } = farm;
    const chat = { channel: 'telegram', address: '7001' };
    await linkChat(chat);
    const desk = new CommandDesk({
      proposals: new ProposalRepository(t.database.db),
      accounts: t.accounts,
      settings: new SettingsService(t.settings, t.clock),
      readAs: t.app.readAs,
      actAs: t.app.actAs,
      clock: t.clock,
      onError: (error) => {
        throw error;
      },
      readAnswer: async () => null,
    });
    const who = { userId: socks, ...chat };
    const press = async (view: ProposalView, label: string) => {
      const button = view.rows.flat().find((one) => one.label === label);
      if (button === undefined) throw new Error(`No ${label} in ${JSON.stringify(view)}`);
      const { choice } = button;
      const next = await desk.answer(view.id, who, { revision: view.revision, choice });
      if (next === null) throw new Error('No such proposal');
      return next;
    };
    const wish = draft({ tool: null, filament: named('cat pink') });
    const own = 'change the spool on Tiger to cat pink';
    const [ask] = await desk.propose([wish], who, { mode: 'simple', own, forwarded: null });
    if (ask === undefined) throw new Error('Nothing proposed');
    const card = await press(ask, 'T0: №4 Cat PLA Black');
    expect(card.state).toBe('ready');
    expect(onHead(0)).toBe('4');
    const done = await press(card, '№5, 700 g left');
    expect(done).toMatchObject({
      state: 'done',
      text: 'Written down: Tiger, T0 has №5 Cat PLA Pink.',
    });
    expect(onHead(0)).toBe('5');
    const back = await press(done, 'Put №4 back');
    expect(back).toMatchObject({ state: 'done', rows: [] });
    expect(onHead(0)).toBe('4');
  });
});
