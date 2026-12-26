import type { Draft, Named } from '@plastic-barrel/core';
import type { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type PrintFarm, printFarm, until } from '../print-test-support.ts';
import { loadFilament, unloadFilament } from './filament.ts';
import type { CommandContext } from './model.ts';
import { chatPerson, chosen, commandContext, labels, stepOf } from './test-support.ts';

/** Tiger has two heads and macros that take one, Luna one nozzle, Oscar no macros at all. */
let farm: PrintFarm;
let socks: string;
const cats: Record<string, { id: string; sim: MoonrakerSim }> = {};

type FilamentDraft = Extract<Draft, { action: 'load_filament' | 'unload_filament' }>;
const cat = (name: string) => cats[name] as { id: string; sim: MoonrakerSim };
const named = (words: string): Named => ({ words, names: [] });
const load = (printer: string, tool: number | null = null): FilamentDraft => ({
  action: 'load_filament',
  printer: named(printer),
  tool,
});
const unload = (printer: string, tool: number | null = null): FilamentDraft => ({
  ...load(printer, tool),
  action: 'unload_filament',
});
const ALL = ['printers.view', 'printers.maintain'];
const ctx = (permissions = ALL) => commandContext(farm, chatPerson(socks, permissions));
const job = (name: string) => farm.t.farm.view(cat(name).id)?.snapshot.job.state;

beforeAll(async () => {
  farm = await printFarm();
  const { t } = farm;
  socks = (await t.createUser('socks', 'meow-meow', ['operator'])).id;
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  const admin = await t.login('whiskers', 'purr-purr');
  const macros = (sim: MoonrakerSim) => sim.addMacros({ FILAMENT_IN: {}, FILAMENT_OUT: {} });
  cats.Tiger = await farm.addPrinter('Tiger', {}, undefined, (sim) => {
    macros(sim);
    sim.giveTools([{ spoolId: null }, { spoolId: null }]);
    sim.addSecondNozzle();
  });
  cats.Luna = await farm.addPrinter('Luna', {}, undefined, macros);
  cats.Oscar = await farm.addPrinter('Oscar');
  for (const [name, more] of [
    ['Luna', {}],
    ['Tiger', { toolParam: 'TOOL' }],
  ] as const) {
    const bound = await t.app.inject({
      method: 'PUT',
      url: `/api/printers/${cat(name).id}/settings`,
      cookies: { pb_session: admin },
      payload: {
        loadFilamentMacro: { command: 'FILAMENT_IN', tempParam: 'TEMP', ...more },
        unloadFilamentMacro: { command: 'FILAMENT_OUT', tempParam: 'TEMP', ...more },
      },
    });
    expect(bound.statusCode, bound.body).toBe(200);
  }
}, 60_000);

beforeEach(async () => {
  if (['printing', 'paused'].includes(job('Luna') ?? '')) cat('Luna').sim.finishPrint('complete');
  await until('no print', () => !['printing', 'paused'].includes(job('Luna') ?? ''));
  const by = { userId: null, via: 'web' as const };
  await farm.t.farm.clearPlates([cat('Luna').id], by);
  await farm.t.farm.clearNeedsCheck([cat('Luna').id], by);
  await farm.t.farm.setMode(cat('Luna').id, 'auto');
});

afterAll(async () => {
  await farm?.close();
});

