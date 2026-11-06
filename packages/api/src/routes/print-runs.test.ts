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

async function fullSource(name: string): Promise<string> {
  const location = await farm.t.locations.default();
  const source = await farm.t.powerSources.create({ locationId: location.id, name, capacity: 1 });
  await farm.t.farm.announcePowerChanged(source.id);
  const heater = await farm.addPrinter(`${name} heater`, { powerSourceId: source.id });
  heater.sim.setStatus({ heater_bed: { temperature: 30, target: 60, power: 1 } });
  await until('the bed to heat', () => farm.t.farm.view(heater.id)?.state === 'heating');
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

  it('an unknown run answers 404', async () => {
    const answer = await send(
      'GET',
      '/api/print-runs/00000000-0000-4000-8000-000000000000',
      operator,
    );
    expect(answer.statusCode).toBe(404);
  });
});
