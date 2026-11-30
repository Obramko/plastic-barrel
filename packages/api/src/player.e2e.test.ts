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

async function put(path: string, body: Record<string, unknown>) {
  return farm.t.app.inject({
    method: 'PUT',
    url: path,
    cookies: { pb_session: admin },
    payload: body,
  });
}

async function get(path: string) {
  return farm.t.app.inject({ method: 'GET', url: path, cookies: { pb_session: admin } });
}

describe('the simple player on a simulated printer (rethink spec 7, 10.1, 11.3, 12)', () => {
  it('asks the same decide for the start dialog, starts a row’s plate on a printer in auto, and logs it', async () => {
    const whiskers = await farm.addPrinter('Whiskers');
    const walk = await farm.t.queues.forPrinter(whiskers.id);
    const manual = walk.location.find((queue) => queue.preset === 'manual');
    if (manual === undefined) throw new Error('No Manual queue');
    const row = await farm.t.queues.addRow(
      manual.id,
      { plateIds: [plate.id], targets: { [farm.handle]: 8 }, rules: {} },
      { newAt: 1 },
    );

    await farm.t.farm.setMode(whiskers.id, 'auto');
    // Auto starts off: no scheduler runs, so nothing suggests (rethink spec 11.6c).
    expect((await get('/api/scheduler/next')).json().decisions).toEqual([]);
    const off = (await get(`/api/printers/${whiskers.id}/next-row`)).json();
    expect(off).toMatchObject({ decision: null, off: true });
    // The dialog that turns auto starts on asks what would start at once; nothing starts.
    const suggested = (await get(`/api/printers/${whiskers.id}/next-row?asIfOn=true`)).json();
    expect(suggested.decision).toMatchObject({
      kind: 'start',
      outcome: 'suggested',
      start: { rowId: row.id, plateId: plate.id, queue: { id: manual.id, preset: 'manual' } },
    });
    expect(suggested.decision.sentence).toMatch(/^Whiskers takes Wand handles x4 from Manual: /);
    expect(await farm.t.runs.open(whiskers.id)).toBeNull();

    // The switch on: the player starts it with the row.
    expect((await put('/api/scheduler/mode', { mode: 'on' })).statusCode).toBe(200);
    // The plate's filament profile is linked to no filament, so the start waits for a person.
    await until(
      'the start to wait',
      async () =>
        (await get('/api/scheduler/decisions')).json().decisions[0]?.outcome === 'waiting',
    );
    const waiting = (await get('/api/scheduler/decisions')).json().decisions[0];
    expect(waiting.start.awaitsConfirmation).toEqual(['filament_unmapped']);
    expect(await farm.t.runs.open(whiskers.id)).toBeNull();
    const confirmed = await farm.t.app.inject({
      method: 'POST',
      url: `/api/printers/${whiskers.id}/start-confirmation`,
      cookies: { pb_session: admin },
      payload: {},
    });
    expect(confirmed.statusCode).toBe(200);
    await until(
      'the player to start Whiskers',
      async () => (await farm.t.runs.open(whiskers.id)) !== null,
    );
    const run = await farm.t.runs.open(whiskers.id);
    expect(run?.rowId).toBe(row.id);
    expect(run?.startedBy).toBeNull();

    // The player writes its decision once the start has opened the run, a moment later.
    const logged = async () =>
      (await get(`/api/scheduler/decision-log?printerId=${whiskers.id}`)).json();
    await until('the start in the decision log', async () => (await logged()).entries.length === 2);
    const log = await logged();
    expect(log.entries.map((entry: { outcome: string }) => entry.outcome)).toEqual([
      'started',
      'waiting',
    ]);
    expect(log.entries[0]).toMatchObject({
      kind: 'start',
      rowId: row.id,
      decision: { start: { plateName: 'Wand handles x4', queue: { preset: 'manual' } } },
    });
    const decisions = (await get('/api/scheduler/decisions')).json();
    expect(decisions.mode).toBe('on');
    // Whiskers prints now, so a later run has nothing to decide for it.
    expect(
      decisions.decisions.some((one: { printerId: string }) => one.printerId === whiskers.id),
    ).toBe(false);

    // Off again: nothing more starts and the decisions are empty.
    expect((await put('/api/scheduler/mode', { mode: 'off' })).statusCode).toBe(200);
    await until(
      'the decisions to empty',
      async () => (await get('/api/scheduler/decisions')).json().decisions.length === 0,
    );
  });

  it('leaves a printer in manual alone', async () => {
    const mittens = await farm.addPrinter('Mittens');
    await farm.t.farm.setMode(mittens.id, 'manual');
    expect((await put('/api/scheduler/mode', { mode: 'on' })).statusCode).toBe(200);
    await until(
      'a decision run',
      async () => (await get('/api/scheduler/decisions')).json().at !== null,
    );
    const decisions = (await get('/api/scheduler/decisions')).json();
    expect(
      decisions.decisions.some((one: { printerId: string }) => one.printerId === mittens.id),
    ).toBe(false);
    expect(await farm.t.runs.open(mittens.id)).toBeNull();
    await put('/api/scheduler/mode', { mode: 'off' });
  });
});