describe('loading and unloading filament', () => {
  it('asks for a temperature no print tells, then runs the macro at the button', async () => {
    const input = await unloadFilament.start(unload('Luna'), ctx());
    const ask = await unloadFilament.resolve(input, ctx());
    expect(ask).toMatchObject({
      kind: 'ask',
      text: 'The farm knows no last print there. Luna: how hot should the nozzle be?',
    });
    expect(labels(ask)).toEqual([
      ['200 °C'],
      ['220 °C'],
      ['240 °C'],
      ['260 °C'],
      ['Another temperature', 'Cancel'],
    ]);
    const ready = chosen(input, ask, '240 °C');
    const card = await unloadFilament.resolve(ready, ctx());
    expect(card).toMatchObject({
      kind: 'card',
      text: 'Unload filament: Luna? The nozzle heats to 240 °C.\nThe printer goes to manual mode.',
    });
    expect(labels(card)).toEqual([['Unload', 'No'], ['Another temperature']]);
    expect(cat('Luna').sim.macroRuns).toEqual([]);

    expect(await unloadFilament.run(ready, 'run', ctx())).toMatchObject({
      state: 'done',
      text: expect.stringMatching(/^Luna: the filament is unloaded\./),
    });
    expect(cat('Luna').sim.macroRuns).toEqual(['FILAMENT_OUT TEMP=240']);
  });

  it('takes a typed temperature the app would take', async () => {
    const input = await loadFilament.start(load('Luna'), ctx());
    expect(await loadFilament.typed(input, 235, ctx())).toMatchObject({ tempC: 235 });
    expect(await loadFilament.typed(input, 90, ctx())).toBeNull();
    expect(await loadFilament.typed(input, 400, ctx())).toBeNull();
  });

  it('asks which head, and asks to put the filament in before a load', async () => {
    const input = await loadFilament.start(load('Tiger'), ctx());
    const ask = await loadFilament.resolve(input, ctx());
    expect(ask).toMatchObject({ kind: 'ask', text: 'Which head of Tiger?' });
    expect(labels(ask)).toEqual([['T0'], ['T1'], ['Cancel']]);
    const ready = { ...chosen(input, ask, 'T1'), tempC: 220 };
    const card = await loadFilament.resolve(ready, ctx());
    expect(card.kind === 'card' && card.text).toMatch(
      /^Load filament: Tiger, T1\? The nozzle heats to 220 °C\.\nPut the filament into the head/,
    );
    expect(await loadFilament.run(ready, 'run', ctx())).toMatchObject({ state: 'done' });
    expect(cat('Tiger').sim.macroRuns.at(-1)).toBe('FILAMENT_IN TEMP=220 TOOL=1');
  });

  it('does not wait for a printer that takes minutes, and reads the end from its log', async () => {
    const input = { ...(await unloadFilament.start(unload('Luna'), ctx())), tempC: 240 };
    let finish: (answer: { status: number; body: unknown }) => void = () => {};
    const slow: CommandContext = {
      ...ctx(),
      act: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    };
    const result = await unloadFilament.run(input, 'run', slow);
    expect(result).toMatchObject({
      state: 'waiting',
      text: 'Luna heats to 240 °C and unloads the filament. I will write here when it is done.',
    });
    farm.t.clock.advance(1000);
    const { outcome } = await unloadFilament.run(input, 'run', {
      ...slow,
      now: farm.t.clock.now(),
    });
    expect(await unloadFilament.settle?.(outcome, ctx())).toBeNull();
    finish({ status: 204, body: null });

    await unloadFilament.run(input, 'run', ctx());
    expect(await unloadFilament.settle?.(outcome, ctx())).toMatchObject({ state: 'done' });
  });

  it('tells what the printer answered when it failed late', async () => {
    farm.t.clock.advance(1000);
    const { sim, id } = cat('Luna');
    const at = farm.t.clock.now().toISOString();
    const input = { ...(await loadFilament.start(load('Luna'), ctx())), tempC: 220 };
    sim.fail('printer.gcode.script', 'Extrude below minimum temp');
    const now = await loadFilament.run(input, 'run', ctx());
    sim.fail('printer.gcode.script', null);
    expect(now).toMatchObject({ state: 'failed' });
    expect(now.text).toContain('Extrude below minimum temp');
    const late = await loadFilament.settle?.({ printerId: id, head: 'Luna', at }, ctx());
    expect(late).toMatchObject({ state: 'failed' });
    expect(late?.text).toContain('Extrude below minimum temp');
  });

  it('refuses while a print runs, without macros and without the permission', async () => {
    const { sim } = cat('Luna');
    sim.files.put('ball.gcode', new Uint8Array(1));
    sim.startPrint('ball.gcode');
    await until('Luna prints', () => job('Luna') === 'printing');
    const input = await unloadFilament.start(unload('Luna'), ctx());
    expect(await unloadFilament.resolve(input, ctx())).toEqual({
      kind: 'refuse',
      text: 'Luna: a print runs there.',
      passing: true,
    });
    const oscar = await unloadFilament.start(unload('Oscar'), ctx());
    expect(await unloadFilament.resolve(oscar, ctx())).toMatchObject({
      kind: 'refuse',
      text: expect.stringMatching(/^Oscar has no macro for this\./),
    });
    const may = ctx(['printers.view']);
    expect(await unloadFilament.resolve(oscar, may)).toEqual({
      kind: 'refuse',
      text: 'You may not do this: it takes the permission “Maintain printers”.',
    });
  });

  it('does not start beside a guided filament change', async () => {
    const id = cat('Luna').id;
    const input = { ...(await loadFilament.start(load('Luna'), ctx())), tempC: 220 };
    const open: CommandContext = ctx();
    const printers = await open.book.printers();
    open.book.printers = async () =>
      printers.map((one) => (one.id === id ? { ...one, filamentChange: { step: 'pull' } } : one));
    expect(await loadFilament.resolve(input, open)).toMatchObject({
      kind: 'refuse',
      text: expect.stringContaining('a filament change is open there'),
    });
  });

  it('offers another temperature on the card', async () => {
    const input = { ...(await loadFilament.start(load('Luna'), ctx())), tempC: 220 };
    const card = await loadFilament.resolve(input, ctx());
    expect(stepOf(card, 'Another temperature')).toEqual({
      do: 'type',
      what: 'number',
      text: 'Luna: how hot should the nozzle be?',
    });
  });
});
