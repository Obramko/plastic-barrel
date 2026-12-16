import { readFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { rectangleBed } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let admin: string;
let operator: string;
let viewer: string;
let catTower: string;
let base: string;

function fixture(name: string): Buffer {
  return readFileSync(new URL(`../../../core/src/printing/fixtures/${name}`, import.meta.url));
}

const WAND = fixture('orca-wand-handles-one-slot.gcode');
const unique = (bytes: Buffer, note: string) => Buffer.concat([bytes, Buffer.from(`; ${note}\n`)]);

function upload(session: string, bytes: Buffer, name: string, source = 'browser') {
  return t.app.inject({
    method: 'POST',
    url: `/api/uploads?source=${source}&name=${encodeURIComponent(name)}`,
    headers: { 'content-type': 'application/octet-stream' },
    cookies: { pb_session: session },
    payload: bytes,
  });
}

function send(method: 'GET' | 'POST', url: string, session: string, payload?: object) {
  return t.app.inject({
    method,
    url,
    cookies: { pb_session: session },
    ...(payload === undefined ? {} : { payload }),
  });
}

/** The parts of a one-off list item the tests read. */
interface OneOffItem {
  id: string;
  createdAt: string;
  removeAt: string | null;
}

async function waitingCount(): Promise<number> {
  return (await send('GET', '/api/uploads?state=waiting', viewer)).json().length;
}

/** The confirmation the dialog sends for the wand handles. */
async function wandConfirm(uploadId: string, plateName: string) {
  const detail = (await send('GET', `/api/uploads/${uploadId}`, operator)).json();
  const pla = detail.candidates.filamentProfiles.find(
    (p: { name: string; printerProfileId: string }) =>
      p.name === 'Cat PLA Black' && p.printerProfileId === catTower,
  );
  return {
    profileId: catTower,
    plate: { name: plateName, requiredTags: [] },
    objects: detail.analysis.objects.map((o: { name: string }) => ({
      object: o.name,
      newPart: { name: `${plateName} handle` },
    })),
    slots: [{ slot: 0, filamentProfileId: pla.id, grams: 41.3, feed: 'tool' }],
    durationS: 8045,
    bedTempC: 60,
  };
}

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('mittens', 'mew-mew-mew', ['operator']);
  await t.createUser('socks', 'socks-socks', ['viewer']);
  admin = await t.login('whiskers', 'purr-purr');
  operator = await t.login('mittens', 'mew-mew-mew');
  viewer = await t.login('socks', 'socks-socks');
  const bed = { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 };
  const model = await t.models.createModel({ vendor: 'Whisker Works', name: 'Cat Tower', bed });
  catTower = (
    await t.models.createProfile({
      modelId: model.id,
      name: 'Cat Tower 0.4',
      variant: '0.4',
      nozzleDiameters: [0.4],
    })
  ).id;
  const address = await t.app.listen({ port: 0, host: '127.0.0.1' });
  base = address;
});

afterAll(async () => {
  await t?.close();
});

