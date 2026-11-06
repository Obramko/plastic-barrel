import type { SchedulerPlate } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type PrintFarm, printFarm, until } from '../print-test-support.ts';

let farm: PrintFarm;
let admin: string;
let operator: string;
let plate: SchedulerPlate;

function send(method: 'GET' | 'POST', url: string, session: string, payload?: unknown) {
  return farm.t.app.inject({
    method,
    url,
    cookies: { pb_session: session },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
}

const start = (printerId: string, session: string, change: Record<string, unknown> = {}) =>
  send('POST', `/api/printers/${printerId}/print`, session, {
    versionId: plate.versionId,
    allocation: [],
    spool: null,
    overrideBlock: false,
    power: 'wait',
    ...change,
  });

const once = (session: string, id: string, path: string, change: Record<string, unknown> = {}) =>
  send('POST', `/api/printers/${id}/print`, session, {
    path,
    sizeBytes: 8,
    modifiedAt: '2026-11-06T10:00:00.000Z',
    spool: null,
    overrideBlock: false,
    power: 'wait',
    ...change,
  });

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

describe('start routes', () => {
  it('the plates of Luna list only the printable ones', async () => {
    const { id } = await farm.addPrinter('Luna');
    const other = await farm.t.models.createProfile({
      modelId: (await farm.t.models.listModels())[0]?.id ?? '',
      name: 'Kitten Mini 0.6',
      variant: '0.6',
      nozzleDiameters: [0.6],
    });
    await farm.t.plates.create({
      name: 'For another printer',
      printerProfileId: other.id,
      requiredTags: [],
    });
    const answer = await send('GET', `/api/printers/${id}/plates`, operator);
    expect(answer.statusCode).toBe(200);
    expect(answer.json().printable).toEqual([
      expect.objectContaining({
        plateId: plate.id,
        plateName: 'Wand handles x4',
        versionId: plate.versionId,
        durationS: 3600,
        grams: 41.3,
        onPrinter: false,
      }),
    ]);
    expect(answer.json().hurdles).toEqual([]);
  });

  it('a start preview proposes lines and shows no refusal on a free printer', async () => {
    const { id } = await farm.addPrinter('Preview');
    const answer = await send(
      'GET',
      `/api/printers/${id}/start-preview?versionId=${plate.versionId}`,
      operator,
    );
    expect(answer.statusCode).toBe(200);
    expect(answer.json()).toMatchObject({
      allocation: [{ orderId: null, batchId: null, partId: farm.handle, count: 4 }],
      warnings: [],
      block: null,
      power: null,
      hurdles: [],
      refusals: [],
    });
  });

  it('a start answers 202 with the run', async () => {
    const { id, sim } = await farm.addPrinter('Mittens');
    const answer = await start(id, operator);
    expect(answer.statusCode).toBe(202);
    const { runId } = answer.json();
    await until('the target', () => (farm.t.farm.view(id)?.snapshot.heaters[0]?.target ?? 0) > 0);
    sim.tick(1000);
    await until('the print', async () => (await farm.t.runs.get(runId))?.state === 'printing');
    const read = await send('GET', `/api/print-runs/${runId}`, operator);
    expect(read.json()).toMatchObject({
      id: runId,
      state: 'printing',
      plate: { id: plate.id, name: 'Wand handles x4', versionNumber: 1 },
      startedByName: 'mittens',
    });
  });

  it('a one-off start answers 202 with a run that has no version', async () => {
    const { id, sim } = await farm.addPrinter('Socks');
    sim.files.put('calibration-cube.gcode', new Uint8Array(8));
    const answer = await once(operator, id, 'calibration-cube.gcode');
    expect(answer.statusCode).toBe(202);
    const run = await farm.t.runs.get(answer.json().runId);
    expect(run).toMatchObject({ versionId: null, path: 'calibration-cube.gcode' });
    await until('the end', async () => (await farm.t.runs.get(run?.id ?? ''))?.state === 'ended');
    expect((await farm.t.runs.get(run?.id ?? ''))?.reason).toBe('file_changed');
  });

  it('a one-off start of a path Luna does not list answers 404', async () => {
    const { id } = await farm.addPrinter('Empty');
    const answer = await once(operator, id, 'gone.gcode');
    expect(answer.statusCode).toBe(404);
    expect(answer.json().code).toBe('not_found');
  });

  it('a one-off preview shows the file and its nozzle against the profile', async () => {
    const { id, sim } = await farm.addPrinter('Bella');
    sim.files.put('calibration-cube.gcode', new Uint8Array(8));
    sim.files.setMetadata('calibration-cube.gcode', { nozzle_diameter: 0.4 });
    const answer = await send(
      'GET',
      `/api/printers/${id}/start-preview?path=calibration-cube.gcode`,
      operator,
    );
    expect(answer.json()).toMatchObject({
      allocation: [],
      file: { sizeBytes: 8, note: { fileNozzleMm: 0.4, profileNozzleMm: 0.4, matches: true } },
    });
  });

  it('an operator cannot override a block', async () => {
    const { id } = await farm.addPrinter('Block');
    const answer = await start(id, operator, { overrideBlock: true });
    expect(answer.statusCode).toBe(403);
    expect(answer.json().code).toBe('override_needed');
  });

  it('start now over the budget needs prints.override', async () => {
    const { id } = await farm.addPrinter('Budget');
    const answer = await start(id, operator, { power: 'over_budget' });
    expect(answer.statusCode).toBe(403);
    expect(answer.json().code).toBe('override_needed');
  });

  it('"save this compatibility" needs filaments.map', async () => {
    const { id } = await farm.addPrinter('Compat');
    await farm.t.accounts.createRole('starter', {
      labels: { en: 'Starter', uk: 'Запускач' },
      permissions: ['prints.start'],
    });
    await farm.t.createUser('socks', 'mew-mew-mew', ['starter']);
    const starter = await farm.t.login('socks', 'mew-mew-mew');
    const answer = await start(id, starter, { spool: { save: true } });
    expect(answer.statusCode).toBe(403);
    expect(answer.json().code).toBe('override_needed');
  });

  it('a block in force without an override answers 409', async () => {
    const { id } = await farm.addPrinter('Blocked');
    const created = await send('POST', '/api/print-blocks', admin, {
      scope: { kind: 'printer', id },
      note: 'cat nap',
      timing: { kind: 'once', until: null },
    });
    expect(created.statusCode).toBe(201);
    const answer = await start(id, operator);
    expect(answer.statusCode).toBe(409);
    expect(answer.json().code).toBe('print_blocked');
    const preview = await send(
      'GET',
      `/api/printers/${id}/start-preview?versionId=${plate.versionId}`,
      operator,
    );
    expect(preview.json().block).toMatchObject({ note: 'cat nap', endsAt: null });
  });

  it('a start on a printer that needs a check answers 409 needs_check', async () => {
    const { id } = await farm.addPrinter('Checked');
    await farm.t.farm.latchNeedsCheck(id, 'preheat_timeout');
    const answer = await start(id, operator);
    expect(answer.statusCode).toBe(409);
    expect(answer.json().code).toBe('needs_check');
  });

  it('a start on a printing printer answers 409 with the refusal', async () => {
    const { id, sim } = await farm.addPrinter('Busy');
    sim.setStatus({ print_stats: { state: 'printing', filename: 'a.gcode' } });
    await until('the print', () => farm.t.farm.view(id)?.state === 'printing');
    const answer = await start(id, operator);
    expect(answer.statusCode).toBe(409);
    expect(answer.json().code).toBe('printing');
  });
});
