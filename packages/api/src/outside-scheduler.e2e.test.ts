import type { SchedulerPlate } from '@plastic-barrel/core';
import { connect } from '@plastic-barrel/example-longest-plate-first';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type PrintFarm, printFarm, until } from './print-test-support.ts';

/**
 * An outside scheduler end to end (rethink spec 11.6): "Longest plate first" from the examples,
 * connected to a farm on simulated printers over HTTP and the event stream.
 */
let farm: PrintFarm;
let plate: SchedulerPlate;
let admin: string;
let url: string;
let token: string;

beforeAll(async () => {
  farm = await printFarm();
  await farm.t.createUser('tabby', 'purr-purr-purr', ['admin']);
  admin = await farm.t.login('tabby', 'purr-purr-purr');
  plate = await farm.plateOf('Wand handles x4');
  url = await farm.t.app.listen({ host: '127.0.0.1', port: 0 });
  token = (
    await farm.t.app.inject({
      method: 'POST',
      url: '/api/tokens',
      cookies: { pb_session: admin },
      payload: { name: 'longest plate first', permissions: ['scheduler.decide'] },
    })
  ).json().token;
});

afterAll(async () => {
  await farm?.close();
});

const as = (method: 'GET' | 'PUT' | 'POST', path: string, payload?: object) =>
  farm.t.app.inject({
    method,
    url: path,
    cookies: { pb_session: admin },
    ...(payload === undefined ? {} : { payload }),
  });
const asScheduler = (method: 'GET' | 'PUT' | 'POST', path: string, payload?: object) =>
  farm.t.app.inject({
    method,
    url: path,
    headers: { authorization: `Bearer ${token}` },
    ...(payload === undefined ? {} : { payload }),
  });