describe('upload routes', () => {
  it('an operator uploads, a viewer gets 403', async () => {
    const refused = await upload(viewer, WAND, 'Wand handles x4.gcode');
    expect(refused.statusCode).toBe(403);
    const response = await upload(operator, WAND, 'Wand handles x4.gcode');
    expect(response.statusCode).toBe(201);
    expect(response.json().result).toMatchObject({
      kind: 'waiting',
      upload: {
        originalName: 'Wand handles x4.gcode',
        source: 'browser',
        sentByName: 'mittens',
        reasons: ['new_plate'],
        proposal: { profileId: catTower, newPlateName: 'Wand handles x4' },
        analysis: { slicer: { name: 'OrcaSlicer' }, thumbnail: { width: 300 } },
      },
    });
  });

  it('a multipart form gives the file its name', async () => {
    const boundary = 'cat-wand-boundary';
    const body = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="Laser mouse #2 \\"ears\\" 50%.gcode"\r\nContent-Type: application/octet-stream\r\n\r\n`,
      ),
      unique(WAND, 'multipart'),
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const response = await t.app.inject({
      method: 'POST',
      url: '/api/uploads',
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      cookies: { pb_session: operator },
      payload: body,
    });
    expect(response.statusCode).toBe(201);
    expect(response.json().result.upload).toMatchObject({
      originalName: 'Laser mouse #2 "ears" 50%.gcode',
      source: 'api',
      proposal: { newPlateName: 'Laser mouse #2 "ears" 50%' },
    });
  });

  it('a .bgcode answers 415 binary_gcode, a 3MF three_mf and a picture not_gcode', async () => {
    const bgcode = Buffer.concat([Buffer.from('GCDE'), Buffer.alloc(64, 1)]);
    const zip = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(64)]);
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    for (const [bytes, code] of [
      [bgcode, 'binary_gcode'],
      [zip, 'three_mf'],
      [png, 'not_gcode'],
    ] as const) {
      const response = await upload(operator, bytes, 'cat.gcode');
      expect(response.statusCode).toBe(415);
      expect(response.json().code).toBe(code);
    }
  });

  it('a file over gcodeMaxMiB answers 413 before the body is read', async () => {
    await t.settings.setFarm({ gcodeMaxMiB: 1 }, t.clock.now());
    try {
      const response = await t.app.inject({
        method: 'POST',
        url: '/api/uploads?name=big.gcode',
        headers: {
          'content-type': 'application/octet-stream',
          'content-length': String(2 * 1024 * 1024),
        },
        cookies: { pb_session: operator },
        payload: Buffer.alloc(2 * 1024 * 1024, 0x47),
      });
      expect(response.statusCode).toBe(413);
      expect(response.json().code).toBe('file_too_large');
    } finally {
      await t.settings.setFarm({ gcodeMaxMiB: 512 }, t.clock.now());
    }
  });

  it('a client that aborts mid-body leaves no upload', async () => {
    const before = await t.database.db
      .selectFrom('plate_uploads')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .executeTakeFirstOrThrow();
    const uses = async () =>
      (await t.database.db.selectFrom('file_usage').select('sha256').execute()).length;
    const usesBefore = await uses();
    await new Promise<void>((resolve) => {
      const request = httpRequest(`${base}/api/uploads?name=half.gcode`, {
        method: 'POST',
        headers: {
          'content-type': 'application/octet-stream',
          'content-length': String(WAND.length * 4),
          cookie: `pb_session=${operator}`,
        },
      });
      request.on('error', () => resolve());
      request.on('close', () => resolve());
      request.write(WAND, () => setTimeout(() => request.destroy(), 50));
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    const after = await t.database.db
      .selectFrom('plate_uploads')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .executeTakeFirstOrThrow();
    expect(after.n).toBe(before.n);
    expect(await uses()).toBe(usesBefore);
  });

  it('confirm answers the version and the waiting count drops', async () => {
    const received = (
      await upload(operator, unique(WAND, 'confirm'), 'Confirmed wand x4.gcode')
    ).json().result.upload;
    const before = await waitingCount();
    const viewerTry = await send(
      'POST',
      `/api/uploads/${received.id}/confirm`,
      viewer,
      await wandConfirm(received.id, 'Confirmed wand x4'),
    );
    expect(viewerTry.statusCode).toBe(403);
    const response = await send(
      'POST',
      `/api/uploads/${received.id}/confirm`,
      operator,
      await wandConfirm(received.id, 'Confirmed wand x4'),
    );
    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({
      number: 1,
      hasFile: true,
      plateName: 'Confirmed wand x4',
    });
    expect(await waitingCount()).toBe(before - 1);
    const again = await send(
      'POST',
      `/api/uploads/${received.id}/confirm`,
      operator,
      await wandConfirm(received.id, 'Confirmed wand x4'),
    );
    expect(again.statusCode).toBe(409);
    expect(again.json().code).toBe('upload_decided');
  });

  it('a confirmer says they looked at a plate’s versions; a viewer gets 403, an unknown plate 404', async () => {
    const received = (await upload(operator, unique(WAND, 'seen'), 'Seen wand x4.gcode')).json()
      .result.upload;
    await send(
      'POST',
      `/api/uploads/${received.id}/confirm`,
      operator,
      await wandConfirm(received.id, 'Seen wand x4'),
    );
    const plate = (await t.plates.list()).find((p) => p.name === 'Seen wand x4');
    if (plate === undefined) throw new Error('No plate');
    const url = `/api/plates/${plate.id}/versions-seen`;
    expect((await send('POST', url, viewer)).statusCode).toBe(403);
    expect((await send('POST', url, operator)).statusCode).toBe(204);
    const unknown = '/api/plates/00000000-0000-4000-8000-000000000000/versions-seen';
    expect((await send('POST', unknown, operator)).statusCode).toBe(404);
  });

  it('confirm makes a new product with its parts in one go', async () => {
    const uploaded = await upload(admin, unique(WAND, 'new product'), 'Product set.gcode');
    const id = uploaded.json().result.upload.id;
    const body = await wandConfirm(id, 'Product set');
    const confirmed = await send('POST', `/api/uploads/${id}/confirm`, admin, {
      ...body,
      products: [
        {
          product: { name: 'Laser mouse' },
          lines: [{ part: { newPart: 'Product set handle' }, quantity: 2 }],
        },
      ],
    });
    expect(confirmed.statusCode).toBe(201);
    const products = (await send('GET', '/api/products', admin)).json();
    const parts = (await send('GET', '/api/parts', admin)).json();
    const handle = parts.find((p: { name: string }) => p.name === 'Product set handle');
    expect(products.find((p: { name: string }) => p.name === 'Laser mouse')).toMatchObject({
      lines: [{ partId: handle.id, quantity: 2, margin: null }],
    });
  });

  it('confirm adds a part to an existing product and keeps its lines', async () => {
    const parts = (await send('GET', '/api/parts', admin)).json();
    const kept = parts.find((p: { name: string }) => p.name === 'Product set handle');
    const product = (
      await send('POST', '/api/products', admin, {
        name: 'Cat wand',
        lines: [{ partId: kept.id, quantity: 1, margin: null }],
      })
    ).json();
    const uploaded = await upload(admin, unique(WAND, 'existing product'), 'Wand extra.gcode');
    const id = uploaded.json().result.upload.id;
    const confirmed = await send('POST', `/api/uploads/${id}/confirm`, admin, {
      ...(await wandConfirm(id, 'Wand extra')),
      products: [
        {
          product: { id: product.id },
          lines: [
            { part: { id: kept.id }, quantity: 5 },
            { part: { newPart: 'Wand extra handle' }, quantity: 3 },
          ],
        },
      ],
    });
    expect(confirmed.statusCode).toBe(201);
    const after = (await send('GET', `/api/products/${product.id}`, admin)).json();
    expect(after.lines.map((line: { quantity: number }) => line.quantity).sort()).toEqual([1, 3]);
  });

  it('a person without catalog.manage cannot make a product at linking', async () => {
    const uploaded = await upload(operator, unique(WAND, 'no right'), 'No right.gcode');
    const id = uploaded.json().result.upload.id;
    const refused = await send('POST', `/api/uploads/${id}/confirm`, operator, {
      ...(await wandConfirm(id, 'No right')),
      products: [
        {
          product: { name: 'Bell' },
          lines: [{ part: { newPart: 'No right handle' }, quantity: 1 }],
        },
      ],
    });
    expect(refused.statusCode).toBe(403);
    expect((await send('GET', `/api/uploads/${id}`, operator)).json().state).toBe('waiting');
  });

  it('a refused product leaves no plate behind', async () => {
    const uploaded = await upload(admin, unique(WAND, 'bad line'), 'Bad line.gcode');
    const id = uploaded.json().result.upload.id;
    const refused = await send('POST', `/api/uploads/${id}/confirm`, admin, {
      ...(await wandConfirm(id, 'Bad line')),
      products: [
        {
          product: { name: 'Bell' },
          lines: [{ part: { newPart: 'Nothing like it' }, quantity: 1 }],
        },
      ],
    });
    expect(refused.statusCode).toBe(400);
    const plates = (await send('GET', '/api/plates', admin)).json();
    expect(plates.some((p: { name: string }) => p.name === 'Bad line')).toBe(false);
  });

  it('a re-slice finds a plate renamed since by the file of its newest version', async () => {
    const first = await upload(operator, unique(WAND, 'renamed one'), 'wand-handles-x4.gcode');
    const id = first.json().result.upload.id;
    const made = await send(
      'POST',
      `/api/uploads/${id}/confirm`,
      operator,
      await wandConfirm(id, 'Cat wand – Wand handle x4 – Cat Tower 0.4, PLA'),
    );
    const { plateId } = made.json();
    const second = await upload(operator, unique(WAND, 'renamed two'), 'wand-handles-x4 v2.gcode');
    expect(second.json().result.upload.proposal.plateId).toBe(plateId);
  });

  it('a confirmation with other objects answers 400 invalid_object_map', async () => {
    const received = (await upload(operator, unique(WAND, 'objects'), 'Odd wand x4.gcode')).json()
      .result.upload;
    const input = await wandConfirm(received.id, 'Odd wand x4');
    const response = await send('POST', `/api/uploads/${received.id}/confirm`, operator, {
      ...input,
      objects: input.objects.slice(1),
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('invalid_object_map');
  });

  it('discarding answers 204 and then 409', async () => {
    const received = (await upload(operator, unique(WAND, 'discard'), 'Gone wand.gcode')).json()
      .result.upload;
    expect((await send('POST', `/api/uploads/${received.id}/discard`, viewer)).statusCode).toBe(
      403,
    );
    expect((await send('POST', `/api/uploads/${received.id}/discard`, operator)).statusCode).toBe(
      204,
    );
    const again = await send('POST', `/api/uploads/${received.id}/discard`, operator);
    expect(again.statusCode).toBe(409);
    expect(
      (await send('POST', '/api/uploads/00000000-0000-4000-8000-000000000000/discard', operator))
        .statusCode,
    ).toBe(404);
  });

  it('a waiting upload becomes one-off, once, and only for someone who confirms files', async () => {
    const received = (await upload(operator, unique(WAND, 'one-off'), 'Keychain cat.gcode')).json()
      .result.upload;
    const waitingBefore = await waitingCount();
    expect((await send('POST', `/api/uploads/${received.id}/one-off`, viewer)).statusCode).toBe(
      403,
    );
    const made = await send('POST', `/api/uploads/${received.id}/one-off`, operator);
    expect(made.statusCode).toBe(200);
    expect(made.json()).toMatchObject({ id: received.id, state: 'one_off' });
    expect(made.json().decidedAt).not.toBeNull();
    expect(await waitingCount()).toBe(waitingBefore - 1);
    const again = await send('POST', `/api/uploads/${received.id}/one-off`, operator);
    expect(again.statusCode).toBe(409);
    expect(again.json().code).toBe('upload_decided');
    expect(
      (await send('POST', '/api/uploads/00000000-0000-4000-8000-000000000000/one-off', operator))
        .statusCode,
    ).toBe(404);
  });

  it('lists one-off files newest first with their runs, why they cannot start and when they go', async () => {
    const make = async (note: string, name: string) => {
      const received = (await upload(operator, unique(WAND, note), name)).json().result.upload;
      await send('POST', `/api/uploads/${received.id}/one-off`, operator);
      return received.id as string;
    };
    const never = await make('list never', 'Never printed.gcode');
    const printed = await make('list printed', 'Printed twice.gcode');
    const open = await make('list open', 'Printing now.gcode');
    const addRun = (uploadId: string, state: string, name: string, endedAt?: string) =>
      t.database.db
        .insertInto('print_runs')
        .values({
          printer_id: null,
          printer_name: name,
          version_id: null,
          source: 'manager',
          upload_id: uploadId,
          path: 'One-off/file.gcode',
          state,
          outcome: state === 'ended' ? (name === 'Luna' ? 'cancelled' : 'complete') : null,
          yields: '{}',
          reached_at: JSON.stringify(endedAt === undefined ? {} : { ended: endedAt }),
          created_at: new Date('2026-11-05T09:00:00Z'),
        })
        .returning('id')
        .executeTakeFirstOrThrow();
    await addRun(printed, 'ended', 'Mittens', '2026-11-07T08:00:00Z');
    await addRun(printed, 'ended', 'Luna', '2026-11-09T08:00:00Z');
    const openRun = await addRun(open, 'printing', 'Tiger');
    const waiting = (await upload(operator, unique(WAND, 'list waiting'), 'Waiting.gcode')).json()
      .result.upload.id;

    expect((await t.app.inject({ method: 'GET', url: '/api/one-off-files' })).statusCode).toBe(401);
    const response = await send('GET', '/api/one-off-files', viewer);
    expect(response.statusCode).toBe(200);
    const list = response.json() as Array<OneOffItem>;
    const ids = list.map((item) => item.id);
    expect(ids).not.toContain(waiting);
    expect(ids.indexOf(open)).toBeLessThan(ids.indexOf(printed));
    expect(ids.indexOf(printed)).toBeLessThan(ids.indexOf(never));
    const item = (id: string) => list.find((entry) => entry.id === id) as OneOffItem;
    expect(item(never)).toMatchObject({
      originalName: 'Never printed.gcode',
      source: 'browser',
      sentBy: expect.any(String),
      sentByName: 'mittens',
      profile: { id: catTower, name: 'Cat Tower 0.4' },
      thumbnailUrl: `/api/uploads/${never}/thumbnail`,
      slicer: 'OrcaSlicer',
      runCount: 0,
      printedCount: 0,
      lastPrinted: null,
      openRun: null,
      lastRun: null,
      cannotStart: null,
      removeAt: null,
    });
    expect(item(never).createdAt).toEqual(expect.any(String));
    // The run on Luna was cancelled: it ran, but did not print.
    expect(item(printed)).toMatchObject({
      runCount: 2,
      printedCount: 1,
      openRun: null,
      lastRun: { endedAt: '2026-11-09T08:00:00.000Z', printerName: 'Luna' },
      lastPrinted: { endedAt: '2026-11-07T08:00:00.000Z', printerName: 'Mittens' },
    });
    expect(item(open)).toMatchObject({
      runCount: 1,
      lastRun: null,
      openRun: { id: openRun.id, printerId: null, printerName: 'Tiger', state: 'printing' },
    });

    await t.settings.setFarm({ oneOffKeepDays: 10 }, t.clock.now());
    try {
      const kept = (await send('GET', '/api/one-off-files', viewer)).json() as Array<OneOffItem>;
      const keptItem = (id: string) => kept.find((entry) => entry.id === id) as OneOffItem;
      expect(keptItem(printed).removeAt).toBe('2026-11-19T08:00:00.000Z');
      expect(keptItem(open).removeAt).toBeNull();
      expect(Date.parse(keptItem(never).removeAt ?? '')).toBe(
        Date.parse(keptItem(never).createdAt) + 10 * 24 * 60 * 60 * 1000,
      );
    } finally {
      await t.settings.setFarm({ oneOffKeepDays: 0 }, t.clock.now());
    }
  });

  it('says why a one-off file starts on no printer', async () => {
    const reasons: Record<string, unknown> = {};
    for (const [fixtureName, name] of [
      ['prusa-laser-mouse-pause-change.gcode', 'Laser mouse.gcode'],
      ['unknown-slicer-post-base.gcode', 'Scratching post base.gcode'],
    ] as const) {
      const received = (await upload(operator, unique(fixture(fixtureName), 'why'), name)).json()
        .result.upload;
      await send('POST', `/api/uploads/${received.id}/one-off`, operator);
      const list = (await send('GET', '/api/one-off-files', viewer)).json() as Array<{
        id: string;
        cannotStart: string | null;
        profile: unknown;
      }>;
      reasons[name] = list.find((item) => item.id === received.id)?.cannotStart;
    }
    expect(reasons).toEqual({
      'Laser mouse.gcode': 'one_off_pause_change',
      'Scratching post base.gcode': 'other_profile',
    });
  });

  it('discarding a one-off file keeps the link and path of its runs', async () => {
    const received = (
      await upload(operator, unique(WAND, 'discard one-off'), 'Gone cat.gcode')
    ).json().result.upload;
    await send('POST', `/api/uploads/${received.id}/one-off`, operator);
    const run = await t.database.db
      .insertInto('print_runs')
      .values({
        printer_id: null,
        printer_name: 'Luna',
        version_id: null,
        source: 'manager',
        upload_id: received.id,
        path: 'One-off/Gone cat.gcode',
        state: 'ended',
        yields: '{}',
        created_at: new Date('2026-11-05T09:00:00Z'),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    expect((await send('POST', `/api/uploads/${received.id}/discard`, operator)).statusCode).toBe(
      204,
    );
    const kept = await t.database.db
      .selectFrom('print_runs')
      .select(['upload_id', 'path', 'printer_name'])
      .where('id', '=', run.id)
      .executeTakeFirstOrThrow();
    expect(kept).toEqual({
      upload_id: received.id,
      path: 'One-off/Gone cat.gcode',
      printer_name: 'Luna',
    });
    const list = (await send('GET', '/api/one-off-files', viewer)).json() as Array<{ id: string }>;
    expect(list.map((item) => item.id)).not.toContain(received.id);
  });

  it("a waiting upload's thumbnail is served and one without a thumbnail answers 404", async () => {
    const withThumb = (await upload(operator, unique(WAND, 'thumb'), 'Thumb wand.gcode')).json()
      .result.upload;
    const picture = await send('GET', withThumb.thumbnailUrl, viewer);
    expect(picture.statusCode).toBe(200);
    expect(picture.headers['content-type']).toBe('image/png');
    const plain = (
      await upload(operator, Buffer.from('; generated by OrcaSlicer 2.2.0\nG28\n'), 'Plain.gcode')
    ).json().result.upload;
    expect(plain.thumbnailUrl).toBeNull();
    const missing = await send('GET', `/api/uploads/${plain.id}/thumbnail`, viewer);
    expect(missing.statusCode).toBe(404);
    expect(missing.json().code).toBe('thumbnail_not_found');
  });

  it('the dialog reads the upload with what it can link it to', async () => {
    const received = (await upload(operator, unique(WAND, 'detail'), 'Detail wand.gcode')).json()
      .result.upload;
    const detail = (await send('GET', `/api/uploads/${received.id}`, viewer)).json();
    expect(detail.candidates.profiles).toContainEqual({
      id: catTower,
      name: 'Cat Tower 0.4',
      modelName: 'Cat Tower',
      nozzleDiameters: [0.4],
      nozzleType: null,
    });
    expect(detail.candidates.filamentProfiles.map((p: { name: string }) => p.name)).toContain(
      'Cat PLA Black',
    );
    expect(
      detail.candidates.plates.find((p: { name: string }) => p.name === 'Confirmed wand x4'),
    ).toMatchObject({
      nextNumber: 2,
      current: {
        number: 1,
        objects: [
          { name: 'handle_1' },
          { name: 'handle_2' },
          { name: 'handle_3' },
          { name: 'handle_4' },
        ],
      },
    });
  });

  it('upload_changed reaches a confirmer and not a viewer', async () => {
    const open = async (session: string) => {
      const socket = new WebSocket(`${base.replace('http', 'ws')}/api/events`, {
        headers: { cookie: `pb_session=${session}` },
      });
      const messages: Array<{ type: string; waiting?: number }> = [];
      socket.on('message', (data) => messages.push(JSON.parse(String(data))));
      await new Promise<void>((resolve, reject) => {
        socket.once('open', () => resolve());
        socket.once('error', reject);
      });
      return { socket, messages };
    };
    const confirmer = await open(operator);
    const onlyViewer = await open(viewer);
    try {
      await upload(operator, unique(WAND, 'event'), 'Event wand.gcode');
      for (
        let i = 0;
        i < 100 && !confirmer.messages.some((m) => m.type === 'upload_changed');
        i++
      ) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      const changed = confirmer.messages.find((m) => m.type === 'upload_changed');
      expect(changed?.waiting).toBe(await waitingCount());
      expect(onlyViewer.messages.some((m) => m.type === 'upload_changed')).toBe(false);
    } finally {
      confirmer.socket.close();
      onlyViewer.socket.close();
    }
  });

  it('an admin may upload too', async () => {
    expect((await upload(admin, unique(WAND, 'admin'), 'Admin wand.gcode')).statusCode).toBe(201);
  });
});
