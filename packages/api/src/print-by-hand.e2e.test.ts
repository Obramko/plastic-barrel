import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixture, type PrintFarm, printFarm, until } from './print-test-support.ts';

const WAND = fixture('orca-wand-handles-one-slot.gcode');

let farm: PrintFarm;
let admin: string;
let operator: string;

function send(method: 'GET' | 'POST', url: string, session: string, payload?: unknown) {
  return farm.t.app.inject({
    method,
    url,
    cookies: { pb_session: session },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
}

/** What OrcaSlicer sends for "Upload". */
function slicerUpload(segment: string, key: string, bytes: Buffer) {
  const boundary = '----OrcaBoundary7MA4YWxkTrZu0gW';
  return farm.t.app.inject({
    method: 'POST',
    url: `/slicer/${segment}/api/files/local`,
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}`, 'x-api-key': key },
    payload: Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="Wand handles x4.gcode"\r\nContent-Type: application/octet-stream\r\n\r\n`,
      ),
      bytes,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  });
}

beforeAll(async () => {
  farm = await printFarm();
  // This run follows a re-slice that becomes a version by itself.
  await farm.t.settings.setFarm({ plateAutoVersion: 'on' }, farm.t.clock.now());
  await farm.t.createUser('whiskers', 'purr-purr', ['admin']);
  await farm.t.createUser('mittens', 'mew-mew-mew', ['operator']);
  admin = await farm.t.login('whiskers', 'purr-purr');
  operator = await farm.t.login('mittens', 'mew-mew-mew');
});

afterAll(async () => {
  await farm?.close();
});

// The whole journey waits on about a dozen printer status updates in a row (online, target, bed
// warm, printing, complete, cleared, and again for the one-off file). A real printer reports every
// 250 ms or so, which puts the test past vitest's default 5 s on a busy machine.
describe('printing by hand', { timeout: 20_000 }, () => {
  it('a sliced file goes from the slicer to parts landed in their batch', async () => {
    const { t, catTower, handle } = farm;
    await t.settings.setFarm(
      { printerPathTemplate: '{customer}/{plate} v{version}' },
      t.clock.now(),
    );
    const cafe = await t.customers.create('Cat Café');
    await t.products.create({
      name: 'Cat wand',
      customerId: cafe.id,
      lines: [{ partId: handle, quantity: 1, margin: null }],
    });
    const { id: luna, sim } = await farm.addPrinter('Luna');

    // A slicer sends the file: it waits as a new plate.
    const { endpoint, key } = (
      await send('POST', '/api/slicer-endpoints', admin, { printerProfileId: catTower })
    ).json();
    const sent = await slicerUpload(endpoint.segment, key, WAND);
    expect(sent.statusCode).toBe(201);
    const [waiting] = (await send('GET', '/api/uploads?state=waiting', operator)).json();
    expect(waiting).toMatchObject({ reasons: expect.arrayContaining(['new_plate']) });

    // A person confirms it with four handles.
    const detail = (await send('GET', `/api/uploads/${waiting.id}`, operator)).json();
    const confirmed = await send('POST', `/api/uploads/${waiting.id}/confirm`, operator, {
      profileId: catTower,
      plate: { name: 'Wand handles x4', requiredTags: [] },
      objects: detail.analysis.objects.map((object: { name: string }) => ({
        object: object.name,
        partId: handle,
      })),
      slots: [{ slot: 0, filamentProfileId: farm.pla, grams: 41.3, feed: 'tool' }],
      durationS: 8045,
      bedTempC: 60,
    });
    expect(confirmed.statusCode).toBe(201);
    const versionId: string = confirmed.json().id;

    // Batch 1 of "Cat wands" needs them.
    const order = await send('POST', '/api/orders', admin, {
      name: 'Cat wands',
      priority: 1,
      deadline: null,
      target: { kind: 'part', partId: handle, count: 4 },
      batchSize: 4,
      parts: [],
    });
    const orderId: string = order.json().id;
    const batchId: string = order.json().batches[0].id;

    // Started on Luna for that batch.
    const preview = (
      await send('GET', `/api/printers/${luna}/start-preview?versionId=${versionId}`, operator)
    ).json();
    expect(preview.allocation).toEqual([{ orderId, batchId, partId: handle, count: 4 }]);
    const started = await send('POST', `/api/printers/${luna}/print`, operator, {
      versionId,
      allocation: preview.allocation,
      spool: null,
      overrideBlock: false,
      power: 'wait',
    });
    expect(started.statusCode).toBe(202);
    const runId: string = started.json().runId;

    // The file lands at its path, the bed heats, the print runs and completes.
    await until('the bed target', () => (t.farm.view(luna)?.snapshot.heaters[0]?.target ?? 0) > 0);
    expect(sim.files.get('Cat Café/Wand handles x4 v1.gcode')).not.toBeNull();
    sim.tick(1000);
    await until('the print', async () => (await t.runs.get(runId))?.state === 'printing');
    const orderRead = (await send('GET', `/api/orders/${orderId}`, operator)).json();
    expect(orderRead.batches[0].parts[0].running).toBe(4);
    sim.finishPrint('complete');
    await until('the end', async () => (await t.runs.get(runId))?.outcome === 'complete');

    // The plate is cleared and four handles land in batch 1.
    await until('the plate to wait', () => t.farm.view(luna)?.state === 'awaiting_clear');
    await send('POST', '/api/printers/plate-cleared', operator, { printers: [{ id: luna }] });
    await until('the parts', async () => {
      const lots = await t.stock.lots({ batchId });
      return lots.reduce((sum, lot) => sum + lot.count, 0) === 4;
    });

    // A re-slice becomes version 2 by itself.
    const reslice = await slicerUpload(
      endpoint.segment,
      key,
      Buffer.concat([WAND, Buffer.from('; sliced again\n')]),
    );
    expect(reslice.statusCode).toBe(201);
    const plateId = confirmed.json().plateId;
    const plate = await t.plates.get(plateId);
    expect(plate?.versions.map((version) => version.number)).toEqual([1, 2]);

    // A calibration cube already on Luna prints once: no version, and clearing lands nothing.
    sim.files.put('calibration-cube.gcode', new Uint8Array(8));
    const listed = (await send('GET', `/api/printers/${luna}/gcode-files?dir=`, operator)).json();
    const cube = listed.files.find(
      (file: { path: string }) => file.path === 'calibration-cube.gcode',
    );
    const once = await send('POST', `/api/printers/${luna}/print`, operator, {
      path: cube.path,
      sizeBytes: cube.sizeBytes,
      modifiedAt: cube.modifiedAt,
      spool: null,
      overrideBlock: false,
      power: 'wait',
    });
    expect(once.statusCode).toBe(202);
    const onceId: string = once.json().runId;
    await until('the one-off print', async () => (await t.runs.get(onceId))?.state === 'printing');
    expect((await t.runs.get(onceId))?.versionId).toBeNull();
    sim.finishPrint('complete');
    await until('the end', async () => (await t.runs.get(onceId))?.outcome === 'complete');
    await until('the plate to wait', () => t.farm.view(luna)?.state === 'awaiting_clear');
    await send('POST', '/api/printers/plate-cleared', operator, { printers: [{ id: luna }] });
    await until('the settling', async () => (await t.runs.get(onceId))?.settledAt !== null);
    const lots = await t.stock.lots({ batchId });
    expect(lots.reduce((sum, lot) => sum + lot.count, 0)).toBe(4);
  });
});