describe('an outside scheduler on simulated printers (rethink spec 11.6)', () => {
  it('reads its request, a bad answer is dropped with the reason, its answer starts, and the player takes the queue back', async () => {
    // Registered as the example registers, so the queue can name it.
    await asScheduler('PUT', '/api/schedulers/longest-plate-first', {
      name: 'Longest plate first',
      imagines: true,
    });
    const whiskers = await farm.addPrinter('Whiskers');
    const walk = await farm.t.queues.forPrinter(whiskers.id);
    const rest = walk.location.find((queue) => queue.preset === 'rest');
    if (rest === undefined) throw new Error('No queue The rest');
    const row = await farm.t.queues.addRow(
      rest.id,
      { plateIds: [plate.id], targets: { [farm.handle]: 8 }, rules: {} },
      { newAt: 1 },
    );
    expect(
      (await as('PUT', `/api/queues/${rest.id}/scheduler`, { schedulerId: 'longest-plate-first' }))
        .statusCode,
    ).toBe(200);
    await farm.t.farm.setMode(whiskers.id, 'auto');
    expect((await as('PUT', '/api/scheduler/mode', { mode: 'on' })).statusCode).toBe(200);

    // Whiskers reached The rest: the farm asks the scheduler and starts nothing meanwhile.
    await until(
      'a request for Whiskers',
      async () => (await asScheduler('GET', '/api/scheduler/request')).json().request !== null,
    );
    const { request } = (await asScheduler('GET', '/api/scheduler/request')).json();
    expect(request.printerIds).toEqual([whiskers.id]);
    const asked = request.input.printers[0];
    expect(asked.queueIds).toEqual([rest.id]);
    expect(asked.candidates).toEqual([
      expect.objectContaining({ rowId: row.id, plateId: plate.id, refusal: null }),
    ]);
    expect(await farm.t.runs.open(whiskers.id)).toBeNull();

    // A bad answer: a row that does not exist. Dropped, with the reason in the decision log.
    const bad = await asScheduler('POST', '/api/scheduler/decisions', {
      requestId: request.id,
      decisions: [
        {
          printerId: whiskers.id,
          kind: 'start',
          rowId: '00000000-0000-4000-8000-00000000c0de',
          plateId: plate.id,
          sentence: 'Whiskers takes a row nobody laid out.',
        },
      ],
    });
    expect(bad.json().outcomes).toEqual([
      { printerId: whiskers.id, outcome: 'dropped', reason: 'row_gone' },
    ]);
    const answered = await as('GET', '/api/scheduler/decision-log');
    expect(answered.statusCode, answered.body).toBe(200);
    const log = answered.json().entries;
    expect(log[0]).toMatchObject({
      scheduler: 'longest-plate-first',
      outcome: 'dropped',
      outcomeReason: 'row_gone',
    });

    // The example connects and answers: the plate's filament is linked to no filament, so the
    // start waits for a person, who confirms it.
    const lines: string[] = [];
    const errors: unknown[] = [];
    const example = connect({
      url,
      token,
      pollMs: 500,
      onError: (error) => errors.push(error),
      log: (line) => lines.push(line),
    });
    try {
      await example.ready;
      await until('the example to answer', async () =>
        lines.some((line) => line.startsWith(`${whiskers.id}: waiting`)),
      );
      const waiting = (await as('GET', '/api/scheduler/decision-log')).json().entries[0];
      expect(waiting).toMatchObject({ scheduler: 'longest-plate-first', outcome: 'waiting' });
      expect(waiting.sentence).toMatch(/^Whiskers takes Wand handles x4: at .*, the longest plate/);
      const confirmed = await as('POST', `/api/printers/${whiskers.id}/start-confirmation`, {});
      expect(confirmed.statusCode).toBe(200);
      await until(
        'the example’s plate to start',
        async () => (await farm.t.runs.open(whiskers.id)) !== null,
      );
      expect((await farm.t.runs.open(whiskers.id))?.rowId).toBe(row.id);

      // The queue goes back to the simple player: Mittens, ready later, is decided by it.
      expect(
        (await as('PUT', `/api/queues/${rest.id}/scheduler`, { schedulerId: 'player' })).statusCode,
      ).toBe(200);
      const mittens = await farm.addPrinter('Mittens');
      await farm.t.farm.setMode(mittens.id, 'auto');
      await until('the player to decide for Mittens', async () =>
        (await as('GET', '/api/scheduler/decision-log'))
          .json()
          .entries.some(
            (entry: { scheduler: string; printerName: string }) =>
              entry.scheduler === 'player' && entry.printerName === 'Mittens',
          ),
      );
      expect(errors).toEqual([]);
    } finally {
      example.close();
      await as('PUT', '/api/scheduler/mode', { mode: 'off' });
    }
  });

  it('hears a new request on the event stream, without polling', async () => {
    const lines: string[] = [];
    const errors: unknown[] = [];
    const example = connect({
      url,
      token,
      pollMs: 600_000,
      onError: (error) => errors.push(error),
      log: (line) => lines.push(line),
    });
    try {
      await example.ready;
      const socks = await farm.addPrinter('Socks');
      const walk = await farm.t.queues.forPrinter(socks.id);
      const night = walk.location.find((queue) => queue.preset === 'night');
      if (night === undefined) throw new Error('No queue Night');
      await farm.t.queues.addRow(
        night.id,
        { plateIds: [plate.id], targets: { [farm.handle]: 4 }, rules: {} },
        { newAt: 1 },
      );
      await as('PUT', `/api/queues/${night.id}/scheduler`, { schedulerId: 'longest-plate-first' });
      expect((await as('PUT', '/api/scheduler/mode', { mode: 'on' })).statusCode).toBe(200);
      // The request opens after the example's first read, so only the stream can tell it.
      await farm.t.farm.setMode(socks.id, 'auto');
      await until('the example to answer for Socks', async () =>
        lines.some((line) => line.startsWith(`${socks.id}: `)),
      );
      expect(errors).toEqual([]);
    } finally {
      example.close();
      await as('PUT', '/api/scheduler/mode', { mode: 'off' });
    }
  });
});
