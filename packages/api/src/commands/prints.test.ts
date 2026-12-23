import type { Draft, Named } from '@plastic-barrel/core';
import type { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type PrintFarm, printFarm, until } from '../print-test-support.ts';
import { cancelPrint, pausePrint, resumePrint } from './prints.ts';
import { chatPerson, chosen, commandContext, labels, stepOf } from './test-support.ts';

const ALL = ['printers.view', 'prints.pause', 'prints.cancel', 'prints.start'];

let farm: PrintFarm;
let socks: string;
const cats: Record<string, { id: string; sim: MoonrakerSim }> = {};

const cat = (name: string) => cats[name] as { id: string; sim: MoonrakerSim };
const job = (name: string) => farm.t.farm.view(cat(name).id)?.snapshot.job.state;
const named = (words: string): Named => ({ words, names: [] });
const draft = (action: 'pause_print' | 'resume_print' | 'cancel_print', ...words: string[]) =>
  ({ action, printers: words.map(named) }) as Extract<Draft, { printers: Named[] }>;
const ctx = (permissions = ALL, own = '') =>
  commandContext(farm, chatPerson(socks, permissions), { own });

async function print(name: string, file: string): Promise<void> {
  const { sim } = cat(name);
  sim.files.put(file, new Uint8Array(1));
  sim.startPrint(file);
  await until(`${name} prints`, () => job(name) === 'printing');
}

beforeAll(async () => {
  farm = await printFarm();
  socks = (await farm.t.createUser('socks', 'meow-meow', ['operator'])).id;
  for (const name of ['Tiger', 'Luna', 'Luna two']) cats[name] = await farm.addPrinter(name);
}, 60_000);

afterAll(async () => {
  await farm?.close();
});

beforeEach(async () => {
  for (const name of Object.keys(cats)) {
    if (job(name) === 'printing' || job(name) === 'paused') cat(name).sim.finishPrint('complete');
    await until('no print', () => job(name) !== 'printing' && job(name) !== 'paused');
    const by = { userId: null, via: 'web' as const };
    await farm.t.farm.clearPlates([cat(name).id], by);
    await farm.t.farm.clearNeedsCheck([cat(name).id], by);
  }
});

