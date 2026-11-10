import type { SchedulerPlate } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type PrintFarm, printFarm, until } from '../print-test-support.ts';

let farm: PrintFarm;
let operator: string;
let admin: string;
let plate: SchedulerPlate;

function send(method: 'GET' | 'POST', url: string, session: string, payload?: unknown) {
  return farm.t.app.inject({
    method,
    url,
    cookies: { pb_session: session },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
}

async function startOn(id: string): Promise<string> {
  const answer = await send('POST', `/api/printers/${id}/print`, operator, {
    versionId: plate.versionId,
    allocation: [],
    spool: null,
    overrideBlock: false,
    power: 'wait',
  });
  expect(answer.statusCode).toBe(202);
  return answer.json().runId;
}

/** A source of one unit that the farm's own pre-heat on another printer holds: its bed never warms. */
async function fullSource(name: string): Promise<string> {
  const location = await farm.t.locations.default();
  const source = await farm.t.powerSources.create({ locationId: location.id, name, capacity: 1 });
  await farm.t.farm.announcePowerChanged(source.id);
  const heater = await farm.addPrinter(`${name} heater`, { powerSourceId: source.id });
  heater.sim.setHeatRate('heater_bed', 0);
  const runId = await startOn(heater.id);
  await until('the pre-heat', async () => (await farm.t.runs.get(runId))?.state === 'preheating');
  return source.id;
}

beforeAll(async () => {
  farm = await printFarm();
  await farm.t.createUser('whiskers', 'purr-purr', ['admin']);
  await farm.t.createUser('mittens', 'mew-mew-mew', ['operator']);
  admin = await farm.t.login('whiskers', 'purr-purr');
  operator = await farm.t.login('mittens', 'mew-mew-mew');
  plate = await farm.plateOf('Wand handles x4');
});

afterAll(async () => {
  await farm?.close();
});

describe('run routes', () => {
  it('open runs list the run waiting for power', async () => {
    const source = await fullSource('First socket');
    const { id } = await farm.addPrinter('Tiger', { powerSourceId: source });
    const runId = await startOn(id);
    await until(
      'the wait',
      async () => (await farm.t.runs.get(runId))?.state === 'waiting_for_power',
    );
    const preview = await send(
      'GET',
      `/api/printers/${id}/start-preview?versionId=${plate.versionId}`,
      operator,
    );
    expect(preview.json().power).toEqual({ free: false, source: 'First socket' });
    const answer = await send('GET', '/api/print-runs?open=true', operator);
    expect(answer.statusCode).toBe(200);
    expect(answer.json().map((run: { id: string }) => run.id)).toContain(runId);
    const cancel = await send('POST', `/api/print-runs/${runId}/cancel`, operator);
    expect(cancel.statusCode).toBe(204);
    expect((await farm.t.runs.get(runId))?.outcome).toBe('cancelled');
  });

  it('a printer with a run waiting for power cannot be archived', async () => {
    const source = await fullSource('Second socket');
    const { id } = await farm.addPrinter('Socks', { powerSourceId: source });
    const runId = await startOn(id);
    await until(
      'the wait',
      async () => (await farm.t.runs.get(runId))?.state === 'waiting_for_power',
    );
    const answer = await send('POST', `/api/printers/${id}/archive`, admin);
    expect(answer.statusCode).toBe(409);
    expect(answer.json().code).toBe('printer_has_run');
    await send('POST', `/api/print-runs/${runId}/cancel`, operator);
  });

  it('cancel after starting answers 409 too_late', async () => {
    const { id, sim } = await farm.addPrinter('Luna');
    const runId = await startOn(id);
    await until('the target', () => (farm.t.farm.view(id)?.snapshot.heaters[0]?.target ?? 0) > 0);
    sim.tick(1000);
    await until('the print', async () => (await farm.t.runs.get(runId))?.state === 'printing');
    const answer = await send('POST', `/api/print-runs/${runId}/cancel`, operator);
    expect(answer.statusCode).toBe(409);
    expect(answer.json().code).toBe('too_late');
  });

  it('an unclear start is answered through resolve', async () => {
    const { id, sim } = await farm.addPrinter('Mittens');
    sim.failNextPrintStart('silent');
    const runId = await startOn(id);
    await until('the target', () => (farm.t.farm.view(id)?.snapshot.heaters[0]?.target ?? 0) > 0);
    sim.tick(1000);
    await until('unclear', async () => (await farm.t.runs.get(runId))?.state === 'unclear');
    const answer = await send('POST', `/api/print-runs/${runId}/resolve`, operator, {
      printing: false,
    });
    expect(answer.statusCode).toBe(204);
    expect(await farm.t.runs.get(runId)).toMatchObject({ state: 'ended', outcome: 'error' });
    const late = await send('POST', `/api/print-runs/${runId}/resolve`, operator, {
      printing: false,
    });
    expect(late.statusCode).toBe(409);
  });

  it('the runs of a printer are listed newest first', async () => {
    const { id } = await farm.addPrinter('Oscar');
    const runId = await startOn(id);
    await send('POST', `/api/print-runs/${runId}/cancel`, operator);
    const answer = await send('GET', `/api/print-runs?printerId=${id}&limit=5`, operator);
    expect(answer.json().map((run: { id: string }) => run.id)).toEqual([runId]);
  });

  it('a batch lists the runs that print for it, and an order its own', async () => {
    const { order } = await farm.t.orders.create(
      {
        name: 'Cat wands',
        priority: 1,
        deadline: null,
        target: { kind: 'part', partId: farm.handle, count: 4 },
        batchSize: 4,
        parts: [],
      },
      { userId: null },
    );
    const batchId = order.batches[0]?.id ?? '';
    const { id } = await farm.addPrinter('Oreo');
    const run = await farm.t.runs.create({
      printerId: id,
      printerName: 'Oreo',
      versionId: plate.versionId,
      source: 'manager',
      startedBy: null,
      path: 'Wand handles x4.gcode',
      state: 'printing',
      yields: { [farm.handle]: 4 },
      allocation: [{ orderId: order.id, batchId, partId: farm.handle, count: 4 }],
      slots: [],
      overrides: { block: null, overBudget: false },
      at: farm.t.clock.now(),
    });
    const ids = async (query: string) =>
      (await send('GET', `/api/print-runs?${query}`, operator))
        .json()
        .map((listed: { id: string }) => listed.id);
    expect(await ids(`batchId=${batchId}`)).toEqual([run.id]);
    expect(await ids(`orderId=${order.id}`)).toEqual([run.id]);
    expect(await ids(`orderId=00000000-0000-4000-8000-000000000000`)).toEqual([]);
    await farm.t.runs.setState(run.id, 'ended', farm.t.clock.now(), { outcome: 'cancelled' });
  });

  it('a version lists where it printed', async () => {
    const listed = (
      await send('GET', `/api/print-runs?versionId=${plate.versionId}`, operator)
    ).json();
    expect(listed.length).toBeGreaterThan(0);
    expect(listed.every((run: { versionId: string }) => run.versionId === plate.versionId)).toBe(
      true,
    );
    expect(listed[0].printerName).toBeTruthy();
    expect(listed[0].spoolChanges).toEqual([]);
  });

  it('a plate lists the runs of all its versions', async () => {
    const listed = (await send('GET', `/api/print-runs?plateId=${plate.id}`, operator)).json();
    expect(listed.length).toBeGreaterThan(0);
    expect(listed.every((run: { plate: { id: string } }) => run.plate.id === plate.id)).toBe(true);
  });

  it('a run lists how many of each part its printer skipped', async () => {
    const { id } = await farm.addPrinter('Pepper');
    const runId = await startOn(id);
    const partId = Object.keys((await farm.t.runs.get(runId))?.yields ?? {})[0] ?? '';
    await farm.t.database.db
      .insertInto('plate_version_objects')
      .values(
        ['handle_1', 'handle_2', 'purge_line'].map((name, position) => ({
          version_id: plate.versionId,
          position,
          name,
          outline: null,
          part_id: name === 'purge_line' ? null : partId,
        })),
      )
      .execute();
    await farm.t.runs.setExcluded(runId, ['handle_1', 'handle_2', 'purge_line', 'laser_mouse']);
    const answer = await send('GET', `/api/print-runs/${runId}`, operator);
    expect(answer.statusCode).toBe(200);
    expect(answer.json().excludedParts).toEqual({ [partId]: 2 });
    const untouched = await send('GET', `/api/print-runs?printerId=${id}`, operator);
    expect(untouched.json()[0].excludedParts).toEqual({ [partId]: 2 });
  });

  it('an unknown run answers 404', async () => {
    const answer = await send(
      'GET',
      '/api/print-runs/00000000-0000-4000-8000-000000000000',
      operator,
    );
    expect(answer.statusCode).toBe(404);
  });
});
