import type { SchedulerPlate } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type PrintFarm, printFarm, until } from './print-test-support.ts';

let farm: PrintFarm;
let plate: SchedulerPlate;
let admin: string;

beforeAll(async () => {
  farm = await printFarm();
  await farm.t.createUser('tabby', 'purr-purr-purr', ['admin']);
  admin = await farm.t.login('tabby', 'purr-purr-purr');
  plate = await farm.plateOf('Wand handles x4');
});

afterAll(async () => {
  await farm?.close();
});

const MIN = 60_000;

async function send(method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) {
  return farm.t.app.inject({
    method,
    url,
    cookies: { pb_session: admin },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
}

const decisionFor = async (printerId: string) =>
  (await send('GET', '/api/scheduler/decisions'))
    .json()
    .decisions.find((one: { printerId: string }) => one.printerId === printerId);

describe('a print block that asks for a person after it (spec 4.3.17, rethink 10.4)', {
  timeout: 30_000,
}, () => {
  it('holds the first start after the block for a confirmation, also without pre-heat', async () => {
    const tom = await farm.addPrinter('Tom');
    const walk = await farm.t.queues.forPrinter(tom.id);
    const manual = walk.own.find((queue) => queue.preset === 'manual');
    if (manual === undefined) throw new Error('No Manual queue');
    await farm.t.queues.addRow(
      manual.id,
      { plateIds: [plate.id], targets: { [farm.handle]: 8 }, rules: {} },
      { newAt: 1 },
    );
    // The plate's filament profile is linked to a filament, so only the block can make it wait.
    await farm.t.colours.linkProfile(farm.pla, ['7']);

    // "Vacuuming the cat room" for half an hour; prints wait for a person after it, no pre-heat.
    const until30 = new Date(farm.t.clock.now().getTime() + 30 * MIN).toISOString();
    const created = await send('POST', '/api/print-blocks', {
      scope: { kind: 'farm' },
      note: 'Vacuuming the cat room',
      timing: { kind: 'once', until: until30 },
      policy: { autoStartAfter: false },
    });
    expect(created.statusCode).toBe(201);

    await farm.t.farm.setMode(tom.id, 'auto');
    expect((await send('PUT', '/api/scheduler/mode', { mode: 'on' })).statusCode).toBe(200);
    await farm.t.player.run();
    expect((await decisionFor(tom.id))?.kind).not.toBe('start');
    expect(await farm.t.runs.open(tom.id)).toBeNull();

    // The block is over: the start Tom was held for waits for a person instead of heating.
    farm.t.clock.advance(31 * MIN);
    await farm.t.player.run();
    expect(await decisionFor(tom.id)).toMatchObject({
      outcome: 'waiting',
      start: { awaitsConfirmation: ['block'] },
    });
    // It still waits a minute later, and for as long as nobody confirms it.
    farm.t.clock.advance(MIN);
    await farm.t.player.run();
    expect((await decisionFor(tom.id))?.outcome).toBe('waiting');
    expect(await farm.t.runs.open(tom.id)).toBeNull();

    const confirmed = await send('POST', `/api/printers/${tom.id}/start-confirmation`, {});
    expect(confirmed.statusCode).toBe(200);
    await until('the player to start Tom', async () => (await farm.t.runs.open(tom.id)) !== null);
    await send('PUT', '/api/scheduler/mode', { mode: 'off' });
  });
});