describe('pausing prints', () => {
  it('shows what the printer prints, and pauses it at the button', async () => {
    await print('Tiger', 'wand-handles.gcode');
    const input = await pausePrint.start(draft('pause_print', 'tiger'), ctx());
    const card = await pausePrint.resolve(input, ctx());
    expect(card).toMatchObject({ kind: 'card' });
    if (card.kind !== 'card') return;
    expect(card.text).toMatch(/^Pause Tiger\? It prints wand-handles/);
    expect(labels(card)).toEqual([['Pause', 'No']]);
    expect(job('Tiger')).toBe('printing');

    const result = await pausePrint.run(input, 'run', ctx());
    expect(result).toMatchObject({ state: 'done', text: 'Tiger is paused.', undo: 'Resume' });
    await until('paused', () => job('Tiger') === 'paused');
    const undone = await pausePrint.undo?.(result.outcome, ctx());
    expect(undone).toMatchObject({ state: 'done', text: 'Tiger prints on.' });
    await until('printing', () => job('Tiger') === 'printing');
  });

  it('goes on only from the pause it made, and names the printers it left', async () => {
    await print('Tiger', 'wand-handles.gcode');
    await print('Luna', 'ball.gcode');
    const input = await pausePrint.start(draft('pause_print', 'Tiger', 'Luna'), ctx());
    const { outcome } = await pausePrint.run(input, 'run', ctx());
    await until('paused', () => job('Tiger') === 'paused' && job('Luna') === 'paused');
    // Somebody went on with it, and later it was paused for another reason.
    cat('Tiger').sim.resumePrint();
    await until('printing', () => job('Tiger') === 'printing');
    farm.t.clock.advance(5 * 60_000);
    cat('Tiger').sim.pausePrint();
    await until('paused again', () => job('Tiger') === 'paused');

    expect(await pausePrint.undo?.(outcome, ctx())).toMatchObject({
      state: 'done',
      text: 'Luna prints on.\nThat pause is over already: Tiger.',
    });
    await until('Luna prints', () => job('Luna') === 'printing');
    expect(job('Tiger')).toBe('paused');
    expect(await pausePrint.undo?.(outcome, ctx())).toMatchObject({ state: 'failed' });
    expect(job('Tiger')).toBe('paused');
  });

  it('gives a new card when another print began meanwhile', async () => {
    await print('Tiger', 'first.gcode');
    const input = await pausePrint.start(draft('pause_print', 'Tiger'), ctx());
    const before = await pausePrint.resolve(input, ctx());
    cat('Tiger').sim.finishPrint('complete');
    await until('ended', () => job('Tiger') === 'complete');
    await farm.t.farm.clearPlates([cat('Tiger').id], { userId: null, via: 'web' });
    await print('Tiger', 'second.gcode');
    const after = await pausePrint.resolve(input, ctx());
    expect(before.kind === 'card' && after.kind === 'card').toBe(true);
    if (before.kind !== 'card' || after.kind !== 'card') return;
    expect(after.same).not.toBe(before.same);
  });

  it('asks which printer when several fit, and offers the others when none does', async () => {
    await print('Luna two', 'ball.gcode');
    const input = await pausePrint.start(
      { action: 'pause_print', printers: [{ words: 'the moon', names: ['Luna two', 'Luna'] }] },
      ctx(),
    );
    const ask = await pausePrint.resolve(input, ctx());
    expect(ask).toMatchObject({ kind: 'ask', text: 'Which printer is “the moon”?' });
    expect(labels(ask)).toEqual([['Luna two'], ['Luna'], ['Something else', 'Cancel']]);
    const card = await pausePrint.resolve(chosen(input, ask, 'Luna two'), ctx());
    expect(card).toMatchObject({ kind: 'card' });
  });

  it('says why a printer cannot, and goes on with the others', async () => {
    await print('Tiger', 'ball.gcode');
    const input = await pausePrint.start(draft('pause_print', 'Tiger', 'Luna'), ctx());
    const card = await pausePrint.resolve(input, ctx());
    expect(card.kind === 'card' && card.text).toMatch(/Luna: nothing prints there\./);
    const idle = await pausePrint.start(draft('pause_print', 'Luna'), ctx());
    expect(await pausePrint.resolve(idle, ctx())).toEqual({
      kind: 'refuse',
      text: 'Luna: nothing prints there.',
    });
  });

  it('says which permission is missing', async () => {
    await print('Tiger', 'ball.gcode');
    const may = ctx(['printers.view']);
    const input = await pausePrint.start(draft('pause_print', 'Tiger'), may);
    expect(await pausePrint.resolve(input, may)).toEqual({
      kind: 'refuse',
      text: 'You may not do this: it takes the permission “Pause and resume prints”.',
    });
  });
});

describe('a pause that Klipper takes later', () => {
  const waiting = async (raisedAt = new Date(0).toISOString()) => {
    const { book } = ctx();
    const run = (await book.openRuns()).find(({ printerId }) => printerId === cat('Tiger').id);
    const print = `${cat('Tiger').id}/${run?.id ?? ''}/ball.gcode`;
    const one = { id: cat('Tiger').id, name: 'Tiger', print, state: 'waiting', text: '' };
    return { action: 'pause', toCancel: false, at: raisedAt, printers: [one] };
  };

  it('is told once the print stands, and not before', async () => {
    await print('Tiger', 'ball.gcode');
    const outcome = await waiting(farm.t.clock.now().toISOString());
    expect(await pausePrint.settle?.(outcome, ctx())).toBeNull();
    cat('Tiger').sim.pausePrint();
    await until('paused', () => job('Tiger') === 'paused');
    expect(await pausePrint.settle?.(outcome, ctx())).toMatchObject({
      state: 'done',
      text: 'Tiger is paused.',
      undo: 'Resume',
    });
  });

  it('says that the print ended before it', async () => {
    await print('Tiger', 'ball.gcode');
    const outcome = await waiting();
    cat('Tiger').sim.finishPrint('complete');
    await until('ended', () => job('Tiger') === 'complete');
    expect(await pausePrint.settle?.(outcome, ctx())).toMatchObject({
      state: 'failed',
      text: 'Tiger: the print ended before that.',
    });
  });
});

describe('resuming prints', () => {
  it('asks first too, and says that the nozzle heats up', async () => {
    await print('Tiger', 'ball.gcode');
    cat('Tiger').sim.pausePrint();
    cat('Tiger').sim.setStatus({ extruder: { temperature: 40, target: 0 } });
    await until('paused and cold', () => {
      const view = farm.t.farm.view(cat('Tiger').id);
      const nozzle = view?.snapshot.heaters.find(({ id }) => id === 'extruder');
      return job('Tiger') === 'paused' && nozzle?.target === 0;
    });
    const input = await resumePrint.start(draft('resume_print', 'Tiger'), ctx());
    const card = await resumePrint.resolve(input, ctx());
    expect(card.kind === 'card' && card.text).toMatch(/^Go on with the print on Tiger\?/);
    expect(card.kind === 'card' && card.text).toMatch(/nozzle heats up first/);
    expect(labels(card)).toEqual([['Resume', 'No']]);
  });

  it('refuses a printer that is not paused', async () => {
    await print('Tiger', 'ball.gcode');
    const input = await resumePrint.start(draft('resume_print', 'Tiger'), ctx());
    expect(await resumePrint.resolve(input, ctx())).toEqual({
      kind: 'refuse',
      text: 'Tiger: its print is not paused.',
    });
  });
});

describe('cancelling a print', () => {
  it('pauses first, then offers to continue or to cancel on rows of their own', async () => {
    await print('Tiger', 'ball.gcode');
    const input = await cancelPrint.start(draft('cancel_print', 'Tiger'), ctx());
    const first = await cancelPrint.resolve(input, ctx());
    expect(first.kind === 'card' && first.text).toMatch(/^Pause Tiger first\? It prints ball/);
    expect(labels(first)).toEqual([['Pause', 'No']]);

    const paused = await cancelPrint.run(input, 'run', ctx());
    expect(paused).toMatchObject({ state: 'again' });
    await until('paused', () => job('Tiger') === 'paused');
    const next = { ...input, ...paused.patch };
    const second = await cancelPrint.resolve(next, ctx());
    expect(second).toMatchObject({
      kind: 'card',
      text: 'Tiger is paused. What next?',
      remindMs: 30 * 60_000,
    });
    expect(labels(second)).toEqual([['Continue the print'], ['Cancel the print']]);
    expect(stepOf(second, 'Cancel the print')).toEqual({ do: 'run', how: 'cancel' });

    const cancelled = await cancelPrint.run(next, 'cancel', ctx());
    expect(cancelled).toMatchObject({ state: 'done', text: 'The print on Tiger is cancelled.' });
    expect(cancelled.undo).toBeUndefined();
    await until('cancelled', () => job('Tiger') === 'cancelled');
  });

  it('goes to the second step on a paused printer, and can go on instead', async () => {
    await print('Tiger', 'ball.gcode');
    cat('Tiger').sim.pausePrint();
    await until('paused', () => job('Tiger') === 'paused');
    const input = await cancelPrint.start(draft('cancel_print', 'Tiger'), ctx());
    const card = await cancelPrint.resolve(input, ctx());
    expect(labels(card)).toEqual([['Continue the print'], ['Cancel the print']]);
    expect(await cancelPrint.run(input, 'resume', ctx())).toMatchObject({
      state: 'done',
      text: 'Tiger prints on.',
    });
  });

  it('cancels one print at a time', async () => {
    const input = await cancelPrint.start(draft('cancel_print', 'Tiger', 'Luna'), ctx());
    expect(await cancelPrint.resolve(input, ctx())).toEqual({
      kind: 'refuse',
      text: 'One message cancels one print. Write which printer first.',
    });
  });
});
